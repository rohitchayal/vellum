import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Store } from "./store";

/**
 * Backups: a consistent SQLite snapshot (VACUUM INTO, safe while the app is writing) plus the books
 * directory, in one dated tarball. Kept: the newest of each of the last 14 days, then the newest of each
 * of the 8 weeks before that.
 */

export const DAILY = 14;
export const WEEKLY = 8;
const NAME = /^vellum-(\d{4})(\d{2})(\d{2})-(\d{6})\.tar\.gz$/;

export type Manifest = { createdAt: string; schema: number; dbSha256: string; counts: Record<string, number>; blobs: number };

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
    snap.close();
    const books = join(dataDir, "books");
    mkdirSync(books, { recursive: true });
    const blobs = Number(spawnSync("find", [books, "-type", "f", "!", "-name", "*.tmp"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).length);
    const manifest: Manifest = { createdAt: now.toISOString(), schema, dbSha256: sha256File(join(stage, "vellum.db")), counts, blobs };
    writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifest, null, 2));
    const out = join(backupsDir, `vellum-${stamp(now)}.tar.gz`);
    const tmp = `${out}.tmp`;
    sh("tar", ["--exclude=*.tmp", "-czf", tmp, "-C", stage, "vellum.db", "manifest.json", "-C", dataDir, "books"]);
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

export function prune(backupsDir: string): string[] {
  const all = listBackups(backupsDir);
  const keep = selectKeep(all);
  const removed: string[] = [];
  for (const backup of all) {
    if (!keep.has(backup.name)) {
      rmSync(join(backupsDir, backup.name), { force: true });
      removed.push(backup.name);
    }
  }
  return removed;
}

/** Unpack a backup into `target` (which must be empty or missing), then check it. Never touches a live data dir by itself. */
export function restoreBackup(tarball: string, target: string): { manifest: Manifest; counts: Record<string, number> } {
  if (existsSync(target) && readdirSync(target).length) throw new Error(`${target} is not empty; restore into an empty directory`);
  mkdirSync(target, { recursive: true, mode: 0o750 });
  sh("tar", ["-xzf", tarball, "-C", target]);
  const manifest = JSON.parse(readFileSync(join(target, "manifest.json"), "utf8")) as Manifest;
  if (sha256File(join(target, "vellum.db")) !== manifest.dbSha256) throw new Error("database checksum does not match the manifest");
  rmSync(join(target, "manifest.json"));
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
export function verifyBackup(tarball: string): { manifest: Manifest; counts: Record<string, number> } {
  const scratch = mkdtempSync(join(process.env.TMPDIR || "/tmp", "vellum-verify-"));
  try {
    const result = restoreBackup(tarball, join(scratch, "data"));
    for (const key of ["book", "highlight", "settings", "files"]) {
      if ((result.manifest.counts[key] || 0) !== (result.counts[key] || 0)) throw new Error(`manifest says ${key}=${result.manifest.counts[key]}, restored ${result.counts[key]}`);
    }
    return result;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
