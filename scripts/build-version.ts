import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function serviceWorkerVersion(source: string): number | null {
  const match = /^const CACHE = "vellum-shell-v(\d+)";/m.exec(source);
  if (!match) return null;
  const version = Number(match[1]);
  return Number.isSafeInteger(version) ? version : null;
}

/** Numeric build time works without Git metadata (Docker) and is newer than the last manual version, 67. */
export function nextBuildVersion(now = Date.now(), previous = 67): number {
  const version = Math.max(Math.floor(now), previous + 1, 68);
  if (!Number.isSafeInteger(version)) throw new Error("Invalid Vellum build version");
  return version;
}

export function stampServiceWorker(source: string, version: number): string {
  if (!Number.isSafeInteger(version) || version <= 67) throw new Error("Invalid Vellum build version");
  if (serviceWorkerVersion(source) === null) throw new Error("Service worker cache name not found");
  return source.replace(/^const CACHE = "vellum-shell-v\d+";/m, 'const CACHE = "vellum-shell-v' + version + '";');
}

export function readBuildVersion(dir: string): number | null {
  const path = join(dir, "sw.js");
  if (!existsSync(path)) return null;
  return serviceWorkerVersion(readFileSync(path, "utf8"));
}
