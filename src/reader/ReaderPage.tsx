import { SyncStatus } from "../sync/SyncStatus";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { chipsFor, type Chip, type Intent } from "../../shared/chips";
import { bookFraction } from "../../shared/pages";
import { contextWindow, plainAnswer } from "../../shared/prompts";
import { cfiFor, locateQuote, quoteContext } from "../../shared/vault";
import { lookup, synonymsFor } from "../dict/lookup";
import { assetHrefs, chapterPlain, extractBody, resolveAsset, rewriteHrefs, sanitize, splitHtml } from "../formats/epub/html";
import { ARTICLE_FILE } from "../library/importArticle";
import { openBuffer, readBytes, readText } from "../session";
import { getBook, getHighlight, listHighlights, patchBook, putHighlight, type BookRecord, type Highlight, type Settings } from "../storage/db";
import { loadBytes } from "../storage/files";
import { backfillSummaries, storySoFar } from "./context";
import { useReveal } from "./reveal";
import { InkSession, InkSvg, recognise, type InkFeed } from "../ink/Ink";
import type { Ink } from "../../shared/ink";
import { MAX_TURNS } from "../../shared/prompts";
import { reflows, type ReadingPrefs } from "./prefs";
import { SettingsPanel } from "./SettingsPanel";
import {
  layoutFrame,
  offsetsOf,
  pageOfRange,
  paintFlash,
  paintHighlights,
  rangeFromOffsets,
  readerDocument,
  applyPrefs,
  fontsSettled,
  firstOffsetOnPage,
  showPage,
  textOfHtml,
  firstRect,
  COLUMN_GAP,
} from "./engine";

/** A live selection. start/end are offsets in the whole chapter's text. */
type Selection = { text: string; start: number; end: number; left: number; right: number; top: number; bottom: number };
type Turn = { q: string; a: string; streaming: boolean; error: string };
type Ask = { origin: "chip" | "panel"; intent: Intent; label: string; answer: string; streaming: boolean; error: string; local?: string; thread?: Turn[] };
type InkTarget = { id: string; anchor: { left: number; top: number }; seed?: { x: number; y: number; pressure: number; pointerId: number } };
type InkMark = { id: string; left: number; top: number; ink: Ink };
type Prepared = { key: string; context: Promise<{ surroundingText: string; story: string }> };
type Parts = { chunks: { html: string; textStart: number; textLength: number }[]; fullText: string };

/** Touch screens (iPad, phones): iOS draws its edit menu above a selection, so prefer below. */
function useCoarse() {
  const [coarse] = useState(() => window.matchMedia("(pointer: coarse)").matches);
  return coarse;
}

function useNarrow() {
  const query = "(max-width: 800px)";
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const apply = () => setNarrow(media.matches);
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);
  return narrow;
}

export function ReaderPage({
  book,
  settings,
  prefs,
  onSettings,
  onBack,
  onBook,
  onVault,
  jump,
}: {
  book: BookRecord;
  settings: Settings;
  /** Resolved appearance (theme after Auto, defaults filled). */
  prefs: ReadingPrefs;
  onSettings: (settings: Settings) => void;
  onBack: () => void;
  onBook: (book: BookRecord) => void;
  onVault?: () => void;
  jump?: string;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [spineIndex, setSpineIndex] = useState(book.locator?.spineIndex || 0);
  const [page, setPage] = useState(0);
  const [pages, setPages] = useState(1);
  const [chapterTitle, setChapterTitle] = useState(book.locator?.chapterTitle || book.spine[0]?.title || "");
  const [ready, setReady] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [saved, setSaved] = useState<Highlight | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [popPos, setPopPos] = useState<{ left: number; top: number; width: number; below: boolean; maxHeight: number } | null>(null);
  const [panel, setPanel] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [notice, setNotice] = useState("");
  const [aiReady, setAiReady] = useState<boolean | null>(null);
  const [flashId, setFlashId] = useState("");
  const [popSize, setPopSize] = useState(0);
  const [followDraft, setFollowDraft] = useState("");
  const [inkTarget, setInkTarget] = useState<InkTarget | null>(null);
  const [inkMarks, setInkMarks] = useState<InkMark[]>([]);
  const [inkNotice, setInkNotice] = useState("");
  const [layoutVersion, setLayoutVersion] = useState(0);
  // The frame's listeners are attached once per chapter load; they call through this ref so
  // they always reach the current render's handlers (a stale \`turn\` saw ready=false: taps did not turn pages).
  const live = useRef<{ turn: (delta: number) => Promise<void>; closeSelection: () => void; openKept: (item: Highlight, rects: DOMRect[]) => void; hasSelection: () => boolean; startInk: (item: Highlight, anchor: { left: number; top: number }, seed?: InkTarget["seed"]) => void }>(null!);
  // The appearance the frame shows now, and the passage to keep on screen across reflows.
  const prefsRef = useRef(prefs);
  const anchorRef = useRef<{ spine: number; chunk: number; offset: number; page: number } | null>(null);
  const reflowing = useRef<Promise<void> | null>(null);
  const reflowAgain = useRef(false);
  const inkFeed = useRef<InkFeed>(null);
  const narrow = useNarrow();
  const coarse = useCoarse();
  const layout = useRef({ column: 1, gap: COLUMN_GAP, chars: 1 });
  const cache = useRef(new Map<number, string>());
  const partsCache = useRef(new Map<number, Parts>());
  const chunk = useRef({ spineIndex: 0, textStart: 0, textLength: 1, index: 0, count: 1, fullLength: 1, plainLength: 1 });
  const highlightsRef = useRef<Highlight[]>([]);
  const selectionRef = useRef<Selection | null>(null);
  const prepared = useRef<Prepared | null>(null);
  const warmedAt = useRef(0);
  const askToken = useRef(0);
  const flashTimers = useRef<number[]>([]);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const pageRef = useRef(page);
  pageRef.current = page;
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const spineIndexRef = useRef(spineIndex);
  spineIndexRef.current = spineIndex;
  highlightsRef.current = highlights;
  selectionRef.current = selection;
  const article = book.kind === "article";

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !ready) return;
    // Rotation, Split View, window resize: re-measure and keep the same passage on screen.
    const observer = new ResizeObserver(() => {
      if (!frame.contentDocument?.getElementById("flow")) return;
      void reflowKeepingPlace(true);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [ready]);

  /** Remember the first character on screen, so a reflow can bring the same passage back. */
  function captureAnchor() {
    const frame = frameRef.current;
    const root = frame?.contentDocument?.getElementById("flow");
    if (!frame || !root || reflowing.current) return;
    const c = chunk.current;
    const known = anchorRef.current;
    if (known && known.spine === c.spineIndex && known.chunk === c.index && known.page === pageRef.current) return;
    const offset = firstOffsetOnPage(frame, root, pageRef.current, layout.current.column, layout.current.gap);
    anchorRef.current = offset === null ? null : { spine: c.spineIndex, chunk: c.index, offset, page: pageRef.current };
  }

  // After each page settles, note what is on it (cheap: a binary search over line boxes).
  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(captureAnchor, 120);
    return () => window.clearTimeout(timer);
  }, [ready, page, spineIndex]);

  /**
   * Re-measure the pages and turn to the one holding the remembered passage. Runs one at a
   * time; changes that arrive meanwhile (a slider being dragged) collapse into one more pass.
   */
  async function reflowKeepingPlace(onlyIfResized = false): Promise<void> {
    if (reflowing.current) {
      reflowAgain.current = true;
      return reflowing.current;
    }
    const run = async () => {
      do {
        reflowAgain.current = false;
        const frame = frameRef.current;
        const root = frame?.contentDocument?.getElementById("flow");
        if (!frame || !root) return;
        const started = performance.now();
        await fontsSettled(frame, prefsRef.current);
        const measured = layoutFrame(frame);
        if (onlyIfResized && !reflowAgain.current && Math.abs(measured.column - layout.current.column) < 2 && measured.pages === pagesRef.current) return;
        layout.current = { ...layout.current, column: measured.column, gap: measured.gap };
        const anchor = anchorRef.current;
        const c = chunk.current;
        let target = Math.min(pageRef.current, measured.pages - 1);
        if (anchor && anchor.spine === c.spineIndex && anchor.chunk === c.index) {
          const range = rangeFromOffsets(root, anchor.offset, anchor.offset + 1);
          if (range) target = pageOfRange(frame, range, measured.column, measured.gap, measured.pages);
        }
        showPage(frame, target, measured.column, measured.gap);
        pageRef.current = target;
        pagesRef.current = measured.pages;
        if (anchor) anchorRef.current = { ...anchor, page: target };
        setPages(measured.pages);
        setPage(target);
        setLayoutVersion((value) => value + 1);
        window.__vellumPerf = { ...(window.__vellumPerf || {}), reflowMs: Math.round(performance.now() - started), reflowPages: measured.pages };
        void remember(c.spineIndex, offsetAt(target, measured.pages), chapterTitle, layout.current.chars);
        onlyIfResized = false;
      } while (reflowAgain.current);
    };
    reflowing.current = run().finally(() => { reflowing.current = null; });
    return reflowing.current;
  }

  // A setting changed: swap the frame's stylesheet in place; if line breaks change, reflow and keep the passage.
  useEffect(() => {
    const before = prefsRef.current;
    if (before === prefs) return;
    const frame = frameRef.current;
    const changesLayout = reflows(before, prefs);
    if (ready && frame && changesLayout) captureAnchor();
    prefsRef.current = prefs;
    if (!ready || !frame) return;
    if (changesLayout && selectionRef.current) closeSelection();
    applyPrefs(frame, prefs);
    if (changesLayout) void reflowKeepingPlace();
  }, [prefs, ready]);

  useEffect(() => {
    fetch("/api/health").then((response) => response.json()).then((body: { companion?: boolean }) => setAiReady(Boolean(body.companion))).catch(() => setAiReady(false));
    return () => flashTimers.current.forEach((timer) => window.clearTimeout(timer));
  }, []);

  useEffect(() => {
    let cancel = false;
    const started = performance.now();
    setReady(false);
    (async () => {
      const rows = await listHighlights(book.id).catch(() => [] as Highlight[]);
      if (cancel) return;
      highlightsRef.current = rows;
      setHighlights(rows);
      if (!article) {
        const bytes = await loadBytes(book.id, "book.epub");
        if (!bytes || cancel) {
          if (!bytes) setNotice("This book's file is missing from this device.");
          return;
        }
        await openBuffer(book.id, bytes);
        if (cancel) return;
      }
      const target = jump ? await getHighlight(jump).catch(() => undefined) : undefined;
      if (target && target.bookId === book.id) {
        await jumpTo(target, started);
        window.history.replaceState({}, "", `/read/${encodeURIComponent(book.id)}`);
        return;
      }
      // The position another device saved may have arrived since the library was read.
      const where = (await getBook(book.id).catch(() => undefined))?.locator ?? book.locator;
      const index = where?.spineIndex ?? spineIndex;
      await showChapter(index, where?.charOffset ?? 0, started);
    })().catch((error) => setNotice(error instanceof Error ? error.message : "The book could not be opened."));
    return () => { cancel = true; };
    // Open once per book. Chapter changes call showChapter directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (event.key === "ArrowRight" || event.key === "PageDown" || event.key === " ") {
        event.preventDefault();
        void turn(1);
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        void turn(-1);
      } else if (event.key === "Escape") {
        if (selectionRef.current) closeSelection();
        else onBack();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Place the popover next to the selection once its size is known.
  // Phones: below the selection (clear of iOS's handles; its edit menu sits above), above only when
  // there is no room below, and never over the reader bar. The side is fixed per selection so a
  // streaming answer grows in place (scrolling inside) instead of flipping or covering the text.
  const popSide = useRef<{ key: string; below: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!selection) {
      setPopPos(null);
      popSide.current = null;
      return;
    }
    const pop = popRef.current;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(narrow ? 380 : 360, vw - 24);
    const height = pop?.scrollHeight || 120;
    const centre = (selection.left + selection.right) / 2;
    const left = Math.round(Math.min(Math.max(12, centre - width / 2), vw - width - 12));
    const barBottom = Math.max(0, document.querySelector(".reader-bar")?.getBoundingClientRect().bottom ?? 0);
    const gapBelow = narrow || coarse ? 22 : 12;
    const gapAbove = 12;
    const roomBelow = vh - selection.bottom - gapBelow - 12;
    const roomAbove = selection.top - gapAbove - barBottom - 8;
    // An answer usually needs about 260px; chips alone about 110px.
    const want = Math.max(height, narrow ? 260 : 200);
    const key = `${selection.start}:${selection.end}`;
    let below: boolean;
    if (popSide.current?.key === key) below = popSide.current.below;
    else {
      below = narrow || coarse
        ? roomBelow >= Math.min(want, 200) || roomBelow >= roomAbove
        : !(roomAbove >= want) && (roomBelow >= Math.min(want, 160) || roomBelow > roomAbove);
      popSide.current = { key, below };
    }
    const room = Math.max(96, below ? roomBelow : roomAbove);
    const maxHeight = Math.round(Math.min(room, vh * 0.6, 460));
    const shown = Math.min(height, maxHeight);
    const top = below ? Math.round(selection.bottom + gapBelow) : Math.round(Math.max(barBottom + 8, selection.top - gapAbove - shown));
    setPopPos((prev) => (prev && prev.left === left && prev.top === top && prev.width === width && prev.below === below && prev.maxHeight === maxHeight ? prev : { left, top: Math.max(8, top), width, below, maxHeight }));
  }, [selection, ask, saved, narrow, coarse, popSize]);

  // Answers stream in and fonts settle: keep the popover clear of the selection as it grows.
  useEffect(() => {
    const pop = popRef.current;
    if (!pop || !selection) return;
    const observer = new ResizeObserver(() => setPopSize(pop.scrollHeight));
    for (const child of pop.children) observer.observe(child);
    observer.observe(pop);
    return () => observer.disconnect();
  }, [selection, ask?.origin, ask?.intent, Boolean(ask?.answer)]);

  // On selection, before any tap: open the server's connection to Gemini (nothing is sent to it)
  // and build the context window, so a tap only has to send.
  const selectionKey = selection ? `${spineIndex}:${selection.start}:${selection.end}` : "";
  useEffect(() => {
    if (!selectionKey) return;
    if (aiReady !== false && Date.now() - warmedAt.current > 25_000) {
      warmedAt.current = Date.now();
      void fetch("/api/warm", { method: "POST" }).catch(() => undefined);
    }
    const sel = selectionRef.current;
    if (sel) prepared.current = { key: selectionKey, context: buildContext(sel) };
    // A single word: load its dictionary page now so Meaning shows instantly.
    if (sel && chipsFor(sel.text).some((chip) => chip.id === "meaning")) void answerLocal("meaning", sel.text).catch(() => null);
  }, [selectionKey]);

  async function buildContext(sel: Selection | null): Promise<{ surroundingText: string; story: string }> {
    let surroundingText = "";
    try {
      const parts = await chapterParts(spineIndex);
      if (sel) surroundingText = contextWindow(parts.fullText, sel.start, sel.end);
      else {
        const length = parts.chunks.find((entry) => entry.textStart === chunk.current.textStart)?.textLength || 0;
        const at = chunk.current.textStart + Math.round((page / Math.max(1, pages)) * length);
        surroundingText = contextWindow(parts.fullText, at, at);
      }
    } catch { /* fall back to no window */ }
    const story = await storySoFar(book, spineIndex).catch(() => "");
    return { surroundingText, story };
  }

  // A highlight made (or deleted, or edited) on another device shows up here without reopening the book.
  useEffect(() => {
    if (!ready) return;
    const onSynced = async (event: Event) => {
      if (!(event as CustomEvent).detail?.highlights) return;
      const rows = await listHighlights(book.id).catch(() => null);
      if (!rows || JSON.stringify(rows) === JSON.stringify(highlightsRef.current)) return;
      highlightsRef.current = rows;
      setHighlights(rows);
      repaint(frameRef.current, spineIndex, rows);
      setLayoutVersion((value) => value + 1);
    };
    window.addEventListener("vellum:synced", onSynced);
    return () => window.removeEventListener("vellum:synced", onSynced);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, book.id, spineIndex]);

  // Handwritten notes are drawn back beside their passage on the page that shows it.
  useEffect(() => {
    if (!ready) return;
    const place = () => {
      const marks: InkMark[] = [];
      for (const item of highlightsRef.current) {
        if (!item.ink?.strokes.length || item.id === inkTarget?.id) continue;
        const anchor = anchorOf(item);
        if (anchor) marks.push({ id: item.id, left: anchor.left, top: anchor.top, ink: item.ink });
      }
      setInkMarks(marks);
    };
    const timer = window.setTimeout(place, 30);
    window.addEventListener("resize", place);
    return () => { window.clearTimeout(timer); window.removeEventListener("resize", place); };
  }, [ready, page, pages, spineIndex, highlights, inkTarget, layoutVersion]);

  // The seeded pen stroke (started on the page) continues in the session.
  useEffect(() => {
    const seed = inkTarget?.seed;
    if (seed) inkFeed.current?.begin(seed.x, seed.y, seed.pressure);
  }, [inkTarget]);

  async function chapterHtml(index: number): Promise<string> {
    const cached = cache.current.get(index);
    if (cached) return cached;
    const item = book.spine[index];
    if (!item) return "";
    if (article) {
      const bytes = await loadBytes(book.id, ARTICLE_FILE);
      const html = bytes ? sanitize(new TextDecoder().decode(bytes)) : "<p>This article is missing from this device.</p>";
      cache.current.set(index, html);
      return html;
    }
    const raw = await readText(book.id, item.href);
    const body = sanitize(extractBody(raw));
    const hrefs = assetHrefs(body);
    const map = new Map<string, string>();
    await Promise.all(hrefs.map(async (href) => {
      try {
        const bytes = await readBytes(book.id, resolveAsset(item.href, href));
        const blob = new Blob([bytes.slice().buffer]);
        map.set(href, URL.createObjectURL(blob));
      } catch { /* decorative assets can fail quietly */ }
    }));
    const html = rewriteHrefs(body, map);
    cache.current.set(index, html);
    if (!cache.current.has(index + 1) && book.spine[index + 1]) {
      readText(book.id, book.spine[index + 1].href).then((next) => {
        if (!cache.current.has(index + 1)) cache.current.set(index + 1, sanitize(extractBody(next)));
      }).catch(() => undefined);
    }
    return html;
  }

  /** The chapter split into the windows the reader lays out, with each window's place in the chapter's text. */
  async function chapterParts(index: number): Promise<Parts> {
    const hit = partsCache.current.get(index);
    if (hit) return hit;
    const html = await chapterHtml(index);
    let at = 0;
    const chunks = splitHtml(html).map((part) => {
      const text = textOfHtml(part.html);
      const entry = { html: part.html, textStart: at, textLength: text.length, text };
      at += text.length;
      return entry;
    });
    const parts = { chunks: chunks.map(({ html: h, textStart, textLength }) => ({ html: h, textStart, textLength })), fullText: chunks.map((entry) => entry.text).join("") };
    partsCache.current.set(index, parts);
    return parts;
  }

  /**
   * Show a chapter. `offset` is the saved plain-text locator; `textTarget` is a
   * position in the chapter's DOM text (used for Vault jumps and window turns).
   * Long chapters are laid out one window at a time.
   */
  async function showChapter(index: number, offset: number, started = performance.now(), prefs = settings, textTarget?: number, lastPage = false) {
    const frame = frameRef.current;
    if (!frame) return;
    if (selectionRef.current) closeSelection();
    const html = await chapterHtml(index);
    const parts = await chapterParts(index);
    const plain = chapterPlain(html);
    const fullLength = Math.max(1, parts.fullText.length);
    const pos = textTarget ?? Math.min(fullLength - 1, Math.max(0, (plain.length ? offset / plain.length : 0) * fullLength));
    const chunkIndex = Math.max(0, parts.chunks.findIndex((entry) => pos < entry.textStart + entry.textLength));
    const part = lastPage && textTarget === undefined ? parts.chunks[parts.chunks.length - 1] : parts.chunks[chunkIndex] || parts.chunks[0];
    const partIndex = parts.chunks.indexOf(part);
    chunk.current = { spineIndex: index, textStart: part.textStart, textLength: Math.max(1, part.textLength), index: partIndex, count: parts.chunks.length, fullLength, plainLength: Math.max(1, plain.length) };
    const title = book.spine[index]?.title || `Chapter ${index + 1}`;
    setChapterTitle(title);
    setSpineIndex(index);
    anchorRef.current = null;
    frame.srcdoc = readerDocument(part.html, prefsRef.current, !article, "en");
    setReady(false);
    await new Promise<void>((resolve) => {
      let tries = 0;
      frame.onload = () => {
        const place = () => {
          const measured = layoutFrame(frame);
          if (measured.column < 40 && tries++ < 40) {
            requestAnimationFrame(place);
            return;
          }
          layout.current = { column: measured.column, gap: measured.gap, chars: Math.max(1, plain.length) };
          const localPages = measured.pages;
          const within = (pos - part.textStart) / Math.max(1, part.textLength);
          const nextPage = lastPage
            ? localPages - 1
            : textTarget !== undefined && textTarget <= part.textStart
              ? 0
              : Math.min(localPages - 1, Math.max(0, Math.floor(within * localPages)));
          showPage(frame, nextPage, measured.column, measured.gap);
          setPages(localPages);
          setPage(nextPage);
          apply(frame, index);
          setReady(true);
          window.__vellumPerf = { ...(window.__vellumPerf || {}), openMs: Math.round(performance.now() - started) };
          void remember(index, offsetAt(nextPage, localPages), title, plain.length);
          resolve();
        };
        // Measure with the final fonts (a swap after measuring would shift every page).
        applyPrefs(frame, prefsRef.current);
        void fontsSettled(frame, prefsRef.current, 1500).then(place);
      };
    });
  }

  /** The saved plain-text locator for a page of the current window. */
  function offsetAt(target: number, total: number): number {
    const c = chunk.current;
    const textPos = c.textStart + (Math.max(0, target) / Math.max(1, total)) * c.textLength;
    return Math.min(c.plainLength, Math.round((textPos / c.fullLength) * c.plainLength));
  }

  function repaint(frame: HTMLIFrameElement | null, index: number, rows = highlightsRef.current) {
    const root = frame?.contentDocument?.getElementById("flow");
    if (!frame || !root) return;
    const base = chunk.current.textStart;
    const ranges = rows
      .filter((item) => item.spineIndex === index)
      .map((item) => rangeFromOffsets(root, item.start - base, item.end - base))
      .filter((range): range is Range => Boolean(range) && !range!.collapsed);
    paintHighlights(frame, ranges);
  }

  function apply(frame: HTMLIFrameElement, index: number) {
    const root = frame.contentDocument?.getElementById("flow");
    if (!root) return;
    repaint(frame, index);
    const doc = frame.contentDocument;
    if (!doc) return;
    let last = "";
    const report = () => {
      const sel = doc.getSelection();
      const text = sel?.toString().replace(/\s+/g, " ").trim() || "";
      if (!text || !sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      const box = frame.getBoundingClientRect();
      const viewWidth = doc.documentElement.clientWidth;
      // Only the line boxes on the visible page.
      const all = [...range.getClientRects()].filter((rect) => rect.width > 1 && rect.height > 0);
      const shown = all.filter((rect) => rect.left + rect.width / 2 >= 0 && rect.left + rect.width / 2 <= viewWidth);
      const rects = shown.length ? shown : all.length ? all : [range.getBoundingClientRect()];
      const local = offsetsOf(root, range);
      const base = chunk.current.textStart;
      const key = `${local.start}:${local.end}`;
      const next: Selection = {
        text,
        start: local.start + base,
        end: local.end + base,
        left: box.left + Math.max(0, Math.min(...rects.map((rect) => rect.left))),
        right: box.left + Math.min(viewWidth, Math.max(...rects.map((rect) => rect.right))),
        top: box.top + Math.min(...rects.map((rect) => rect.top)),
        bottom: box.top + Math.max(...rects.map((rect) => rect.bottom)),
      };
      if (key === last && selectionRef.current) {
        setSelection((prev) => (prev ? { ...prev, ...next } : next));
        return;
      }
      last = key;
      askToken.current++;
      setSelection(next);
      setAsk(null);
      setSaved(null);
      setNoteDraft("");
    };
    let timer = 0;
    doc.addEventListener("mouseup", () => window.setTimeout(report, 0));
    doc.addEventListener("touchend", () => window.setTimeout(report, 60));
    // iOS adjusts the selection with handles after touchend; follow it quietly.
    doc.addEventListener("selectionchange", () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (doc.getSelection()?.toString().trim()) report();
      }, 320);
    });
    // Taps and swipes are handled from touch pointers directly: a tap inside the frame does
    // not reliably produce a click on every WebKit, and swipes turn pages like a book app.
    let touchStart: { x: number; y: number; t: number; id: number } | null = null;
    let tapHandled = 0;
    doc.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "touch" && event.isPrimary) touchStart = { x: event.clientX, y: event.clientY, t: performance.now(), id: event.pointerId };
    });
    doc.addEventListener("pointerup", (event) => {
      const start = touchStart;
      touchStart = null;
      if (!start || event.pointerId !== start.id) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      const held = performance.now() - start.t;
      if (doc.getSelection()?.toString().trim()) return;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5 && held < 800) {
        tapHandled = performance.now();
        if (live.current.hasSelection()) live.current.closeSelection();
        void live.current.turn(dx < 0 ? 1 : -1);
        return;
      }
      if (Math.hypot(dx, dy) < 10 && held < 400) {
        tapHandled = performance.now();
        tapAt(event.clientX, event.clientY);
      }
    });
    doc.addEventListener("pointercancel", () => { touchStart = null; });
    const tapAt = (x: number, y: number) => {
      if (doc.getSelection()?.toString().trim()) return;
      if (live.current.hasSelection()) {
        last = "";
        live.current.closeSelection();
        return;
      }
      const hit = highlightAt(doc, root, x, y);
      if (hit) {
        live.current.openKept(hit.item, hit.rects);
        return;
      }
      const width = doc.documentElement.clientWidth;
      if (x < width * 0.28) void live.current.turn(-1);
      else if (x > width * 0.72) void live.current.turn(1);
    };
    doc.addEventListener("click", (event) => {
      if (performance.now() - tapHandled < 600) return;
      tapAt(event.clientX, event.clientY);
    });
    // Apple Pencil on or beside a kept passage starts a handwritten note there.
    // Fingers are untouched: they still select, tap and turn pages.
    let penId: number | null = null;
    doc.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "pen") return;
      const near = highlightNear(doc, root, event.clientX, event.clientY);
      if (!near) return;
      event.preventDefault();
      doc.getSelection()?.removeAllRanges();
      const box = frame.getBoundingClientRect();
      penId = event.pointerId;
      live.current.startInk(near.item, { left: box.left + near.rect.left, top: box.top + near.rect.top }, { x: box.left + event.clientX, y: box.top + event.clientY, pressure: event.pressure || 0.5, pointerId: event.pointerId });
    });
    doc.addEventListener("pointermove", (event) => {
      if (event.pointerId !== penId) return;
      event.preventDefault();
      const box = frame.getBoundingClientRect();
      inkFeed.current?.move(box.left + event.clientX, box.top + event.clientY, event.pressure || 0.5);
    });
    const penUp = (event: PointerEvent) => {
      if (event.pointerId !== penId) return;
      penId = null;
      inkFeed.current?.end();
    };
    doc.addEventListener("pointerup", penUp);
    doc.addEventListener("pointercancel", penUp);
  }

  /** The kept passage under a point (frame coordinates), with its rects on this page. */
  function highlightAt(doc: Document, root: HTMLElement, x: number, y: number): { item: Highlight; rects: DOMRect[] } | null {
    const base = chunk.current.textStart;
    for (const item of highlightsRef.current) {
      if (item.spineIndex !== spineIndexRef.current) continue;
      const range = rangeFromOffsets(root, item.start - base, item.end - base);
      if (!range) continue;
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 1);
      if (rects.some((rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) return { item, rects };
    }
    void doc;
    return null;
  }

  /** The kept passage nearest a pen point: on it, or within a line or so above/below, or in the margin beside it. */
  function highlightNear(doc: Document, root: HTMLElement, x: number, y: number): { item: Highlight; rect: DOMRect } | null {
    const base = chunk.current.textStart;
    const width = doc.documentElement.clientWidth;
    let best: { item: Highlight; rect: DOMRect; distance: number } | null = null;
    for (const item of highlightsRef.current) {
      if (item.spineIndex !== spineIndexRef.current) continue;
      const range = rangeFromOffsets(root, item.start - base, item.end - base);
      if (!range) continue;
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 1 && rect.left + rect.width / 2 >= 0 && rect.left + rect.width / 2 <= width);
      if (!rects.length) continue;
      const top = Math.min(...rects.map((rect) => rect.top));
      const bottom = Math.max(...rects.map((rect) => rect.bottom));
      const left = Math.min(...rects.map((rect) => rect.left));
      const right = Math.max(...rects.map((rect) => rect.right));
      const dy = y < top ? top - y : y > bottom ? y - bottom : 0;
      const dx = x < left ? left - x : x > right ? x - right : 0;
      if (dy > 56 || dx > 160) continue;
      const distance = dy * 2 + dx;
      if (!best || distance < best.distance) best = { item, rect: rects[0], distance };
    }
    return best ? { item: best.item, rect: best.rect } : null;
  }

  function openKept(item: Highlight, rects: DOMRect[]) {
    const frame = frameRef.current;
    if (!frame) return;
    const box = frame.getBoundingClientRect();
    askToken.current++;
    setAsk(null);
    setSaved(item);
    setNoteDraft(item.note || "");
    setSelection({
      text: item.text,
      start: item.start,
      end: item.end,
      left: box.left + Math.min(...rects.map((rect) => rect.left)),
      right: box.left + Math.max(...rects.map((rect) => rect.right)),
      top: box.top + Math.min(...rects.map((rect) => rect.top)),
      bottom: box.top + Math.max(...rects.map((rect) => rect.bottom)),
    });
  }

  function startInk(item: Highlight, anchor: { left: number; top: number }, seed?: InkTarget["seed"]) {
    askToken.current++;
    setSelection(null);
    setAsk((prev) => (prev?.origin === "chip" ? null : prev));
    setInkTarget({ id: item.id, anchor, seed });
  }

  /** Where the first line of a kept passage is on screen now, if it is on this page. */
  function anchorOf(item: Highlight): { left: number; top: number } | null {
    const frame = frameRef.current;
    const root = frame?.contentDocument?.getElementById("flow");
    if (!frame || !root || item.spineIndex !== spineIndexRef.current) return null;
    const base = chunk.current.textStart;
    const range = rangeFromOffsets(root, item.start - base, item.end - base);
    if (!range) return null;
    const width = frame.contentDocument!.documentElement.clientWidth;
    const rect = [...range.getClientRects()].find((r) => r.width > 1 && r.left + r.width / 2 >= 0 && r.left + r.width / 2 <= width);
    if (!rect) return null;
    const box = frame.getBoundingClientRect();
    return { left: box.left + rect.left, top: box.top + rect.top };
  }

  async function patchHighlight(id: string, patch: Partial<Highlight>) {
    const current = highlightsRef.current.find((item) => item.id === id);
    if (!current) return;
    const next = { ...current, ...patch, updatedAt: Date.now() };
    await putHighlight(next);
    const rows = highlightsRef.current.map((item) => (item.id === id ? next : item));
    highlightsRef.current = rows;
    setHighlights(rows);
    setSaved((prev) => (prev?.id === id ? next : prev));
  }

  async function finishInk(ink: Ink | null) {
    const target = inkTarget;
    setInkTarget(null);
    if (!target) return;
    await patchHighlight(target.id, { ink: ink || undefined });
    if (!ink || aiReady === false) return;
    setInkNotice("Reading your handwriting…");
    const started = performance.now();
    const result = await recognise(ink).catch(() => ({ text: "" } as { text: string; tokens?: number; totalMs?: number }));
    window.__vellumTokens = [...(window.__vellumTokens || []), { kind: "ocr", tokens: result.tokens || 0, totalMs: result.totalMs, uiTotalMs: Math.round(performance.now() - started) }];
    const now = highlightsRef.current.find((item) => item.id === target.id);
    // Only if the strokes are still the ones that were read.
    if (now?.ink && now.ink.strokes.join() === ink.strokes.join() && result.text) await patchHighlight(target.id, { ink: { ...now.ink, text: result.text } });
    setInkNotice(result.text ? `Handwriting: “${result.text}”` : "Handwriting kept (not transcribed).");
    window.setTimeout(() => setInkNotice(""), 3200);
  }

  function closeSelection() {
    askToken.current++;
    setSelection(null);
    setAsk((prev) => (prev?.origin === "chip" ? null : prev));
    setSaved(null);
    setNoteDraft("");
    frameRef.current?.contentDocument?.getSelection()?.removeAllRanges();
  }

  async function turn(delta: number) {
    const frame = frameRef.current;
    if (!frame || !ready) return;
    if (selectionRef.current) closeSelection();
    const started = performance.now();
    const next = page + delta;
    const parts = partsCache.current.get(spineIndex);
    if (next < 0 && parts && chunk.current.index > 0) {
      await showChapter(spineIndex, 0, started, settings, parts.chunks[chunk.current.index - 1].textStart, true);
      window.__vellumPerf = { ...(window.__vellumPerf || {}), turnMs: Math.round(performance.now() - started) };
      return;
    }
    if (next >= pages && parts && chunk.current.index < chunk.current.count - 1) {
      await showChapter(spineIndex, 0, started, settings, parts.chunks[chunk.current.index + 1].textStart);
      window.__vellumPerf = { ...(window.__vellumPerf || {}), turnMs: Math.round(performance.now() - started) };
      return;
    }
    if (next < 0) {
      if (spineIndex === 0) return;
      await showChapter(spineIndex - 1, Number.MAX_SAFE_INTEGER, started, settings, undefined, true);
      window.__vellumPerf = { ...(window.__vellumPerf || {}), turnMs: Math.round(performance.now() - started) };
      return;
    }
    if (next >= pages) {
      if (spineIndex >= book.spine.length - 1) return;
      await showChapter(spineIndex + 1, 0);
      window.__vellumPerf = { ...(window.__vellumPerf || {}), turnMs: Math.round(performance.now() - started) };
      return;
    }
    showPage(frame, next, layout.current.column, layout.current.gap);
    setPage(next);
    void remember(spineIndex, offsetAt(next, pages), chapterTitle, layout.current.chars);
    window.__vellumPerf = { ...(window.__vellumPerf || {}), turnMs: Math.round(performance.now() - started) };
  }

  async function remember(index: number, offset: number, title: string, chars: number) {
    const before = book.spine.slice(0, index).reduce((sum, item) => sum + item.chars, 0);
    const total = book.spine.reduce((sum, item) => sum + item.chars, 0) || 1;
    const progress = bookFraction(before, chars, offset, total);
    const next = { ...book, progress, locator: { spineIndex: index, charOffset: offset, chapterTitle: title } };
    onBook(next);
    await patchBook(book.id, { progress, locator: next.locator });
  }

  /** Open the chapter that holds a kept passage, turn to its page, and flash it. */
  async function jumpTo(item: Highlight, started = performance.now()) {
    const parts = await chapterParts(item.spineIndex);
    const found = locateQuote(parts.fullText, item) || { start: item.start, end: item.end };
    await showChapter(item.spineIndex, 0, started, settings, found.start);
    const frame = frameRef.current;
    const root = frame?.contentDocument?.getElementById("flow");
    if (!frame || !root) return;
    const base = chunk.current.textStart;
    const range = rangeFromOffsets(root, found.start - base, found.end - base);
    if (!range) return;
    const measured = layoutFrame(frame);
    layout.current = { ...layout.current, column: measured.column, gap: measured.gap };
    const target = pageOfRange(frame, range, measured.column, measured.gap, measured.pages);
    showPage(frame, target, measured.column, measured.gap);
    setPages(measured.pages);
    setPage(target);
    void remember(item.spineIndex, offsetAt(target, measured.pages), book.spine[item.spineIndex]?.title || "", layout.current.chars);
    flash(frame, range, item.id, target);
  }

  function flash(frame: HTMLIFrameElement, range: Range, id: string, target: number) {
    flashTimers.current.forEach((timer) => window.clearTimeout(timer));
    const rect = firstRect(range);
    const width = frame.contentDocument?.documentElement.clientWidth || frame.clientWidth;
    const middle = rect ? rect.left + rect.width / 2 : -1;
    window.__vellumFlash = { id, text: range.toString(), page: target, inView: middle >= 0 && middle <= width, at: Date.now() };
    setFlashId(id);
    const steps = [true, false, true, false, true];
    flashTimers.current = steps.map((on, i) => window.setTimeout(() => paintFlash(frame, on ? range : null), i * 320));
    flashTimers.current.push(window.setTimeout(() => {
      paintFlash(frame, null);
      setFlashId("");
    }, 2200));
  }

  async function answerLocal(kind: Intent, text: string): Promise<string | null> {
    const word = text.trim().replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
    if (kind === "synonyms") {
      const list = synonymsFor(word);
      return list.length ? list.join(", ") : null;
    }
    if (kind === "meaning") {
      const entry = await lookup(word);
      // The offline dictionary has one sense per word; the part of speech helps when it is not this one.
      return entry ? `${entry.p ? `${entry.p} · ` : ""}${entry.d}` : null;
    }
    return null;
  }

  async function runAsk(origin: Ask["origin"], kind: Intent, label: string, text: string, freeform?: string) {
    const token = ++askToken.current;
    const live = () => token === askToken.current;
    const tapped = performance.now();
    let visibleMs: number | undefined;
    let firstAiMs: number | undefined;
    setAsk({ origin, intent: kind, label, answer: "", streaming: true, error: "" });
    setNotice("");
    let dictionary: string | undefined;
    if (kind === "meaning" || kind === "synonyms") {
      const local = await answerLocal(kind, text);
      if (!live()) return;
      // Synonyms stay offline. Meaning shows the dictionary at once, then streams the nuance in this passage.
      if (local && (kind === "synonyms" || aiReady === false)) {
        setAsk({ origin, intent: kind, label, answer: local, streaming: false, error: "" });
        return;
      }
      if (local) {
        dictionary = local;
        visibleMs = Math.round(performance.now() - tapped);
        setAsk({ origin, intent: kind, label, answer: "", local, streaming: true, error: "" });
      }
    }
    if (aiReady === false) {
      setAsk({ origin, intent: kind, label, answer: "", streaming: false, error: "AI not configured." });
      return;
    }
    const sel = selectionRef.current;
    const key = sel ? `${spineIndex}:${sel.start}:${sel.end}` : "";
    const ready = origin === "chip" && sel && prepared.current?.key === key ? prepared.current.context : buildContext(origin === "chip" ? sel : null);
    const { surroundingText, story } = await ready;
    if (!live()) return;
    try {
      await streamAnswer({
        intent: kind,
        bookTitle: book.title,
        bookAuthor: book.author,
        chapterTitle,
        selectedText: text,
        surroundingText,
        storySoFar: story || undefined,
        question: freeform,
        bookId: book.id,
        contextMode: "window",
        dictionary,
      }, (delta) => {
        if (firstAiMs === undefined) firstAiMs = Math.round(performance.now() - tapped);
        if (visibleMs === undefined) visibleMs = firstAiMs;
        if (live()) setAsk((prev) => (prev ? { ...prev, answer: prev.answer + delta } : prev));
      }, (done) => {
        const tokens = done.inputTokens || done.estimatedTokens || 0;
        window.__vellumTokens = [...(window.__vellumTokens || []), {
          kind: `tap:${kind}`, tokens, outputTokens: done.outputTokens, thoughtTokens: done.thoughtTokens, firstTokenMs: done.firstTokenMs, totalMs: done.totalMs, cached: done.cached,
          model: done.model, uiVisibleMs: visibleMs, uiFirstAiMs: firstAiMs, uiTotalMs: Math.round(performance.now() - tapped),
        }];
      });
      if (live()) setAsk((prev) => (prev ? { ...prev, streaming: false } : prev));
    } catch (error) {
      const message = error instanceof Error ? error.message : "The companion could not answer.";
      // The dictionary line still stands if the nuance fails.
      if (live()) setAsk((prev) => (prev ? (prev.local ? { ...prev, streaming: false } : { ...prev, streaming: false, error: message }) : prev));
    }
    // Make the next tap richer without making this one wait.
    void backfillSummaries(book, spineIndex, async (index) => (await chapterParts(index)).fullText);
  }

  async function saveToVault() {
    const sel = selectionRef.current;
    if (!sel) return;
    const parts = await chapterParts(spineIndex).catch(() => null);
    const context = parts ? quoteContext(parts.fullText, sel.start, sel.end) : { prefix: "", suffix: "" };
    const keepAnswer = ask && ask.origin === "chip" && !ask.streaming && !ask.error && (ask.answer || ask.local) ? { intent: ask.intent, label: ask.label, text: answerText(ask) } : undefined;
    const highlight: Highlight = {
      id: crypto.randomUUID(),
      bookId: book.id,
      spineIndex,
      start: sel.start,
      end: sel.end,
      text: sel.text,
      chapterTitle,
      createdAt: Date.now(),
      href: book.spine[spineIndex]?.href,
      prefix: context.prefix,
      suffix: context.suffix,
      cfi: cfiFor(spineIndex, sel.start, sel.end),
      sourceTitle: book.title,
      sourceAuthor: book.author,
      sourceKind: article ? "article" : "book",
      url: book.url,
      answer: keepAnswer,
      thread: keepAnswer ? keptThread(ask!) : undefined,
      note: noteDraft.trim() || undefined,
    };
    await putHighlight(highlight);
    const next = [...highlightsRef.current, highlight];
    highlightsRef.current = next;
    setHighlights(next);
    setSaved(highlight);
    repaint(frameRef.current, spineIndex, next);
    // Keyboard first: the comment field takes focus (not on touch, where it would raise the keyboard uninvited).
    if (!coarse) window.setTimeout(() => commentRef.current?.focus(), 0);
  }

  async function runFollowUp(q: string) {
    const current = ask;
    if (!current || current.origin !== "chip" || !q.trim()) return;
    const token = askToken.current;
    const live = () => token === askToken.current;
    const history = [{ q: current.label, a: answerText(current) }, ...keptThread(current)].slice(-MAX_TURNS);
    setFollowDraft("");
    setAsk((prev) => (prev ? { ...prev, thread: [...(prev.thread || []), { q: q.trim(), a: "", streaming: true, error: "" }] } : prev));
    const update = (fn: (turn: Turn) => Turn) => setAsk((prev) => {
      if (!prev?.thread?.length) return prev;
      const thread = [...prev.thread];
      thread[thread.length - 1] = fn(thread[thread.length - 1]);
      return { ...prev, thread };
    });
    const sel = selectionRef.current;
    const key = sel ? `${spineIndex}:${sel.start}:${sel.end}` : "";
    const { surroundingText, story } = await (sel && prepared.current?.key === key ? prepared.current.context : buildContext(sel));
    const tapped = performance.now();
    let firstAiMs: number | undefined;
    try {
      await streamAnswer({
        intent: "followup",
        bookTitle: book.title,
        bookAuthor: book.author,
        chapterTitle,
        selectedText: current.local ? (sel?.text || "") : sel?.text || "",
        surroundingText,
        storySoFar: story || undefined,
        question: q.trim(),
        history,
        bookId: book.id,
        contextMode: "window",
      }, (delta) => {
        if (firstAiMs === undefined) firstAiMs = Math.round(performance.now() - tapped);
        if (live()) update((turn) => ({ ...turn, a: turn.a + delta }));
      }, (done) => {
        window.__vellumTokens = [...(window.__vellumTokens || []), {
          kind: "tap:followup", tokens: done.inputTokens || done.estimatedTokens || 0, outputTokens: done.outputTokens, thoughtTokens: done.thoughtTokens, firstTokenMs: done.firstTokenMs, totalMs: done.totalMs, model: done.model, uiFirstAiMs: firstAiMs, uiTotalMs: Math.round(performance.now() - tapped),
        }];
      });
      if (live()) update((turn) => ({ ...turn, streaming: false }));
    } catch (error) {
      const message = error instanceof Error ? error.message : "The companion could not answer.";
      if (live()) update((turn) => ({ ...turn, streaming: false, error: message }));
    }
  }

  // Whatever answer and follow-ups are showing travel with the kept passage.
  useEffect(() => {
    if (!saved || !ask || ask.origin !== "chip" || ask.streaming || ask.error) return;
    if (ask.thread?.some((turn) => turn.streaming)) return;
    const text = answerText(ask);
    if (!text) return;
    const thread = keptThread(ask);
    const same = saved.answer?.text === text && saved.answer.intent === ask.intent && JSON.stringify(saved.thread || []) === JSON.stringify(thread);
    if (!same) void updateSaved({ answer: { intent: ask.intent, label: ask.label, text }, thread: thread.length ? thread : undefined });
  }, [ask, saved]);

  async function updateSaved(patch: Partial<Highlight>) {
    if (!saved) return;
    const next = { ...saved, ...patch, updatedAt: Date.now() };
    await putHighlight(next);
    // The reader may have moved on to another selection while this was writing.
    setSaved((prev) => (prev?.id === next.id ? next : prev));
    const rows = highlightsRef.current.map((item) => (item.id === next.id ? next : item));
    highlightsRef.current = rows;
    setHighlights(rows);
  }

  const chips: Chip[] = selection ? chipsFor(selection.text) : [];
  const chipAsk = ask?.origin === "chip" ? ask : null;
  const panelAsk = ask?.origin === "panel" ? ask : null;
  const answerDone = chipAsk && !chipAsk.streaming && !chipAsk.error && (chipAsk.answer || chipAsk.local);

  const popover = selection && chips.length ? (
    <div
      ref={popRef}
      className={`pop${popPos?.below ? " below" : ""}${chipAsk ? " open" : ""}`}
      style={{ left: popPos?.left ?? -9999, top: popPos?.top ?? -9999, width: popPos?.width, maxHeight: popPos?.maxHeight }}
      data-testid="chips"
      role="dialog"
      aria-label="Ask about the selection"
      onMouseDown={(event) => { if (!/^(INPUT|TEXTAREA)$/.test((event.target as HTMLElement).tagName)) event.preventDefault(); }}
    >
      <div className="pop-chips">
        {chips.map((chip) => (
          <button key={chip.id} className={chipAsk?.intent === chip.id ? "chip on" : "chip"} onClick={() => void runAsk("chip", chip.id, chip.label, selection.text)}>{chip.label}</button>
        ))}
        {saved ? (
          <span className="chip save-chip done" data-testid="saved" role="status">Saved to Vault</span>
        ) : (
          <button className="chip save-chip" data-testid="save-vault" onClick={() => void saveToVault()}>Save to Vault</button>
        )}
      </div>
      {chipAsk ? (
        <div className="pop-answer" data-testid="inline-answer" aria-live="polite">
          {chipAsk.error ? <p className="pop-error" data-testid="answer">{chipAsk.error}</p> : (
            <>
              {chipAsk.local ? <p className="pop-dict" data-testid="dictionary">{chipAsk.local}</p> : null}
              {chipAsk.streaming && !chipAsk.answer ? (
                <p className="typing" data-testid="typing" aria-label="Reading the passage"><i /><i /><i /></p>
              ) : chipAsk.answer || !chipAsk.local ? (
                <Streamed testId="answer" className={chipAsk.local ? "pop-nuance" : undefined} text={chipAsk.answer} streaming={chipAsk.streaming} />
              ) : null}
            </>
          )}
          {(chipAsk.thread || []).map((turn, index) => (
            <div className="turn" key={index} data-testid="turn">
              <p className="turn-q">{turn.q}</p>
              {turn.error ? <p className="pop-error">{turn.error}</p> : turn.streaming && !turn.a ? (
                <p className="typing" aria-label="Thinking"><i /><i /><i /></p>
              ) : <Streamed testId="turn-answer" text={turn.a} streaming={turn.streaming} />}
            </div>
          ))}
          {answerDone && aiReady !== false && !chipAsk.thread?.some((turn) => turn.streaming) ? (
            <form className="follow" onSubmit={(event) => { event.preventDefault(); void runFollowUp(followDraft); }}>
              <input
                data-testid="follow-up"
                value={followDraft}
                enterKeyHint="send"
                placeholder={chipAsk.thread?.length ? "Ask another…" : "Ask a follow-up… e.g. simpler?"}
                aria-label="Ask a follow-up"
                onChange={(event) => setFollowDraft(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setFollowDraft(""); (event.target as HTMLInputElement).blur(); } }}
              />
              {followDraft.trim() ? <button type="submit" className="pop-link">Ask</button> : null}
            </form>
          ) : null}
        </div>
      ) : null}
      {saved ? (
        <div className="pop-kept">
          <textarea
            ref={commentRef}
            className="pop-comment"
            data-testid="comment"
            rows={1}
            value={noteDraft}
            placeholder={saved.note ? "Comment" : "Add your comment (optional) — #tags work"}
            aria-label="Comment"
            enterKeyHint="done"
            onChange={(event) => { setNoteDraft(event.target.value); event.target.style.height = "auto"; event.target.style.height = `${Math.min(120, event.target.scrollHeight)}px`; }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void updateSaved({ note: noteDraft.trim() || undefined });
                event.currentTarget.blur();
              }
            }}
            onBlur={() => { if (noteDraft.trim() !== (saved.note || "")) void updateSaved({ note: noteDraft.trim() || undefined }); }}
          />
          <div className="pop-foot">
            {saved.ink ? <span className="pop-saved" data-testid="has-ink">Handwritten{saved.ink.text ? `: ${saved.ink.text}` : ""}</span> : null}
            <button className="pop-link" data-testid="handwrite" onClick={() => { const anchor = anchorOf(saved); if (anchor) startInk(saved, anchor); }}>{saved.ink ? "Edit handwriting" : "Handwrite"}</button>
            {onVault ? <button className="pop-link" onClick={onVault}>Open Vault</button> : null}
          </div>
        </div>
      ) : null}
    </div>
  ) : null;

  const companion = (
    <>
      <div className="kicker">Companion</div>
      <h2>{book.title}</h2>
      <p className="where">{book.author} · {chapterTitle}</p>
      <div className="answer" data-testid="panel-answer">{panelAsk?.error || (panelAsk?.answer ? plainAnswer(panelAsk.answer) : "") || (aiReady === false ? "AI not configured." : "Ask anything about this page.")}{panelAsk?.streaming ? <span className="caret" /> : null}</div>
      {notice ? <p className="note">{notice}</p> : null}
      <form className="composer" onSubmit={(event) => { event.preventDefault(); if (!question.trim()) return; void runAsk("panel", "freeform", "Question", selection?.text || "", question); setQuestion(""); }}>
        <textarea value={question} placeholder="Ask about this page" aria-label="Ask about this page" onChange={(event) => setQuestion(event.target.value)} />
        <button type="submit">Send</button>
      </form>
    </>
  );

  live.current = { turn, closeSelection, openKept, startInk, hasSelection: () => !!selectionRef.current };

  return (
    <div className="reader" data-theme={prefs.theme} data-layout={layoutVersion} data-testid="reader" data-flash={flashId || undefined} data-kind={article ? "article" : "book"}>
      <header className="reader-bar">
        <button onClick={onBack}>‹ Library</button>
        <div className="chapter">{chapterTitle}</div>
        <div className="reader-actions">
          <SyncStatus dotOnly />
          {!article ? <button onClick={() => { closeSelection(); setTocOpen((value) => !value); setSettingsOpen(false); }}>Contents</button> : null}
          <button className={settingsOpen ? "on" : ""} onClick={() => { closeSelection(); setSettingsOpen((value) => !value); setTocOpen(false); }}>Aa</button>
          <button className={panel ? "on" : ""} onClick={() => setPanel((value) => !value)}>Companion</button>
          <button onClick={() => setHighlightsOpen(true)}>Highlights</button>
        </div>
      </header>
      <div className={`reader-body${panel ? " with-panel" : ""}`}>
        <div className="frame-wrap">
          <iframe ref={frameRef} title={book.title} data-testid="page" />
        </div>
        {panel && !narrow ? <aside className="panel" data-testid="companion">{companion}</aside> : null}
      </div>
      <footer className="reader-foot">
        <div className="meter" data-testid="progress"><i style={{ width: `${Math.max(2, Math.round(((page + 1) / pages) * 100))}%` }} /></div>
        <div className="page-label" data-testid="page-label">{ready ? `Page ${page + 1}` : "Opening"}</div>
      </footer>
      {popover}
      <div className="ink-layer" aria-hidden="true">
        {inkMarks.map((mark) => (
          <div key={mark.id} className="ink-mark" data-testid="ink-mark" style={{ left: mark.left, top: mark.top }}><InkSvg ink={mark.ink} /></div>
        ))}
      </div>
      {inkTarget ? (
        <InkSession
          ref={inkFeed}
          anchor={inkTarget.anchor}
          existing={highlights.find((item) => item.id === inkTarget.id)?.ink}
          onDone={(ink) => void finishInk(ink)}
          onCancel={() => setInkTarget(null)}
        />
      ) : null}
      {inkNotice ? <div className="ink-notice" role="status" data-testid="ink-notice">{inkNotice}</div> : null}
      {tocOpen ? (
        <nav className="drawer" data-testid="toc">
          <div className="kicker">Contents</div>
          {(book.toc.length ? book.toc : book.spine.map((item, index) => ({ title: item.title, href: item.href, spineIndex: index }))).map((item) => (
            <button key={`${item.spineIndex}-${item.title}`} className={item.spineIndex === spineIndex ? "on" : ""} onClick={() => { setTocOpen(false); void showChapter(item.spineIndex, 0); }}>{item.title}</button>
          ))}
        </nav>
      ) : null}
      {settingsOpen ? <SettingsPanel settings={settings} prefs={prefs} onChange={onSettings} onClose={() => setSettingsOpen(false)} /> : null}
      {highlightsOpen ? (
        <div className="app" data-testid="highlights" style={{ position: "absolute", inset: 0, zIndex: 20 }}>
          <header className="bar">
            <button onClick={() => setHighlightsOpen(false)}>‹ {book.title}</button>
            {onVault ? <button onClick={onVault}>Vault</button> : null}
          </header>
          <main className="empty" style={{ width: "min(680px, 100%)", margin: "0 auto" }}>
            <div className="kicker">This {article ? "article" : "book"}</div>
            <h1>Highlights</h1>
            <p className="lede">{highlights.length ? `${highlights.length} passages kept from the pages.` : "Nothing kept yet. Select a line in the text."}</p>
            <div className="hl-list">
              {highlights.map((item) => (
                <button key={item.id} onClick={() => { setHighlightsOpen(false); void jumpTo(item); }}>
                  <b>{item.text}</b>
                  <span className="note">{item.chapterTitle}</span>
                </button>
              ))}
            </div>
          </main>
        </div>
      ) : null}
      {panel && narrow ? <div className="sheet" data-testid="sheet">{companion}</div> : null}
    </div>
  );
}

/** Finished follow-ups, as kept in the Vault. */
function keptThread(ask: Ask): { q: string; a: string }[] {
  return (ask.thread || []).filter((turn) => !turn.streaming && !turn.error && turn.a.trim()).map((turn) => ({ q: turn.q, a: plainAnswer(turn.a).trim() }));
}

/** An answer revealed word by word as it streams. */
function Streamed({ text, streaming, className, testId }: { text: string; streaming: boolean; className?: string; testId?: string }) {
  const { shown, revealing } = useReveal(text, streaming);
  return <p data-testid={testId} className={className}>{labelled(plainAnswer(shown))}{revealing ? <span className="caret" /> : null}</p>;
}

/** What gets saved: the dictionary line, then the model's nuance. */
function answerText(ask: Ask): string {
  return [ask.local, plainAnswer(ask.answer)].filter((part) => part?.trim()).join(" ");
}

/** "Background:" and "In the text:" read as quiet labels, so outside knowledge is never mistaken for the book. */
function labelled(text: string) {
  const parts = text.split(/(Background:|In the text:)/);
  if (parts.length === 1) return text;
  return parts.map((part, index) => (part === "Background:" || part === "In the text:"
    ? <span key={index} className="pop-label">{index > 1 ? <br /> : null}{part.slice(0, -1)}</span>
    : <span key={index}>{part}</span>));
}

async function streamAnswer(body: unknown, onDelta: (delta: string) => void, onDone?: (data: { inputTokens?: number; estimatedTokens?: number; outputTokens?: number; thoughtTokens?: number; firstTokenMs?: number; totalMs?: number; cached?: boolean; model?: string }) => void) {
  const response = await fetch("/api/companion", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok || !response.body) {
    const payload = await response.json().catch(() => ({})) as { message?: string };
    throw new Error(payload.message || "The companion could not answer.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop() || "";
    for (const part of parts) {
      const line = part.split("\n").find((item) => item.startsWith("data:"));
      if (!line) continue;
      const data = JSON.parse(line.slice(5).trim()) as { delta?: string; error?: string; done?: boolean; inputTokens?: number; estimatedTokens?: number; outputTokens?: number; thoughtTokens?: number; firstTokenMs?: number; totalMs?: number; cached?: boolean; model?: string };
      if (data.error) throw new Error(data.error);
      if (data.delta) {
        // Arrival times of streamed chunks (last 200), for the streaming checks.
        const trace = (window.__vellumDeltas ||= []);
        trace.push(Math.round(performance.now()));
        if (trace.length > 200) trace.shift();
        onDelta(data.delta);
      }
      if (data.done) onDone?.(data);
    }
  }
}
