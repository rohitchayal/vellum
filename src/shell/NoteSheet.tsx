import { useEffect, useRef, type KeyboardEvent as ReactKey, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useClosing, useScrollLock } from "./sheet";
import { isDesktopNote, useNoteCard } from "../notes/NoteCard";
import { NoteComposer } from "../notes/NoteComposer";
import { isIPad } from "../device";
import type { NoteInk } from "../../shared/noteInk";
import type { Ink } from "../../shared/ink";

/** The resizable note card used by the Vault, matching the reader's note card. */
export function NoteSheet({
  quote,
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
  item,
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
  label?: string;
  multiline?: boolean;
  item?: { id: string; noteInk?: NoteInk[]; ink?: Ink; voice?: ReactNode };
}) {
  const card = useRef<HTMLDivElement>(null);
  const localField = useRef<HTMLTextAreaElement>(null);
  const field = fieldRef || localField;
  const live = useRef({ value, onSave, onClose });
  live.current = { value, onSave, onClose };
  const { close } = useClosing(() => {
    live.current.onSave(live.current.value);
    live.current.onClose();
  });
  useScrollLock(true);
  const noteCard = useNoteCard(true);
  useEffect(() => {
    const node = field.current;
    // On iPad, leave the Pencil free to write without raising the keyboard first.
    if (isIPad()) return;
    const id = window.setTimeout(() => node?.focus({ preventScroll: true }), 40);
    return () => window.clearTimeout(id);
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

  const textarea = (
    <textarea
      ref={field as RefObject<HTMLTextAreaElement>}
      className="pop-comment"
      data-testid="comment"
      rows={multiline ? 6 : 3}
      value={value}
      placeholder={isIPad() && placeholder === "Add a note…" ? "Add a note with Apple Pencil…" : placeholder}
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
  );
  return createPortal(
    <>
      <div className="note-backdrop note-card-backdrop" data-testid="note-backdrop" aria-hidden="true" onPointerDown={(event) => { event.preventDefault(); close(); }} />
      <div
        ref={card}
        className={"pop note-sheet note-card kept" + (isDesktopNote() ? " desktop-note" : "")}
        style={noteCard.style}
        data-sheet=""
        data-testid={testId}
        role="dialog"
        aria-label="Note"
        aria-modal="true"
      >
        {noteCard.grip}
        <div className="vsheet-head note-head" data-testid="note-head">
          <div className="vsheet-title"><h2>Note</h2></div>
          <div className="note-card-actions">
            <button type="button" className="note-card-done" data-testid="note-done" aria-label="Done" title="Done" onPointerDown={(event) => event.preventDefault()} onClick={close}>Done</button>
          </div>
        </div>
        {quote ? <blockquote className="note-quote" data-testid="note-quote">{quote}</blockquote> : null}
        <div className="pop-kept">
          {suggest}
          {item ? <NoteComposer key={item.id} id={item.id} value={value} ink={item.noteInk} legacyInk={item.ink} card>{textarea}</NoteComposer> :
            <div className="pop-composer">{textarea}</div>}
          {item?.voice}
        </div>
      </div>
    </>,
    document.body,
  );
}
