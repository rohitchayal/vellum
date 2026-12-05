import { useCallback, useEffect, useState } from "react";
import { binDaysLeft, binEntries, itemLabel, type BinEntry } from "../../shared/vault";
import { listBinSource, purgeHighlight, restoreHighlight, restoreNoteVersion } from "../storage/db";
import { Sheet, SheetHeader, closeIcon } from "../shell/sheet";

/** "5 min ago", "2 h ago", "3 days ago". */
function ago(at: number, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - at) / 60000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

function preview(entry: BinEntry): string {
  if (entry.type === "note") return entry.text;
  const item = entry.item;
  return item.text || item.voice?.transcript || item.excerpt || item.note || item.ink?.text || (item.image ? "A photo" : "Untitled");
}

/**
 * Recently deleted. Deleted items and cleared comments stay here for 30 days: Restore brings one back on every device,
 * Delete now hides it for good (after a confirmation), Empty Bin does that for everything.
 */
export function Bin({ onClose }: { onClose: () => void }) {
  const [entries, setEntries] = useState<BinEntry[] | null>(null);
  // What is waiting for a confirmation: one entry's key, or "all".
  const [confirm, setConfirm] = useState("");

  const load = useCallback(async () => setEntries(binEntries(await listBinSource())), []);
  // The Bin has Restore on every row; a leftover Undo from before would only sit on top of them.
  useEffect(() => { window.dispatchEvent(new Event("vellum:undo-dismiss")); void load(); }, [load]);
  const changed = () => window.dispatchEvent(new CustomEvent("vellum:synced", { detail: { highlights: true } }));

  async function restore(entry: BinEntry) {
    if (entry.type === "item") await restoreHighlight(entry.item.id);
    else await restoreNoteVersion(entry.item.id, entry.at);
    changed();
    await load();
  }

  async function purge(entry: BinEntry) {
    await purgeHighlight(entry.item.id, entry.type === "note" ? entry.at : undefined);
    setConfirm("");
    changed();
    await load();
  }

  async function empty() {
    for (const entry of entries || []) await purgeHighlight(entry.item.id, entry.type === "note" ? entry.at : undefined);
    setConfirm("");
    changed();
    await load();
  }

  const asked = confirm && confirm !== "all" ? entries?.find((entry) => entry.key === confirm) : undefined;
  const count = entries?.length || 0;

  return (
    <Sheet onClose={onClose} label="Recently deleted" testId="bin-sheet" className="bin-panel">
      <SheetHeader title="Recently deleted" sub={count ? `${count} ${count === 1 ? "item" : "items"}` : undefined}>
        <button type="button" className="bin-empty-btn" data-testid="bin-empty" disabled={!count} onClick={() => setConfirm("all")}>Empty Bin</button>
        <button type="button" className="vsheet-round" aria-label="Close" title="Close" data-testid="bin-close" onClick={onClose}>{closeIcon}</button>
      </SheetHeader>
      <div className="bin-body" data-testid="bin-body">
        {confirm === "all" ? (
          <div className="bin-confirm" role="alertdialog" aria-label="Empty the Bin" data-testid="bin-confirm">
            <p>Delete {count === 1 ? "this 1 item" : `all ${count} items`} for good? It disappears on every device. Backups keep a copy for a few weeks.</p>
            <div>
              <button type="button" className="danger" data-testid="bin-confirm-yes" onClick={() => void empty()}>Empty Bin</button>
              <button type="button" data-testid="bin-confirm-no" onClick={() => setConfirm("")}>Keep them</button>
            </div>
          </div>
        ) : null}
        {asked ? (
          <div className="bin-confirm" role="alertdialog" aria-label="Delete now" data-testid="bin-confirm">
            <p>Delete this {asked.type === "note" ? "comment" : itemLabel(asked.item).toLowerCase()} for good? It disappears on every device. Backups keep a copy for a few weeks.</p>
            <div>
              <button type="button" className="danger" data-testid="bin-confirm-yes" onClick={() => void purge(asked)}>Delete now</button>
              <button type="button" data-testid="bin-confirm-no" onClick={() => setConfirm("")}>Keep it</button>
            </div>
          </div>
        ) : null}
        {entries === null ? null : entries.length === 0 ? (
          <div className="bin-empty" data-testid="bin-none"><strong>Nothing here</strong>Deleted items and cleared comments stay here for 30 days.</div>
        ) : (
          <>
            <p className="bin-note">Kept for 30 days. Restore brings it back on all your devices.</p>
            <ul className="bin-list" data-testid="bin-list">
              {entries.map((entry) => (
                <li key={entry.key} className="bin-row" data-testid="bin-row" data-kind={entry.type}>
                  <div className="bin-kind">
                    <span>{entry.type === "note" ? "Comment cleared" : `${itemLabel(entry.item)} deleted`} {ago(entry.at)}</span>
                    <span>· {binDaysLeft(entry.at)} {binDaysLeft(entry.at) === 1 ? "day" : "days"} left</span>
                  </div>
                  <p className="bin-text" data-testid="bin-text">{preview(entry)}</p>
                  {entry.type === "note" ? <div className="bin-kind"><span>On: {(entry.item.text || entry.item.sourceTitle || "a saved item").slice(0, 80)}</span></div> : null}
                  <div className="bin-actions">
                    <button type="button" data-testid="bin-restore" onClick={() => void restore(entry)}>Restore</button>
                    <button type="button" className="danger" data-testid="bin-delete" onClick={() => setConfirm(entry.key)}>Delete now</button>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Sheet>
  );
}
