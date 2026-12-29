import { useRef, useState } from "react";

/** Delete immediately; the Undo toast offers to restore the handwriting. */
export function DeleteHandwriting({ label = "Delete handwriting", testId = "delete-note-ink", onDelete }: {
  label?: string;
  testId?: string;
  onDelete: () => Promise<void>;
}) {
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="vault-ink-actions" onClick={(event) => event.stopPropagation()}>
      {error ? <span className="vault-ink-error" role="alert">{error}</span> : null}
      <button type="button" className="quiet vault-ink-delete" data-testid={testId} aria-label={label} title={label} disabled={busy}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={async () => {
          if (busyRef.current) return;
          busyRef.current = true;
          setBusy(true);
          setError("");
          try { await onDelete(); }
          catch { setError("Couldn't delete this handwriting. Try again."); }
          finally { busyRef.current = false; setBusy(false); }
        }}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6M8.7 8.5v5M11.3 8.5v5" /></svg>
      </button>
    </div>
  );
}
