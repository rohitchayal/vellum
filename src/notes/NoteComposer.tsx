import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, isValidElement, type PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import { palmSuppressed } from "../ink/palm";
import { inkInComment } from "../../shared/commentIntegration";
import { decodeStroke, encodeStroke, inkBounds, simplify, strokePath, strokeWidth, type Ink, type InkPoint } from "../../shared/ink";
import { mergeNoteInk, type NoteInk } from "../../shared/noteInk";
import { filterDeletedBlocks, mergeInkDeletions, type InkDeletions } from "../../shared/inkDeletion";
import { findScratchOutTargets, isScratchOutShape, type ExistingStroke } from "../margins/scratch";
import { isIPad, isIPhone } from "../device";
import { legacyInkConverted, type MarginTranscription } from "../../shared/inkTranscription";
import { notePen } from "../ink/Ink";
import { getHighlight, type Highlight } from "../storage/db";
import { savedVoiceTranscript } from "../../shared/voiceTranscript";
import { COMMENT_CHANGED, closeNoteInk, deleteHandwriting, type HandwritingDeletion, noteOcrStatus, rememberNoteInk, saveNoteInk, transcribeNoteInk, type CommentChange } from "./comments";
import { Dictation } from "./Dictation";

/** Original handwriting, cropped to its strokes and scaled down only when wider than the card. */
export function NoteInkDrawing({ ink, live, overlay = false }: { ink: Pick<Ink, "strokes"> & { text?: string }; live?: InkPoint[] | null; overlay?: boolean }) {
  const strokes = ink.strokes.map(decodeStroke);
  if (live?.length) strokes.push(live);
  const paths = strokes.map((stroke, i) => <path key={i} d={strokePath(stroke)} strokeWidth={strokeWidth(stroke)} />);
  if (overlay) return <svg className="note-ink-live" aria-hidden="true">{paths}</svg>;
  const points = strokes.flat();
  if (!points.length) return null;
  const pad = 5;
  const x = Math.min(...points.map((p) => p[0])) - pad;
  const y = Math.min(...points.map((p) => p[1])) - pad;
  const w = Math.max(...points.map((p) => p[0])) - x + pad;
  const h = Math.max(...points.map((p) => p[1])) - y + pad;
  return (
    <svg className="note-ink-drawing" viewBox={`${x} ${y} ${w} ${h}`} width={w} height={h} style={{ aspectRatio: `${w} / ${h}` }} role="img" aria-label={ink.text ? `Handwritten: ${ink.text}` : "Handwritten note"}>
      {paths}
    </svg>
  );
}

export function useNoteOcrStatus(id: string) {
  const [, force] = useState(0);
  useEffect(() => {
    const on = (event: Event) => { if ((event as CustomEvent).detail?.id === id) force((n) => n + 1); };
    window.addEventListener("vellum:note-ocr", on);
    return () => window.removeEventListener("vellum:note-ocr", on);
  }, [id]);
  return noteOcrStatus(id);
}

/** Saved comment handwriting, shown below the typed comment. */
export function SavedNoteInk({ id, blocks, renderDelete }: { id: string; blocks?: NoteInk[]; renderDelete?: (blockId: string, index: number) => ReactNode }) {
  const status = useNoteOcrStatus(id);
  if (!blocks?.length) return null;
  const pending = blocks.some((b) => !b.transcribed);
  return (
    <div className="note-ink-saved" data-testid="note-ink">
      {blocks.map((b, i) => renderDelete ? (
        <div className="vault-ink-block" key={b.id} data-testid="vault-ink-block">
          <div className="vault-ink-drawing"><NoteInkDrawing ink={b} /></div>
          {renderDelete(b.id, i)}
        </div>
      ) : <NoteInkDrawing key={b.id} ink={b} />)}
      {pending ? (
        <div className="note-ink-status" role="status">
          {status === "reading" ? "Reading handwriting…" :
            blocks.some((b) => b.closed && !b.transcribed) ? <>Handwriting kept (not transcribed). <button type="button" onClick={(event) => { event.stopPropagation(); void transcribeNoteInk(id); }}>Try again</button></> :
            null}
        </div>
      ) : null}
    </div>
  );
}

type Active = {
  id: string;
  pointer?: number;
  points: InkPoint[];
  block: NoteInk;
  /** Written on a previously empty note. */
  overlay: boolean;
};

function makeBlock(previous: NoteInk, strokes: string[]): NoteInk {
  const b = inkBounds({ strokes });
  return { ...previous, w: Math.ceil((b?.x || 0) + (b?.w || 0) + 4), h: Math.ceil((b?.y || 0) + (b?.h || 0) + 4), strokes, updatedAt: Date.now() };
}

const pendingClose = new Map<string, ReturnType<typeof setTimeout>>();
export const FLUSH_NOTE_INK = "vellum:flush-note-ink";
export type NoteInkFlush = { id: string; promises: Promise<void>[]; hasInk: boolean };

export function NoteComposer({ id, value, ink, legacyInk, card, children, onInkStart, reader = false }: {
  id: string;
  /** Reader cards replace converted handwriting with its typed text. The Vault keeps showing the original ink. */
  reader?: boolean;
  value: string;
  ink?: NoteInk[];
  /** Existing margin or page handwriting, displayed read-only and stored where it always was. */
  legacyInk?: Ink;
  card: boolean;
  children: ReactNode;
  onInkStart?: () => void;
}) {
  const pencil = isIPad() && !isIPhone();
  const phoneReader = reader && isIPhone();
  const voiceItem = useSavedVoice(id);
  const voiceText = savedVoiceTranscript(voiceItem, value);
  const hasVoice = Boolean(voiceText);
  // WebKit finds editable elements across the whole area around a Pencil stroke, even beneath an overlay.
  // On iPad, keep the textarea out of the document until the reader taps with a finger.
  const [typing, setTyping] = useState(false);
  const typingRef = useRef(false);
  const lastPointer = useRef("");


  const legacyStatus = useLegacyInkStatus(id, reader ? legacyInk : undefined, voiceItem);
  const hasLegacy = Boolean(legacyInk?.strokes.length && inkBounds(legacyInk)) && !phoneReader &&
    (!reader || (legacyStatus.loaded && !legacyStatus.converted));
  const legacyText = reader && legacyStatus.loaded && legacyStatus.converted && !inkInComment(voiceItem) ? separateLegacyText(legacyInk, voiceItem, value) : "";
  const hasSeparateText = Boolean(savedVoiceTranscript(voiceItem, value) || legacyText);
  const pencilAt = useRef(-1e9);
  const finger = useRef<{ id: number; x: number; y: number; t: number } | null>(null);
  const touchActivated = useRef(-1e9);
  useEffect(() => {
    const node = root.current;
    if (!node || !pencil) return;
    const touchEnd = (event: TouchEvent) => {
      const touch = Array.from(event.changedTouches)[0] as (Touch & { touchType?: string }) | undefined;
      if (!touch || touch.touchType === "stylus" || performance.now() - touchActivated.current > 700) return;
      touchActivated.current = -1e9;
      const ta = node.querySelector("textarea");
      if (typingRef.current && ta) {
        const top = scroll.current?.scrollTop ?? 0;
        ta.focus({ preventScroll: true });
        if (scroll.current) scroll.current.scrollTop = top;
        if (event.cancelable) event.preventDefault();
      }
    };
    const touchStart = (event: TouchEvent) => {
      const stylus = Array.from(event.changedTouches).some((t) => (t as Touch & { touchType?: string }).touchType === "stylus");
      if (!stylus || !node.contains(event.target as Node)) return;
      if ((event.target as Element).closest?.("button, a")) return;
      stopTypingRef.current();
      if (event.cancelable) event.preventDefault();
    };
    window.addEventListener("touchend", touchEnd, { passive: false });
    node.addEventListener("touchstart", touchStart, { passive: false, capture: true });
    return () => {
      window.removeEventListener("touchend", touchEnd);
      node.removeEventListener("touchstart", touchStart, true);
    };
  }, [pencil]);
  const root = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const textArea = useRef<HTMLDivElement>(null);
  const lower = useRef<HTMLDivElement>(null);
  const [blocks, setBlocks] = useState<NoteInk[]>(ink || []);
  const blocksRef = useRef(blocks);
  const deletedRef = useRef<InkDeletions>({});
  const active = useRef<Active | null>(null);
  const [, redraw] = useState(0);
  const [error, setError] = useState("");
  const chain = useRef<Promise<void>>(Promise.resolve());
  const valueRef = useRef(value);
  valueRef.current = value;
  const stopTypingRef = useRef<() => void>(() => undefined);

  function merge(next: NoteInk[] | undefined) {
    const merged = filterDeletedBlocks(mergeNoteInk(blocksRef.current, next), deletedRef.current);
    blocksRef.current = merged;
    setBlocks(merged);
  }

  function receive(row: Highlight) {
    if (row.inkDeleted) {
      deletedRef.current = mergeInkDeletions(deletedRef.current, row.inkDeleted);
      const a = active.current;
      if (a) {
        const kept = filterDeletedBlocks([a.block], deletedRef.current)[0];
        if (deletedRef.current.blocks?.includes(a.id) || (!kept && a.block.strokes.length)) active.current = null;
        else if (kept) a.block = kept;
      }
    }
    if (row.noteInk || row.inkDeleted) merge(row.noteInk || []);
  }

  useEffect(() => { if (ink?.length) merge(ink); }, [ink]);
  useEffect(() => {
    let alive = true;
    const on = (event: Event) => {
      const item = (event as CustomEvent<CommentChange>).detail.item;
      if (item.id === id) receive(item);
    };
    const synced = () => { void getHighlight(id).then((row) => { if (alive && row) receive(row); }); };
    window.addEventListener(COMMENT_CHANGED, on);
    window.addEventListener("vellum:synced", synced);
    synced();
    return () => {
      alive = false;
      window.removeEventListener(COMMENT_CHANGED, on);
      window.removeEventListener("vellum:synced", synced);
    };
  }, [id]);

  function persist(block: NoteInk) {
    merge([block]);
    chain.current = chain.current.then(async () => {
      try {
        await saveNoteInk(id, block);
        setError("");
      } catch {
        setError("Handwriting couldn't be saved yet. It will be saved again automatically.");
      }
    });
  }

  /** Unconverted handwriting as it is displayed, in the coordinates of the scrollable note. */
  function erasableStrokes(a: Active): { existing: ExistingStroke[]; source: Map<string, string[]> } {
    const existing: ExistingStroke[] = [];
    const source = new Map<string, string[]>();
    const add = (id: string, strokes: string[], points: (p: InkPoint) => [number, number]) => {
      source.set(id, strokes);
      strokes.forEach((s, strokeIndex) => existing.push({ noteId: id, strokeIndex, points: decodeStroke(s).map(points) }));
    };
    if (!blocksRef.current.find((b) => b.id === a.id)?.transcribed) {
      const own = filterDeletedBlocks([a.block], deletedRef.current)[0];
      if (own?.strokes.length) add(a.id, own.strokes, (p) => [p[0], p[1]]);
    }
    for (const b of blocksRef.current) {
      if (b.id === a.id || b.transcribed || phoneReader) continue;
      const wrappers = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-ink-block]") || []);
      const svg = wrappers.find((w) => w.dataset.inkBlock === b.id)?.querySelector("svg");
      const matrix = svg?.getScreenCTM();
      if (!svg || !matrix) continue;
      add(b.id, b.strokes, (p) => {
        const screen = new DOMPoint(p[0], p[1]).matrixTransform(matrix);
        const local = contentPoint(screen.x, screen.y);
        return local ? [local[0], local[1]] : [p[0], p[1]];
      });
    }
    return { existing, source };
  }

  function finishStroke(allowErase = true) {
    const a = active.current;
    if (!a || a.pointer === undefined) return;
    const points = a.points;
    a.pointer = undefined;
    a.points = [];
    if (points.length) {
      const candidate = points.map((p) => [p[0], p[1]] as [number, number]);
      if (allowErase && isScratchOutShape(candidate)) {
        const { existing, source } = erasableStrokes(a);
        const hits = findScratchOutTargets(candidate, existing);
        if (hits.length) {
          const grouped = new Map<string, string[]>();
          for (const hit of hits) {
            const stroke = source.get(hit.noteId)?.[hit.strokeIndex];
            if (stroke === undefined) continue;
            grouped.set(hit.noteId, [...(grouped.get(hit.noteId) || []), stroke]);
          }
          const targets = Array.from(grouped, ([blockId, strokes]) => ({ blockId, strokes }));
          const local: Record<string, string[]> = {};
          const gone: string[] = [];
          for (const t of targets) {
            local[t.blockId] = t.strokes;
            const all = source.get(t.blockId) || [];
            if (all.every((s) => t.strokes.includes(s))) gone.push(t.blockId);
          }
          deletedRef.current = mergeInkDeletions(deletedRef.current, { strokes: local, blocks: gone });
          const kept = filterDeletedBlocks([a.block], deletedRef.current)[0];
          if (!kept || !kept.strokes.length) active.current = null;
          else a.block = kept;
          merge([]);
          const deletion: HandwritingDeletion = { kind: "strokes", targets };
          chain.current = chain.current.then(async () => {
            try {
              await deleteHandwriting(id, deletion);
              setError("");
            } catch {
              setError("Handwriting couldn't be erased. Close and reopen the note to see the saved writing.");
            }
          });
          redraw((n) => n + 1);
          return;
        }
      }
      a.block = makeBlock(a.block, [...a.block.strokes, encodeStroke(simplify(points))]);
      persist(a.block);
    }
    redraw((n) => n + 1);
  }

  function closeWriting() {
    finishStroke();
    const ids = blocksRef.current.filter((b) => !b.closed).map((b) => b.id);
    active.current = null;
    if (!ids.length) return;
    const saved = chain.current;
    return saved.then(() => closeNoteInk(id, ids));
  }

  /** Coordinates of the whole scrollable note, independent of scroll position, card size and scale. */
  function contentPoint(clientX: number, clientY: number, pressure = 0.5): InkPoint | null {
    const container = scroll.current;
    if (!container) return null;
    const rect = container.getBoundingClientRect();
    const sx = container.offsetWidth && rect.width ? rect.width / container.offsetWidth : 1;
    const sy = container.offsetHeight && rect.height ? rect.height / container.offsetHeight : 1;
    return [
      (clientX - rect.left) / sx - container.clientLeft + container.scrollLeft,
      (clientY - rect.top) / sy - container.clientTop + container.scrollTop,
      pressure || 0.5,
    ];
  }

  function stopTyping() {
    if (!pencil || !typingRef.current) return;
    const ta = root.current?.querySelector("textarea");
    const top = scroll.current?.scrollTop ?? 0;
    ta?.blur();
    typingRef.current = false;
    flushSync(() => setTyping(false));
    if (scroll.current) scroll.current.scrollTop = top;
  }

  function startTyping(caret?: number) {
    if (!pencil) return;
    const top = scroll.current?.scrollTop ?? 0;
    typingRef.current = true;
    flushSync(() => setTyping(true));
    const ta = root.current?.querySelector("textarea");
    if (!ta) return;
    ta.focus({ preventScroll: true });
    const position = caret ?? ta.value.length;
    ta.setSelectionRange(position, position);
    if (scroll.current) scroll.current.scrollTop = top;
  }

  function down(event: ReactPointerEvent<HTMLDivElement>) {
    if (!pencil || event.pointerType !== "pen") return;
    const target = event.target as Element;
    if (target.closest("button, a, audio, .note-dictation-status")) return;
    event.preventDefault();
    event.stopPropagation();
    if (active.current?.pointer !== undefined) return;
    notePen();
    pencilAt.current = performance.now();
    finger.current = null;
    window.getSelection()?.removeAllRanges();
    onInkStart?.();
    stopTyping();
    const focused = document.activeElement as HTMLElement | null;
    if (focused && root.current?.contains(focused) && focused.matches("textarea, input, [contenteditable=true]")) focused.blur();

    let a = active.current;
    if (a && blocksRef.current.find((b) => b.id === a!.id)?.closed) a = null;
    if (!a) {
      const overlay = !valueRef.current.trim() && !blocksRef.current.some((b) => !reader || !b.transcribed) && !hasLegacy && !hasSeparateText;
      const blockId = crypto.randomUUID();
      a = { id: blockId, points: [], overlay, block: { id: blockId, w: 0, h: 0, strokes: [], createdAt: Date.now() } };
      active.current = a;
    }
    if (a.overlay && valueRef.current.trim()) a.overlay = false;
    const point = contentPoint(event.clientX, event.clientY, event.pressure);
    if (!point) return;
    a.pointer = event.pointerId;
    a.points = [point];
    try { root.current?.setPointerCapture(event.pointerId); } catch { /* synthetic or finished pointer */ }
    redraw((n) => n + 1);
  }

  function move(event: ReactPointerEvent<HTMLDivElement>) {
    const a = active.current;
    if (!a || a.pointer !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const coalesced = event.nativeEvent.getCoalescedEvents?.() || [];
    const samples = coalesced.length ? coalesced : [event.nativeEvent];
    for (const sample of samples) {
      const point = contentPoint(sample.clientX, sample.clientY, sample.pressure);
      if (point) a.points.push(point);
    }
    redraw((n) => n + 1);
  }

  stopTypingRef.current = stopTyping;

  function up(event: ReactPointerEvent<HTMLDivElement>) {
    const a = active.current;
    if (event.pointerType === "pen" && a?.pointer === event.pointerId) pencilAt.current = performance.now();
    if (!a || a.pointer !== event.pointerId) return;
    event.stopPropagation();
    finishStroke(event.type !== "pointercancel");
  }

  function downAny(event: ReactPointerEvent<HTMLDivElement>) {
    if (!pencil) {
      // Phone and desktop keep their own editor.
      lastPointer.current = event.pointerType;
    } else lastPointer.current = event.pointerType;
    if (event.pointerType === "touch" || (pencil && event.pointerType === "mouse" && event.button === 0)) {
      if (event.pointerType === "touch" && palmSuppressed()) {
        finger.current = null;
        return;
      }
      pencilAt.current = -1e9;
      const target = event.target as Element;
      // Direct taps on an active textarea use the browser's own caret placement and keyboard.
      finger.current = pencil && event.isPrimary && !target.closest("textarea, input, button, a, .note-dictation-status, .note-ink-status")
        ? { id: event.pointerId, x: event.clientX, y: event.clientY, t: performance.now() }
        : null;
    }
    down(event);
  }

  function activateAt(x: number, y: number) {
    const preview = root.current?.querySelector<HTMLElement>("[data-testid=comment-preview]");
    let caret = valueRef.current.length;
    if (preview && valueRef.current) {
      const rect = preview.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        caret = caretFromPoint(preview, x, y, valueRef.current.length);
      }
    }
    startTyping(caret);
  }

  function fingerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === "pen") return;
    const f = finger.current;
    finger.current = null;
    if (!f || f.id !== event.pointerId) return;
    if (performance.now() - f.t > 600 || Math.hypot(event.clientX - f.x, event.clientY - f.y) > 10) return;
    if (event.pointerType === "touch" && palmSuppressed()) return;
    activateAt(event.clientX, event.clientY);
    if (event.pointerType === "touch") {
      // Safari opens the keyboard only for focus requested during the end of a touch.
      touchActivated.current = performance.now();
    }
  }

  const current = active.current;
  const activeTranscribed = Boolean(reader && current && blocks.find((b) => b.id === current.id)?.transcribed);
  const a = activeTranscribed ? null : current;
  const overlay = Boolean(a?.overlay && !value.trim());
  const shownCount = phoneReader ? 0 : blocks.filter((b) => !reader || !b.transcribed).length;
  // On iPad, converted handwriting leaves free writing space directly below the typed text.
  const shownBlocks = shownCount > 0 || (reader && pencil && !phoneReader &&
    (blocks.length > 0 || Boolean(legacyInk?.strokes.length)) && Boolean(value.trim()));
  const readerHasContent = reader && Boolean(value.trim() || shownCount || hasLegacy || hasSeparateText);

  useLayoutEffect(() => {
    const container = scroll.current;
    if (!container || !card) return;
    const ta = container.querySelector("textarea");
    const preview = container.querySelector<HTMLElement>("[data-testid=comment-preview]");
    const field = ta || preview;
    if (!field) return;
    if (!((shownBlocks || hasLegacy || hasSeparateText || readerHasContent) && !overlay)) {
      field.style.removeProperty("--note-comment-height");
      return;
    }
    const fit = () => {
      const top = container.scrollTop;
      field.style.setProperty("--note-comment-height", "auto");
      const height = ta ? ta.scrollHeight : preview!.scrollHeight;
      field.style.setProperty("--note-comment-height", Math.max(reader ? 40 : 64, Math.ceil(height)) + "px");
      container.scrollTop = top;
    };
    fit();
    // The card can change width with rotation, and web fonts can load after the first measurement.
    let width = field.clientWidth;
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => {
      if (field.clientWidth !== width) { width = field.clientWidth; fit(); }
    }) : null;
    observer?.observe(field);
    document.fonts?.addEventListener("loadingdone", fit);
    return () => {
      observer?.disconnect();
      document.fonts?.removeEventListener("loadingdone", fit);
    };
  }, [shownBlocks, hasLegacy, hasSeparateText, readerHasContent, reader, value, card, overlay, typing]);

  const latest = useRef({ finishStroke, closeWriting });
  latest.current = { finishStroke, closeWriting };

  useEffect(() => {
    const node = root.current;
    if (!node) return;
    // Prevent iPad Scribble from turning Pencil writing into text. Finger touches keep their normal behavior.
    const touch = (event: TouchEvent) => {
      if (!pencil) return;
      const touches = Array.from(event.changedTouches) as (Touch & { touchType?: string })[];
      const target = event.target as Element | null;
      if (target?.closest("button")) return;
      if (touches.some((t) => t.touchType === "stylus") && event.cancelable) event.preventDefault();
    };
    const writing = () => pencil && (active.current?.pointer !== undefined || performance.now() - pencilAt.current < 500);
    const mouse = (event: MouseEvent) => {
      if (writing()) event.preventDefault();
    };
    // iOS may focus the textarea after the Pencil lifts. Keep the keyboard dismissed until a finger taps.
    const fingerDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse" || event.pointerType === "touch") pencilAt.current = -1e9;
    };
    node.addEventListener("pointerdown", fingerDown, true);
    const focus = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      if (writing() && target.matches("textarea, input")) target.blur();
    };
    node.addEventListener("touchstart", touch, { passive: false });
    node.addEventListener("touchmove", touch, { passive: false });
    node.addEventListener("touchend", touch, { passive: false });
    node.addEventListener("mousedown", mouse);
    node.addEventListener("focusin", focus);
    const hide = () => {
      const a = active.current;
      if (!a) return;
      latest.current.finishStroke();
      if (a.block.strokes.length) rememberNoteInk(id, a.block);
    };
    const visibility = () => { if (document.visibilityState === "hidden") hide(); };
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      node.removeEventListener("touchstart", touch);
      node.removeEventListener("touchmove", touch);
      node.removeEventListener("touchend", touch);
      node.removeEventListener("mousedown", mouse);
      node.removeEventListener("focusin", focus);
      node.removeEventListener("pointerdown", fingerDown, true);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [id, pencil]);

  useEffect(() => {
    const pending = pendingClose.get(id);
    if (pending) { clearTimeout(pending); pendingClose.delete(id); }
    return () => {
      latest.current.finishStroke();
      const ids = blocksRef.current.filter((b) => !b.closed).map((b) => b.id);
      if (!ids.length) return;
      const saved = chain.current;
      // React's development remount should not close a note that is still open.
      const t = setTimeout(() => {
        pendingClose.delete(id);
        void saved.then(() => closeNoteInk(id, ids));
      }, 0);
      pendingClose.set(id, t);
    };
  }, [id]);

  useEffect(() => {
    const flush = (event: Event) => {
      const detail = (event as CustomEvent<NoteInkFlush>).detail;
      if (detail.id !== id) return;
      latest.current.finishStroke();
      detail.hasInk ||= blocksRef.current.some((block) => block.strokes.length > 0 && !block.transcribed);
      detail.promises.push(chain.current);
    };
    window.addEventListener(FLUSH_NOTE_INK, flush);
    return () => window.removeEventListener(FLUSH_NOTE_INK, flush);
  }, [id]);

  // Leaving the expanded card (for example with Return) also finishes its handwriting.
  const wasCard = useRef(card);
  useEffect(() => {
    if (wasCard.current && !card) void latest.current.closeWriting();
    wasCard.current = card;
  }, [card]);

  const stacked = (shownBlocks || hasLegacy || hasSeparateText || readerHasContent) && !overlay;
  const previous = overlay || phoneReader ? [] : blocks.filter((b) => b.id !== active.current?.id && (!reader || !b.transcribed));
  const showLower = pencil && !overlay && (hasLegacy || hasSeparateText || blocks.length > 0 || Boolean(legacyInk?.strokes.length) || Boolean(value.trim()));
  const activeBounds = a ? (() => {
    const pts = [...a.block.strokes.flatMap(decodeStroke), ...a.points];
    return pts.length ? Math.max(...pts.map((p) => p[1])) : 0;
  })() : 0;

  // Keep enough scrollable space after strokes written anywhere in the note.
  useLayoutEffect(() => {
    const container = scroll.current;
    if (!container || !a) return;
    const lowerNode = lower.current;
    if (lowerNode) {
      const offset = lowerNode.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
      lowerNode.style.minHeight = Math.max(card ? 120 : 72, activeBounds - offset + 24) + "px";
    }
  });

  const passive = pencil && !typing;
  const placeholder = isValidElement<{ placeholder?: string }>(children) ? children.props.placeholder || "Add a note…" : "Add a note…";

  return (
    <div
      ref={root}
      className={["pop-composer note-composer", card ? "in-card" : "compact", stacked ? "has-ink" : "", overlay ? "writing-overlay" : "", reader ? "reader-note" : ""].filter(Boolean).join(" ")}
      data-testid="note-composer"
      data-typing={pencil ? (typing ? "true" : "false") : undefined}
      onPointerDownCapture={downAny}
      onPointerMove={move}
      onPointerMoveCapture={(event) => {
        const f = finger.current;
        if (f && f.id === event.pointerId && Math.hypot(event.clientX - f.x, event.clientY - f.y) > 10) finger.current = null;
      }}
      onPointerOverCapture={(event) => {
        // A hovering Pencil ends typing before it touches down.
        if (pencil && event.pointerType === "pen" && typingRef.current) {
          const target = event.target as Element;
          if (!target.closest("button")) stopTyping();
        }
      }}
      onPointerUp={(event) => { up(event); fingerUp(event); }}
      onPointerCancel={(event) => { finger.current = null; up(event); }}
      onLostPointerCapture={up}
      onBlur={(event) => {
        if (!pencil || !typingRef.current || !(event.target instanceof HTMLTextAreaElement)) return;
        typingRef.current = false;
        setTyping(false);
      }}
    >
      <div className="note-field-scroll" ref={scroll}>
        <div className="note-text-area" ref={textArea}>
          {passive ? (
            <div
              className={"pop-comment note-comment-preview" + (value ? "" : " is-empty")}
              data-testid="comment-preview"
              role="textbox"
              aria-label="Comment"
              aria-readonly="true"
              aria-multiline="true"
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  event.stopPropagation();
                  startTyping();
                } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
                  startTyping();
                }
              }}
            >{value ? value + (value.endsWith("\n") ? "\n" : "") : placeholder}</div>
          ) : children}
        </div>
        {legacyText ? <div className="note-voice-transcript" data-testid="legacy-ink-text"><p>{legacyText}</p></div> : null}
        {hasVoice ? (
          <div className="note-voice-transcript" data-testid="note-voice-transcript">
            {reader ? null : <div className="note-voice-label">Voice transcript</div>}
            <p>{voiceText}</p>
          </div>
        ) : null}
        {hasLegacy && legacyInk ? (
          <div className="note-ink-below note-ink-legacy" data-testid="legacy-note-ink">
            <NoteInkDrawing ink={legacyInk} />
          </div>
        ) : null}
        {previous.length ? (
          <div className="note-ink-below" data-testid="note-ink">
            {previous.map((b) => <div className="note-ink-block" key={b.id} data-ink-block={b.id}><NoteInkDrawing ink={b} /></div>)}
            <NoteInkStatus id={id} blocks={reader ? previous : blocks} />
          </div>
        ) : null}
        {showLower ? (
          <div className={"note-ink-new" + (previous.length ? " after-ink" : "")} ref={lower} data-testid="note-ink-new" style={{ minHeight: card ? 120 : 72 }} />
        ) : reader && stacked ? <div className="note-writing-space" data-testid="note-writing-space" aria-hidden="true" /> : null}
        {a ? <div className="note-ink-surface" data-testid="note-ink-surface"><NoteInkDrawing overlay ink={{ strokes: a.block.strokes }} live={a.points} /></div> : null}
      </div>
      <Dictation id={id} onStart={onInkStart} />
      {error ? <div className="note-save-error" role="alert">{error}</div> : null}
    </div>
  );
}

/** Offset in the displayed text nearest to a finger tap. */
function caretFromPoint(preview: HTMLElement, x: number, y: number, fallback: number): number {
  const d = preview.ownerDocument as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  let node: Node | null = null;
  let offset = 0;
  if (d.caretPositionFromPoint) {
    const pos = d.caretPositionFromPoint(x, y);
    node = pos?.offsetNode || null;
    offset = pos?.offset || 0;
  } else if (d.caretRangeFromPoint) {
    const range = d.caretRangeFromPoint(x, y);
    node = range?.startContainer || null;
    offset = range?.startOffset || 0;
  }
  if (!node || !preview.contains(node)) return fallback;
  const range = d.createRange();
  range.selectNodeContents(preview);
  range.setEnd(node, offset);
  return Math.min(fallback, range.toString().length);
}

/** Current saved recording, including a transcript that arrives while the card is open. */
function useSavedVoice(id: string): Highlight | null {
  const [item, setItem] = useState<Highlight | null>(null);
  useEffect(() => {
    let alive = true;
    let version = 0;
    const load = () => {
      const current = ++version;
      void getHighlight(id).then((row) => {
        if (alive && current === version) setItem(row || null);
      }).catch(() => undefined);
    };
    const on = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const changed = detail?.id || detail?.item?.id;
      if (!changed || changed === id) load();
    };
    load();
    const events = [COMMENT_CHANGED, "vellum:voice", "vellum:synced", "vellum:ocr-queue"];
    for (const name of events) window.addEventListener(name, on);
    return () => {
      alive = false;
      for (const name of events) window.removeEventListener(name, on);
    };
  }, [id]);
  return item?.id === id ? item : null;
}

function NoteInkStatus({ id, blocks }: { id: string; blocks: NoteInk[] }) {
  const status = useNoteOcrStatus(id);
  if (!blocks.some((b) => b.closed && !b.transcribed)) return null;
  return <div className="note-ink-status" role="status">
    {status === "reading" ? "Reading handwriting…" : <>Handwriting kept (not transcribed). <button type="button" onPointerDown={(event) => event.preventDefault()} onClick={() => void transcribeNoteInk(id)}>Try again</button></>}
  </div>;
}

function separateLegacyText(ink: Ink | undefined, item: Highlight | null, comment: string): string {
  const text = ink?.text?.trim() || "";
  if (!text) return "";
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  return norm(comment).includes(norm(text)) || norm(item?.note || "").includes(norm(text)) ? "" : text;
}

function useLegacyInkStatus(id: string, ink: Ink | undefined, current: Highlight | null) {
  const [result, setResult] = useState<{ key: string; converted: boolean } | null>(null);
  const key = ink ? id + ":" + ink.strokes.join(",") : "";
  useEffect(() => {
    if (!ink) return;
    let alive = true;
    let version = 0;
    const load = async () => {
      const run = ++version;
      try {
        const row = await getHighlight(id);
        const item = row ? { ...row, ink } : { id, ink };
        const { readLegacyInkStatus } = await import("../margins/convert");
        const local: MarginTranscription | undefined = row ? await readLegacyInkStatus({ ...row, ink }) : undefined;
        if (alive && run === version) setResult({ key, converted: legacyInkConverted(item, local) });
      } catch {
        if (alive && run === version) setResult({ key, converted: Boolean(ink.text?.trim()) });
      }
    };
    void load();
    return () => { alive = false; };
  }, [id, key, ink, current]);
  return { loaded: result?.key === key, converted: result?.key === key && result.converted };
}
