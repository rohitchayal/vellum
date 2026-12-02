import { useEffect, useState } from "react";

/** Ask the browser not to clear this site's storage when space runs low (iOS Safari may otherwise evict it after a while unused). */
export type StorageInfo = { supported: boolean; persisted: boolean | null; usage?: number; quota?: number };

export async function readStorage(): Promise<StorageInfo> {
  const storage = navigator.storage;
  if (!storage?.persisted) return { supported: false, persisted: null };
  const [persisted, estimate] = await Promise.all([storage.persisted().catch(() => null), storage.estimate?.().catch(() => undefined)]);
  return { supported: true, persisted, usage: estimate?.usage, quota: estimate?.quota };
}

export async function requestPersistence(): Promise<boolean | null> {
  const storage = navigator.storage;
  if (!storage?.persist) return null;
  try {
    if (await storage.persisted()) return true;
    return await storage.persist();
  } catch {
    return null;
  }
}

/** Ask now, and once more on the first tap (some browsers only grant it after interaction). */
export function startPersistence() {
  void requestPersistence();
  const again = () => void requestPersistence();
  window.addEventListener("pointerdown", again, { once: true, passive: true });
}

export function useStorageInfo(open: boolean): StorageInfo | null {
  const [info, setInfo] = useState<StorageInfo | null>(null);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void requestPersistence().then(() => readStorage()).then((next) => { if (alive) setInfo(next); });
    return () => { alive = false; };
  }, [open]);
  return info;
}
