import { useState } from "react";

/** Permanent deletion asks once, inline, because deleted handwriting is not restored by sync. */
export function DeleteHandwriting({ label = "Delete handwriting", testId = "delete-note-ink", onDelete }: {
  label?: string;
  testId?: string;
  onDelete: () => Promise<void>;
}) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="vault-ink-actions" onClick={(event) => event.stopPropagation()}>
      {confirm ? (
        <>
          <span className="vault-ink-question">Delete this handwriting permanently? Your comment stays.</span>
          <button type="button" className="quiet danger" data-testid="confirm-delete-ink" disabled={busy} onClick={async () => {
            setBusy(true);
            try { await onDelete(); setConfirm(false); }
            catch { setError("Couldn't delete this handwriting. Try again."); }
            finally { setBusy(false); }
          }}>Delete</button>
          <button type="button" className="quiet" disabled={busy} onClick={() => { setConfirm(false); setError(""); }}>Cancel</button>
        </>
      ) : (
        <button type="button" className="quiet vault-ink-delete" data-testid={testId} aria-label={label} onClick={() => setConfirm(true)}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6M8.7 8.5v5M11.3 8.5v5" /></svg>
          Delete handwriting
        </button>
      )}
      {error ? <span role="alert">{error}</span> : null}
    </div>
  );
}
