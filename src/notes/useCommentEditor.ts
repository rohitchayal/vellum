import { useLayoutEffect, useRef } from "react";
import { COMMENT_CHANGED, closeCommentEditor, integrateDraft, openCommentEditor, takeAdditions, type CommentChange, type CommentEditor } from "./comments";

/** An editing session for one comment. Transcriptions arriving meanwhile are added to its draft. */
export function useCommentEditor(
  id: string | undefined,
  onChange: (change: CommentChange, added: string[]) => void,
  integrated?: (transform: (draft: string) => string, change: CommentChange) => void,
) {
  const editor = useRef<CommentEditor | null>(null);
  const callback = useRef(onChange);
  callback.current = onChange;
  const integrate = useRef(integrated);
  integrate.current = integrated;
  useLayoutEffect(() => {
    if (!id) { editor.current = null; return; }
    const current: CommentEditor = openCommentEditor(id);
    editor.current = current;
    const listen = (event: Event) => {
      const change = (event as CustomEvent<CommentChange>).detail;
      if (change.item.id !== id) return;
      if (change.integrated) {
        const integration = change.integrated;
        if (integrate.current) {
          if (integration.seq > current.integratedSeen) {
            const seen = current.integratedSeen;
            current.integratedSeen = integration.seq;
            current.seen = Math.max(current.seen, integration.seq);
            integrate.current((draft) => integrateDraft(id, draft, seen, integration.seq), change);
          }
        } else callback.current({ item: change.item }, []);
        return;
      }
      callback.current(change, takeAdditions(current, change));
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
