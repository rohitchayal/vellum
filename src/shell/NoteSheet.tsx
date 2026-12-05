import { useEffect, useRef, type KeyboardEvent as ReactKey, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { checkIcon, dragToDismiss, useClosing, useScrollLock } from "./sheet";

/**
 * The Apple Books-style note sheet used in the reader: the page steps back, the passage sits
 * under a highlight bar, and a borderless field fills the space above the keyboard. Vault
 * reuses this same sheet (don't build a second one). ✓, swipe down, a tap on the dimmed page
 * or Escape save and close; Return saves and puts the keyboard away, leaving the sheet open.
 */
export function NoteSheet({
  quote,
  createdAt,
  value,
  onChange,
  onSave,
  onClose,
  placeholder = "Add a note…",
  fieldRef,
  suggest,
  onKeyDown,
  testId = "vault-note-sheet",
  label = "Comment",
  multiline = false,
}: {
  quote: string;
  createdAt?: number;
  value: string;
  onChange: (value: string, caret?: number) => void;
  onSave: (value: string) => void;
  onClose: () => void;
  placeholder?: string;
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
  suggest?: ReactNode;
  onKeyDown?: (event: ReactKey<HTMLTextAreaElement>) => boolean | void;
  testId?: string;
  /** What the field is called ("Note" when it is the body of a one-field note). */
  label?: string;
  /** Return writes a new line (a one-field note, Logseq style) instead of putting the keyboard away. */
  multiline?: boolean;
}) {
  const card = useRef<HTMLDivElement>(null);
  const localField = useRef<HTMLTextAreaElement>(null);
  const field = fieldRef || localField;
  const live = useRef({ value, onSave, onClose });
  live.current = { value, onSave, onClose };
  const { closing, close } = useClosing(() => {
    live.current.onSave(live.current.value);
    live.current.onClose();
  });
  useScrollLock(true);
  useEffect(() => {
    const html = document.documentElement;
    html.classList.add("sheet-stacked");
    const node = field.current;
    // After the sheet has risen, put the caret in the field (iOS shows the keyboard).
    const id = window.setTimeout(() => node?.focus({ preventScroll: true }), 40);
    return () => {
      window.clearTimeout(id);
      html.classList.remove("sheet-stacked");
    };
  }, [field]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if ((event.target as HTMLElement).closest?.(".link-suggest, [data-escape-local]")) return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const time = new Date(createdAt || Date.now()).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return createPortal(
    <>
      <div className="note-backdrop" data-testid="note-backdrop" aria-hidden="true" onPointerDown={(event) => { event.preventDefault(); close(); }} />
      <div
        ref={card}
        className={`pop note-sheet kept${closing ? " closing" : ""}`}
        data-sheet=""
        data-testid={testId}
        role="dialog"
        aria-label="Note"
        aria-modal="true"
      >
        <div className="vsheet-head note-head" data-testid="note-head" onPointerDown={(event) => dragToDismiss(event, card.current, close)}>
          <div className="vsheet-title">
            <h2>Note</h2>
            <span className="vsheet-sub">{time}</span>
          </div>
          <div className="vsheet-actions">
            <button type="button" className="vsheet-round primary" data-testid="note-done" aria-label="Done" title="Done" onPointerDown={(event) => event.preventDefault()} onClick={close}>
              {checkIcon}
            </button>
          </div>
        </div>
        {quote ? <blockquote className="note-quote" data-testid="note-quote">{quote}</blockquote> : null}
        <div className="pop-kept">
          {suggest}
          <div className="pop-composer">
            <textarea
              ref={field as RefObject<HTMLTextAreaElement>}
              className="pop-comment"
              data-testid="comment"
              rows={multiline ? 6 : 3}
              value={value}
              placeholder={placeholder}
              aria-label={label}
              enterKeyHint={multiline ? "enter" : "done"}
              autoCapitalize="sentences"
              onChange={(event) => onChange(event.target.value, event.target.selectionStart ?? undefined)}
              onKeyDown={(event) => {
                if (onKeyDown?.(event)) return;
                if (event.key === "Enter" && !event.shiftKey && !multiline) {
                  event.preventDefault();
                  live.current.onSave(live.current.value);
                  event.currentTarget.blur();
                }
              }}
            />
          </div>
        </div>
      </div>
    </>,
    document.body,
  );
}
