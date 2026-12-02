import { useSyncExternalStore } from "react";
import { getInfo, subscribe, syncNow, type SyncInfo } from "./engine";

export function useSyncInfo(): SyncInfo {
  return useSyncExternalStore(subscribe, getInfo, getInfo);
}

/** What to say, calmly. "Syncing" with nothing to send is just "Synced". */
export function describe(info: SyncInfo): { state: string; label: string } {
  switch (info.state) {
    case "off": return { state: "off", label: "" };
    case "offline": return { state: "offline", label: info.pending ? `Offline · ${info.pending} waiting` : "Offline · saved on this device" };
    case "signin": return { state: "signin", label: "Sign in again to sync" };
    case "error": return { state: "error", label: "Sync paused · will retry" };
    case "pending":
    case "syncing": return info.pending ? { state: "pending", label: "Saving…" } : { state: "synced", label: "Synced" };
    default: return { state: "synced", label: "Synced" };
  }
}

/** A quiet dot with a few words. Hidden when this deployment has no server copy. */
export function SyncStatus({ dotOnly = false }: { dotOnly?: boolean }) {
  const info = useSyncInfo();
  const { state, label } = describe(info);
  if (!label) return null;
  const onClick = () => {
    if (state === "signin") window.location.assign("/login");
    else void syncNow();
  };
  return (
    <button type="button" className={`sync-status ${state}`} data-testid="sync-status" data-state={state} data-pending={info.pending} onClick={onClick} aria-live="polite" title={label} aria-label={`Sync: ${label}`}>
      <i aria-hidden="true" />
      {dotOnly ? null : <span>{label}</span>}
    </button>
  );
}
