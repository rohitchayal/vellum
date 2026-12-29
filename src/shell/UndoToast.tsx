import { useEffect, useRef, useState } from "react";
import { restoreHighlight, restoreNoteVersion, getHighlightRaw } from "../storage/db";

/** How long the Undo stays on screen. Long enough to read and tap on a phone, short enough to get out of the way. */
export const UNDO_MS = 6500;

type Undo = { id: number; text: string; run: () => Promise<void> };

/** A global Undo toast: it listens for what the storage layer removes (an item to the Bin, a comment cleared). */
export function UndoHost() {
  const [toast, setToast] = useState<Undo | null>(null);
  const timer = useRef(0);
  const seq = useRef(0);

  useEffect(() => {
    const show = (text: string, run: () => Promise<void>) => {
      window.clearTimeout(timer.current);
      const id = ++seq.current;
      setToast({ id, text, run });
      timer.current = window.setTimeout(() => setToast((prev) => (prev?.id === id ? null : prev)), UNDO_MS);
    };
    const changed = () => window.dispatchEvent(new CustomEvent("vellum:synced", { detail: { highlights: true } }));
    const onDeleted = (event: Event) => {
      const { id, label } = (event as CustomEvent<{ id: string; label?: string }>).detail;
      show(`${label || "Item"} deleted`, async () => { await restoreHighlight(id); changed(); });
    };
    const onCleared = (event: Event) => {
      const { id, text } = (event as CustomEvent<{ id: string; text: string }>).detail;
      show("Comment cleared", async () => {
        const row = await getHighlightRaw(id);
        const version = row?.noteHistory?.find((v) => v.text === text);
        if (version) await restoreNoteVersion(id, version.at);
        changed();
      });
    };
    const onHandwriting = (event: Event) => {
      const { undo, voice } = (event as CustomEvent<{ undo: () => Promise<void>; voice?: boolean }>).detail;
      show(voice ? "Recording deleted" : "Handwriting deleted", undo);
    };
    window.addEventListener("vellum:ink-deleted", onHandwriting);
    const onDismiss = () => { window.clearTimeout(timer.current); setToast(null); };
    window.addEventListener("vellum:undo-dismiss", onDismiss);
    window.addEventListener("vellum:deleted", onDeleted);
    window.addEventListener("vellum:note-cleared", onCleared);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener("vellum:undo-dismiss", onDismiss);
      window.removeEventListener("vellum:deleted", onDeleted);
      window.removeEventListener("vellum:note-cleared", onCleared);
      window.removeEventListener("vellum:ink-deleted", onHandwriting);
    };
  }, []);

  if (!toast) return null;
  const dismiss = () => { window.clearTimeout(timer.current); setToast(null); };
  return (
    <div className="undo-toast" role="status" aria-live="polite" data-testid="undo-toast" key={toast.id}>
      <span>{toast.text}</span>
      <button type="button" data-testid="undo-toast-button" onClick={() => { const run = toast.run; dismiss(); void run(); }}>Undo</button>
    </div>
  );
}
