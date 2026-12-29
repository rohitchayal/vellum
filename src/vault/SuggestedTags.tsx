import { useEffect, useRef, useState } from "react";
import { cleanTag, pendingTags, type SuggestionItem } from "../../shared/tagSuggestions";
import { pageKey } from "../../shared/tagPages";
import "./suggested-tags.css";

/** Vault and Inbox: a suggested hashtag opens its hashtag page, where it can be confirmed. */
export function SuggestedTags({ item, onOpen }: { item: SuggestionItem; onOpen: (tag: string) => void }) {
  const suggestions = pendingTags(item);
  if (!suggestions.length) return null;
  return (
    <div className="hs-tags hs-vault-tags" data-testid="vault-suggestions">
      {suggestions.map(({ tag }) => (
        <button type="button" key={tag} className="hs-suggested" data-testid="suggested-tag" aria-label={"Suggested hashtag #" + tag}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => { event.stopPropagation(); onOpen(tag); }}>#{tag}</button>
      ))}
    </div>
  );
}

export function SuggestionEditor({ original, existing, onConfirm, onRemove, onCancel }: {
  original: string;
  existing: { key: string; name: string }[];
  onConfirm: (tag: string) => Promise<boolean>;
  onRemove: () => Promise<boolean>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(original);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const busyRef = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const node = input.current;
    if (node) {
      node.focus({ preventScroll: true });
      node.setSelectionRange(node.value.length, node.value.length);
    }
    editor.current?.scrollIntoView({ block: "nearest" });
  }, [original]);

  const chosen = cleanTag(value);
  const selectedExisting = existing.find((row) => row.key === chosen);
  const query = pageKey(value);
  const filtering = query && query !== original;
  const matches = existing.filter((row) => !filtering || row.key.includes(query) || row.key === chosen);
  const picks = [
    ...existing.filter((row) => row.key === original),
    ...matches.filter((row) => row.key !== original),
  ];
  // While refining a new name, show matching existing tags; if none match, keep the original choices available.
  const visible = (filtering && !matches.length ? existing : picks).slice(0, 12);

  async function perform(action: () => Promise<boolean>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const ok = await action();
      if (!ok) setError("This suggestion changed. Close the editor and try again.");
    } catch {
      setError("Could not save this hashtag. Try again.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function confirm() {
    if (!chosen) {
      setError("Use letters, numbers and hyphens, up to 40 characters.");
      return;
    }
    void perform(() => onConfirm(chosen));
  }

  return (
    <form ref={editor} className="hs-editor" data-testid="suggestion-editor" onClick={(event) => event.stopPropagation()}
      onSubmit={(event) => { event.preventDefault(); confirm(); }}>
      <label className="hs-label" htmlFor={"hs-input-" + original}>Suggested hashtag</label>
      <div className="hs-input-wrap">
        <span aria-hidden="true">#</span>
        <input ref={input} id={"hs-input-" + original} data-testid="suggestion-input" value={value} disabled={busy}
          aria-label="Suggested hashtag" enterKeyHint="done" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          onChange={(event) => { setValue(event.target.value.replace(/^#/, "")); setError(""); }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape") { event.preventDefault(); onCancel(); }
            if (event.key === "Enter") {
              event.preventDefault();
              if (!event.nativeEvent.isComposing) confirm();
            }
          }} />
      </div>
      <p className="hs-help">Rename it, or confirm to move this highlight to Linked as <span className="hs-confirmed">{chosen ? "#" + chosen : "a hashtag"}</span>.</p>
      {visible.length ? (
        <div className="hs-picks" aria-label="Existing hashtags">
          <span className="hs-label">{selectedExisting || picks.length ? "Existing" : ""}</span>
          {visible.map((row) => (
            <button type="button" key={row.key} data-testid="suggestion-pick" aria-pressed={chosen === row.key}
              className={"hs-pick" + (chosen === row.key ? " selected" : "")}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => { setValue(row.key); setError(""); input.current?.focus({ preventScroll: true }); }}>#{row.key}</button>
          ))}
        </div>
      ) : null}
      {error ? <p className="hs-error" role="alert">{error}</p> : null}
      <div className="hs-actions">
        <button type="button" className="hs-remove" data-testid="suggestion-remove" disabled={busy} onClick={() => void perform(onRemove)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" /></svg>Remove
        </button>
        <button type="button" className="hs-cancel" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="submit" className="hs-confirm" data-testid="suggestion-confirm" disabled={busy || !chosen}>Enter to confirm</button>
      </div>
    </form>
  );
}
