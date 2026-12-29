import { useLayoutEffect, useRef } from "react";
import { COMMENT_CHANGED, closeCommentEditor, openCommentEditor, takeAdditions, type CommentChange, type CommentEditor } from "./comments";

/** An editing session for one comment. Transcriptions arriving meanwhile are added to its draft. */
export function useCommentEditor(id: string | undefined, onChange: (change: CommentChange, added: string[]) => void) {
  const editor = useRef<CommentEditor | null>(null);
  const callback = useRef(onChange);
  callback.current = onChange;
  useLayoutEffect(() => {
    if (!id) { editor.current = null; return; }
    const current: CommentEditor = openCommentEditor(id);
    editor.current = current;
    const listen = (event: Event) => {
      const change = (event as CustomEvent<CommentChange>).detail;
      if (change.item.id === id) callback.current(change, takeAdditions(current, change));
    };
    window.addEventListener(COMMENT_CHANGED, listen);
    return () => {
      window.removeEventListener(COMMENT_CHANGED, listen);
      closeCommentEditor(current);
      if (editor.current === current) editor.current = null;
    };
  }, [id]);
  return editor;
}
