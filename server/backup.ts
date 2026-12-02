import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Store } from "./store";

/**
 * Backups: a consistent SQLite snapshot (VACUUM INTO, then gzipped) plus book and article
 * files in a shared content-addressed directory (`backups/blobs/`). An unchanged file is stored
 * once (hard-linked from the live store when possible) and kept until no retained snapshot and
 * no live database row still names it. Kept: the newest of each of the last 14 days, then the
 * newest of each of the 8 weeks before that.
 *
 * Older tarballs that still carry a `books/` tree inside them restore as before.
 */

export const DAILY = 14;
export const WEEKLY = 8;
export const BLOBS = "blobs";
const NAME = /^vellum-(\d{4})(\d{2})(\d{2})-(\d{6})\.tar\.gz$/;

export type Manifest = {
  createdAt: string;
  schema: number;
  dbSha256: string;
  counts: Record<string, number>;
  blobs: number;
  /** SHAs this snapshot needs. Absent on tarballs that already contain a `books/` tree. */
  sha256s?: string[];
};

function sh(command: string, args: string[]) {
  const run = spawnSync(command, args, { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`${command} failed: ${run.stderr || run.stdout}`);
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function stamp(now: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}-${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}`;
}

export function blobPath(root: string, sha: string): string {
  return join(root, sha.slice(0, 2), sha);
}

function listSha256s(db: DatabaseSync): string[] {
  return (db.prepare("SELECT DISTINCT sha256 FROM files ORDER BY sha256").all() as { sha256: string }[]).map((row) => row.sha256);
}

/** Place `source` in the shared blob store, hard-linking when the filesystem allows it. */
export function ensureSharedBlob(blobsDir: string, sha: string, source: string): string {
  const dest = blobPath(blobsDir, sha);
  if (existsSync(dest) && statSync(dest).size === statSync(source).size) return dest;
  mkdirSync(dirname(dest), { recursive: true, mode: 0o750 });
  const tmp = `${dest}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    try {
      linkSync(source, tmp);
    } catch {
      copyFileSync(source, tmp);
    }
    renameSync(tmp, dest);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  return dest;
}

function readManifestFromTarball(tarball: string): Manifest {
  const run = spawnSync("tar", ["-xOf", tarball, "manifest.json"], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`tar failed: ${run.stderr || run.stdout}`);
  return JSON.parse(run.stdout) as Manifest;
}

function liveSha256s(dataDir: string): string[] {
  const dbPath = join(dataDir, "vellum.db");
  if (!existsSync(dbPath)) return [];
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return listSha256s(db);
  } finally {
    db.close();
  }
}

function walkBlobs(blobsDir: string): { sha: string; path: string }[] {
  if (!existsSync(blobsDir)) return [];
  const out: { sha: string; path: string }[] = [];
  for (const prefix of readdirSync(blobsDir)) {
    const dir = join(blobsDir, prefix);
    if (!statSync(dir).isDirectory()) continue;
    for (const name of readdirSync(dir)) {
      if (name.endsWith(".tmp")) continue;
      const path = join(dir, name);
      if (statSync(path).isFile()) out.push({ sha: name, path });
    }
  }
  return out;
}

/** Remove shared blobs that no kept snapshot and no live database row still names. */
export function pruneUnreferencedBlobs(backupsDir: string, needed: Set<string>): string[] {
  const removed: string[] = [];
  const blobsDir = join(backupsDir, BLOBS);
  for (const blob of walkBlobs(blobsDir)) {
    if (needed.has(blob.sha)) continue;
    rmSync(blob.path, { force: true });
    removed.push(blob.sha);
  }
  if (existsSync(blobsDir)) {
    for (const prefix of readdirSync(blobsDir)) {
      const dir = join(blobsDir, prefix);
      if (statSync(dir).isDirectory() && readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true });
    }
  }
  return removed;
}

export function createBackup(dataDir: string, backupsDir: string, now = new Date()): { path: string; manifest: Manifest; bytes: number } {
  mkdirSync(backupsDir, { recursive: true, mode: 0o750 });
  const stage = mkdtempSync(join(backupsDir, ".stage-"));
  try {
    const live = new DatabaseSync(join(dataDir, "vellum.db"));
    live.exec("PRAGMA busy_timeout = 10000");
    live.exec(`VACUUM INTO '${join(stage, "vellum.db").replace(/'/g, "''")}'`);
    live.close();
    const snap = new DatabaseSync(join(stage, "vellum.db"), { readOnly: true });
    const check = snap.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
    if (check.integrity_check !== "ok") throw new Error(`snapshot failed integrity_check: ${check.integrity_check}`);
    const counts: Record<string, number> = {};
    for (const row of snap.prepare("SELECT kind, COUNT(*) n FROM records GROUP BY kind").all() as { kind: string; n: number }[]) counts[row.kind] = Number(row.n);
    counts.files = Number((snap.prepare("SELECT COUNT(*) n FROM files").get() as { n: number }).n);
    const schema = Number((snap.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
    const sha256s = listSha256s(snap);
    snap.close();

    const books = join(dataDir, "books");
    mkdirSync(books, { recursive: true });
    const blobsDir = join(backupsDir, BLOBS);
    mkdirSync(blobsDir, { recursive: true, mode: 0o750 });
    for (const sha of sha256s) {
      const source = blobPath(books, sha);
      if (!existsSync(source)) throw new Error(`live store is missing blob ${sha}`);
      if (sha256File(source) !== sha) throw new Error(`live blob ${sha} does not match its name`);
      ensureSharedBlob(blobsDir, sha, source);
    }

    const manifest: Manifest = { createdAt: now.toISOString(), schema, dbSha256: sha256File(join(stage, "vellum.db")), counts, blobs: sha256s.length, sha256s };
    writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifest, null, 2));
    writeFileSync(join(stage, "vellum.db.gz"), gzipSync(readFileSync(join(stage, "vellum.db"))));
    const out = join(backupsDir, `vellum-${stamp(now)}.tar.gz`);
    const tmp = `${out}.tmp`;
    sh("tar", ["-czf", tmp, "-C", stage, "vellum.db.gz", "manifest.json"]);
    renameSync(tmp, out);
    return { path: out, manifest, bytes: statSync(out).size };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export function listBackups(backupsDir: string): { name: string; time: Date }[] {
  if (!existsSync(backupsDir)) return [];
  return readdirSync(backupsDir)
    .map((name) => ({ name, m: NAME.exec(name) }))
    .filter((row): row is { name: string; m: RegExpExecArray } => Boolean(row.m))
    .map(({ name, m }) => ({ name, time: new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4].slice(0, 2)}:${m[4].slice(2, 4)}:${m[4].slice(4, 6)}Z`) }))
    .sort((a, b) => b.time.getTime() - a.time.getTime());
}

function isoWeek(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const year = d.getUTCFullYear();
  const week = Math.ceil(((d.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
  return `${year}-W${week}`;
}

/** Which backups survive: newest per day for DAILY days, then newest per ISO week for WEEKLY weeks. */
export function selectKeep(backups: { name: string; time: Date }[]): Set<string> {
  const keep = new Set<string>();
  const days: string[] = [];
  const weeks: string[] = [];
  for (const backup of backups) {
    const day = backup.time.toISOString().slice(0, 10);
    if (days.includes(day)) continue;
    if (days.length < DAILY) {
      days.push(day);
      keep.add(backup.name);
      continue;
    }
    const week = isoWeek(backup.time);
    if (weeks.includes(week)) continue;
    if (weeks.length < WEEKLY) {
      weeks.push(week);
      keep.add(backup.name);
    }
  }
  return keep;
}

/**
 * Drop archives outside the keep policy, then drop shared blobs that no kept archive
 * and (if `dataDir` is set) no live database row still references.
 */
export function prune(backupsDir: string, dataDir?: string): string[] {
  const all = listBackups(backupsDir);
  const keep = selectKeep(all);
  const removed: string[] = [];
  for (const backup of all) {
    if (!keep.has(backup.name)) {
      rmSync(join(backupsDir, backup.name), { force: true });
      removed.push(backup.name);
    }
  }
  const needed = new Set<string>(dataDir ? liveSha256s(dataDir) : []);
  let readable = true;
  for (const backup of listBackups(backupsDir)) {
    try {
      const manifest = readManifestFromTarball(join(backupsDir, backup.name));
      for (const sha of manifest.sha256s || []) needed.add(sha);
    } catch {
      readable = false;
      break;
    }
  }
  if (readable) pruneUnreferencedBlobs(backupsDir, needed);
  return removed;
}

function materializeBlobs(target: string, blobsDir: string) {
  const store = new Store(target);
  try {
    for (const file of store.listFiles()) {
      const dest = blobPath(join(target, "books"), file.sha256);
      if (existsSync(dest) && statSync(dest).size === file.size) continue;
      const source = blobPath(blobsDir, file.sha256);
      if (!existsSync(source)) throw new Error(`missing book file ${file.book_id}/${file.name}`);
      mkdirSync(dirname(dest), { recursive: true, mode: 0o750 });
      copyFileSync(source, dest);
    }
  } finally {
    store.close();
  }
}

/** Unpack a backup into `target` (which must be empty or missing), then check it. Never touches a live data dir by itself. */
export function restoreBackup(tarball: string, target: string, blobsDir = join(dirname(tarball), BLOBS)): { manifest: Manifest; counts: Record<string, number> } {
  if (existsSync(target) && readdirSync(target).length) throw new Error(`${target} is not empty; restore into an empty directory`);
  mkdirSync(target, { recursive: true, mode: 0o750 });
  sh("tar", ["-xzf", tarball, "-C", target]);
  const gz = join(target, "vellum.db.gz");
  if (existsSync(gz) && !existsSync(join(target, "vellum.db"))) {
    writeFileSync(join(target, "vellum.db"), gunzipSync(readFileSync(gz)));
    rmSync(gz);
  }
  const manifest = JSON.parse(readFileSync(join(target, "manifest.json"), "utf8")) as Manifest;
  if (sha256File(join(target, "vellum.db")) !== manifest.dbSha256) throw new Error("database checksum does not match the manifest");
  rmSync(join(target, "manifest.json"));
  if (!existsSync(join(target, "books")) || (manifest.sha256s && manifest.sha256s.length)) {
    materializeBlobs(target, blobsDir);
  }
  const store = new Store(target);
  try {
    const check = store.db.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
    if (check.integrity_check !== "ok") throw new Error(`restored database failed integrity_check: ${check.integrity_check}`);
    for (const file of store.listFiles()) {
      if (!store.fileInfo(file.book_id, file.name)) throw new Error(`missing book file ${file.book_id}/${file.name}`);
    }
    // Every blob must hash to its own name.
    for (const file of store.listFiles()) {
      const info = store.fileInfo(file.book_id, file.name)!;
      if (sha256File(info.path) !== file.sha256) throw new Error(`corrupt book file ${file.book_id}/${file.name}`);
    }
    const c = store.counts();
    return { manifest, counts: { book: c.book, highlight: c.highlight, settings: c.settings, files: c.files } };
  } finally {
    store.close();
  }
}

/** Unpack into a scratch directory and check it; the way a pulled copy is verified on another machine. */
export function verifyBackup(tarball: string, blobsDir = join(dirname(tarball), BLOBS)): { manifest: Manifest; counts: Record<string, number> } {
  const scratch = mkdtempSync(join(process.env.TMPDIR || "/tmp", "vellum-verify-"));
  try {
    const result = restoreBackup(tarball, join(scratch, "data"), blobsDir);
    for (const key of ["book", "highlight", "settings", "files"]) {
      if ((result.manifest.counts[key] || 0) !== (result.counts[key] || 0)) throw new Error(`manifest says ${key}=${result.manifest.counts[key]}, restored ${result.counts[key]}`);
    }
    return result;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
