import { DEMO } from "../demo/demo";
import { buildDemoInk, DEMO_INK_NOTE, DEMO_INK_OCR } from "../demo/marginInk";
import { SyncStatus } from "../sync/SyncStatus";
import { saveQuestionToVault } from "../questions/queue";
import { putQuestion } from "../storage/db";
import { QuestionCards, QuestionsSheet, useQuestions } from "../questions/QuestionsSheet";
import { Sheet, SheetHeader, closeIcon } from "../shell/sheet";
import { BackChevronIcon, EllipsisCircleIcon, EmptyBookIcon, PencilIcon, SpeechBubbleIcon } from "../shell/icons";
import type { AiQuestion, QuestionAction } from "../../shared/questions";
import { dragToDismiss, isScrollLocked, useScrollLock } from "../shell/sheet";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { chipsFor, type Chip, type Intent } from "../../shared/chips";
import { bookFraction } from "../../shared/pages";
import { offerResume, percentLabel } from "../../shared/resume";
import { jumpMaySave, type JumpEvent } from "../../shared/jump";
import { deviceId, deviceName } from "../sync/device";
import { linkWorldChanged, useLinkSuggest } from "../vault/LinkSuggest";
import { swallowGhostClick } from "../ghostClick";
import { contextWindow, LATER_AFTER, LATER_BEFORE, plainAnswer } from "../../shared/prompts";
import { appendAiClip, cfiFor, formatClipTime, locateQuote, quoteContext, type AiClip } from "../../shared/vault";
import { passageText } from "../../shared/passageText";
import { PassageText } from "../vault/PassageText";
import { lookup, synonymsFor, warmDictionary } from "../dict/lookup";
import { assetHrefs, chapterPlain, extractBody, mimeOf, normalizeMarkup, resolveAsset, rewriteHrefs, sanitize, splitHtml } from "../formats/epub/html";
import { tidyDocument } from "./tidy";
import { pageAtReadingText, textOffsetOfElement } from "./position";
import { displayTitle, findPattern } from "../formats/epub/toc";
import { EDGE_HOLD_MS, focusEdge, pageForX, pointerEdge } from "../../shared/crossPage";
import { ARTICLE_FILE, ensureBookBytes } from "../library/importArticle";
import { openBuffer, readBytes, readText } from "../session";
import { deleteHighlight, getBook, getHighlight, getHighlightRaw, restoreHighlight, listFigureInk, listHighlights, listMarginInk, mutateHighlight, patchBook, putFigureInk, putHighlight, type BookRecord, type Highlight, type Locator, type Settings } from "../storage/db";
import { FigureViewer, type FigureTarget } from "../figures/FigureViewer";
import { inkedUrl, MIN_FIGURE } from "../figures/compose";
import { figureId, type FigureInk } from "../../shared/figures";
import { loadBytes } from "../storage/files";
import { backfillSummaries, storySoFar } from "./context";
import { useReveal } from "./reveal";
import { InkSvg, notePen, penSeen, type InkFeed } from "../ink/Ink";
import { Boundary } from "../Boundary";
import { attachPalmGuard, onPalmCancel, palmSuppressed } from "../ink/palm";
import type { Ink } from "../../shared/ink";
import { MAX_TURNS } from "../../shared/prompts";
import { THEMES, marginPrefs, reflows, type ReadingPrefs } from "./prefs";
import { SettingsPanel } from "./SettingsPanel";
import { MarginInkController, type MarginTools } from "../margins/controller";
import { convertMarginInkToVault, repairMarginUnderlineRanges } from "../margins/convert";
import { hasUnderlineCrossingColumn } from "../../shared/marginConvert";
import { MarginToolbar } from "../margins/MarginToolbar";
import { MarginSetup } from "../margins/MarginSetup";
import { MARGIN_TEXT, lockedMarginText, marginLayoutId, marginMarkup, type MarginInk, type MarginText } from "../../shared/margins";
import { decodeStroke } from "../../shared/ink";
import { isIPad, isIPhone } from "../device";
import { ipadPopupPanel } from "./popupPanel";
import { startCurl, type Curl } from "./curl";
import { turnStyle } from "./turnStyle";
import { RecordingBar, micIcon } from "../voice/Voice";
import { combineComment } from "../notes/comments";
import { integrateComment, voiceInComment } from "../../shared/commentIntegration";
import { keepRecording, transcribe } from "../voice/notes";
import { useRecorder, type Recording } from "../voice/useRecorder";
import { isDesktopNote, useNoteCard } from "../notes/NoteCard";
import { FLUSH_NOTE_INK, NoteComposer, type NoteInkFlush } from "../notes/NoteComposer";
import { hasPendingDictation } from "../notes/Dictation";
import { closeNoteInk, hasPendingNoteInk } from "../notes/comments";
import { useCommentEditor } from "../notes/useCommentEditor";
import { saveComment } from "../notes/comments";
import { appendNoteText } from "../../shared/noteInk";
import { Dimmer, setDisplay, useDisplay } from "../display";
import { ReadingTime, type ReadingPlace } from "./ReadingTime";
import { wordsOf } from "../../shared/readingTime";
import {
  layoutFrame, marginFlowScale, notifyMarginPage,
  marginLayout,
  offsetsOf,
  pageOfRange,
  paintFlash,
  paintHighlights,
  paintQuestions,
  paintSelection,
  rangeFromOffsets,
  readerDocument,
  applyPrefs,
  fontsSettled,
  loadFrameDocument,
  firstOffsetOnPage,
  showPage,
  isScrolling,
  textOfHtml,
  firstRect,
  COLUMN_GAP,
} from "./engine";

type SelRect = { top: number; bottom: number; left: number; right: number };
function rememberSelRect(rect: SelRect | null) {
  (window as Window & { __vellumSelRect?: SelRect }).__vellumSelRect = rect || undefined;
}

/** A live selection. start/end are offsets in the whole chapter's text. */
type Selection = { text: string; start: number; end: number; left: number; right: number; top: number; bottom: number };
type Turn = { q: string; a: string; streaming: boolean; error: string; needsLater?: boolean; later?: boolean };
type Ask = { origin: "chip" | "panel"; intent: Intent; label: string; answer: string; streaming: boolean; error: string; local?: string; offline?: boolean; thread?: Turn[];
  /** The earlier text could not answer: waiting for the reader's "Show anyway" (spoiler warning). */
  needsLater?: boolean;
  /** Answered with text after the reader's position, because they chose Show anyway. */
  later?: boolean;
  /** What was asked, so Show anyway can ask it again. */
  text?: string;
  freeform?: string;
};
type InkTarget = { id: string; anchor: { left: number; top: number }; seed?: { x: number; y: number; pressure: number; pointerId: number }; mode?: "page" | "pad" };
type Toast = { id: number; text: string; undo?: () => void };
type InkMark = { id: string; left: number; top: number; ink: Ink };
type Prepared = { key: string; context: Promise<{ surroundingText: string; story: string }> };
/** The link under an event target or point, if any: its raw href and its visible words. */
function linkOf(target: EventTarget | Element | null): { href: string; label: string } | null {
  const el = (target as Element | null)?.closest?.("a,area") || null;
  if (!el) return null;
  const href = el.getAttribute("href") ?? el.getAttribute("xlink:href");
  if (href === null) return null;
  return { href, label: (el.textContent || "").replace(/\s+/g, " ").trim() };
}

/** Whether two contents lists say the same thing, whatever order their fields came back in. */
const tocKey = (items: BookRecord["toc"] | undefined) => (items || []).map((item) => [item.title, item.spineIndex, item.anchor || "", item.find || "", item.nth || 0].join("\u0001")).join("\u0002");
const sameToc = (a: BookRecord["toc"] | undefined, b: BookRecord["toc"] | undefined) => tocKey(a) === tocKey(b);

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Older saved positions only have the plain-text offset; newer ones also keep the exact chapter text offset. */
function exactLocatorText(locator: Locator): number | undefined {
  return typeof locator.textOffset === "number" && Number.isFinite(locator.textOffset) && locator.textOffset >= 0
    ? Math.floor(locator.textOffset)
    : undefined;
}

type Parts = { chunks: { html: string; textStart: number; textLength: number }[]; fullText: string };

/** Touch screens (iPad, phones): iOS draws its edit menu above a selection, so prefer below. */
function useCoarse() {
  const [coarse] = useState(() => window.matchMedia("(pointer: coarse)").matches);
  return coarse;
}

/** A phone: small enough that writing happens on a card. */
function usePhone() {
  const query = "(max-width: 600px), (max-height: 500px)";
  const [phone, setPhone] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const apply = () => setPhone(media.matches);
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);
  return phone;
}

/** Height of the on-screen keyboard (iOS keeps fixed elements behind it otherwise). */
function useKeyboardInset() {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const apply = () => setInset(Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop)));
    view.addEventListener("resize", apply);
    view.addEventListener("scroll", apply);
    return () => { view.removeEventListener("resize", apply); view.removeEventListener("scroll", apply); };
  }, []);
  return inset;
}

/** How long the reading chrome stays up after the last touch. */
export const CHROME_HIDE_MS = 3000;
/**
 * Devices with the slide paging (the page follows the finger, chapters slide in ready-made, nothing pans vertically).
 * Shipped one device at a time: iPad first (v39), then phones and other touch screens (v40), then laptops (v41:
 * a two-finger trackpad swipe moves the page; keys and clicks still turn at once).
 */
const touchScreen = () => typeof window !== "undefined" && Boolean(window.matchMedia?.("(pointer: coarse)").matches);
/** A touch-first screen: taps slide the page, and the page keeps its own compositor layer. */
const touchFirst = () => isIPad() || touchScreen();
const slidePaging = () => true;
/** Touch screens where only a swipe turns (a tap shows the bar): iPad (v42), then phones and other touch screens (v43). */
const swipeOnly = () => touchFirst();
/** Touch screens turn with a paper curl when that is the chosen style (and motion is welcome). */
const curlOn = () => touchFirst() && turnStyle() === "curl" && !reducedMotion();
/** How long a curl waits for its pages to be laid out before the swipe slides instead (a safety only). */
const CURL_WAIT_MS = 900;
/** A finger down this long before it moves is a long-press (text selection), not a swipe. */
const HOLD_MS = 450;
const WHO_QUESTION = "Who is this? Say who this person or character is in this book, using the passage and the story so far, or in real life if it is a real person.";
const reducedMotion = () => typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
function chromeHold(): boolean {
  try { return localStorage.getItem("vellum:chrome-hold") === "1"; } catch { return false; }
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
  prefs: basePrefs,
  onSettings,
  onBack,
  onBook,
  onVault,
  jump,
  demoAction,
  demoToken,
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
  demoAction?: "margin" | "ask";
  demoToken?: string;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  // Margin mode (this device only): wide writable margins and one fixed layout, so handwriting stays put.
  const article = book.kind === "article";
  // Only on an iPad, and only in books: phones and laptops never widen the margins or lock the text size,
  // even if margin mode was stored on here (the stored value is simply ignored; notes stay in the data).
  // The demo lets visitors try Margin Mode on desktop and in the guide article, but never on iPhone.
  const marginAllowed = !isIPhone() && (DEMO || (!article && isIPad()));
  const [marginOn, setMarginOn] = useState(() => marginAllowed && (readMarginMode() || (DEMO && demoAction === "margin")));
  // Margin mode's text for this book: locked to its notes' layout once it has any; until then the size and spacing
  // chosen for it here (or the original layout), with a choice being tried shown live.
  const [marginLock, setMarginLock] = useState<MarginText | null>(null);
  const [marginChosen, setMarginChosen] = useState(() => readMarginText(book.id));
  const [marginPreview, setMarginPreview] = useState<MarginText | null>(null);
  const [marginSetupOpen, setMarginSetupOpen] = useState(false);
  const marginLockedRef = useRef(false);
  const marginText: MarginText = marginLock || marginPreview || marginChosen?.text || MARGIN_TEXT;
  const marginTextKey = `${marginText.size}/${marginText.spacing}`;
  const marginTextRef = useRef(marginText);
  marginTextRef.current = marginText;
  const prefs = useMemo(() => (marginOn && marginAllowed ? marginPrefs(basePrefs, marginTextRef.current) : basePrefs),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [marginOn, marginAllowed, basePrefs, marginTextKey]);
  const popRef = useRef<HTMLDivElement>(null);
  const [spineIndex, setSpineIndex] = useState(() => {
    if (book.locator?.spineIndex) return book.locator.spineIndex;
    if (DEMO && demoAction === "margin" && !article && book.spine.length > 1) {
      const ch1 = book.toc.find((t) => /chapter\s+(1|i)\b/i.test(t.title));
      return ch1 ? ch1.spineIndex : 1;
    }
    return 0;
  });
  const [page, setPage] = useState(0);
  const [pages, setPages] = useState(1);
  const [chapterTitle, setChapterTitle] = useState(book.locator?.chapterTitle || book.spine[0]?.title || "");
  const [ready, setReady] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  /** A selection is being made or extended: the action box stays hidden until it settles. */
  const [selHeld, setSelHeld] = useState(false);
  const [popAskDraft, setPopAskDraft] = useState("");
  // A new selection starts with an empty question box.
  const popAskKey = selection?.text;
  useEffect(() => { warmDictionary(); }, []);
  useEffect(() => { setPopAskDraft(""); }, [popAskKey]);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [saved, setSaved] = useState<Highlight | null>(null);
  const [askSel, setAskSel] = useState<{ origin: "chip" | "panel"; text: string; left: number; top: number; below: boolean } | null>(null);
  const [aiSaveSheet, setAiSaveSheet] = useState<{ origin: "chip" | "panel"; text: string; note: string; quote?: string; highlightId?: string; selection?: Selection; selectionNote?: string } | null>(null);
  const aiSaveTextRef = useRef<HTMLTextAreaElement>(null);
  // Voice notes on a kept passage. The bar floats over the reader, so the recording survives the pop closing;
  // it is attached to the passage it was started on.
  const recTarget = useRef<string>("");
  const savedRef = useRef<Highlight | null>(null);
  savedRef.current = saved;
  const rec = useRecorder((recording) => void attachVoice(recording));
  async function attachVoice(recording: Recording) {
    const id = recTarget.current;
    if (!id) return;
    const voice = await keepRecording(id, recording.blob, recording.ms);
    const latest = await getHighlight(id);
    if (!latest) return;
    const next = { ...latest, voice, updatedAt: Date.now() };
    await putHighlight(next);
    setSaved((prev) => (prev?.id === id ? next : prev));
    void transcribe(id);
  }
  const recState = useRef(rec.state);
  recState.current = rec.state;
  const undoingSave = useRef(new Set<string>());
  useEffect(() => {
    const onVoice = (event: Event) => {
      const id = (event as CustomEvent).detail?.id;
      if (!id || savedRef.current?.id !== id) return;
      void getHighlight(id).then((row) => { if (row) { setSaved((prev) => (prev?.id === id ? row : prev)); linkWorldChanged(); } });
    };
    window.addEventListener("vellum:voice", onVoice);
    return () => window.removeEventListener("vellum:voice", onVoice);
  }, []);
  const [noteDraft, setNoteDraft] = useState("");
  const [popPos, setPopPos] = useState<{ left: number; top: number; width: number; below: boolean; maxHeight: number; sheet?: boolean } | null>(null);
  // Writing a comment: the box grows (a bottom sheet on touch screens, a bigger floating box on a laptop), and the
  // page slides up when the passage would sit behind it.
  const [noteOpen, setNoteOpen] = useState(false);
  const [shift, setShift] = useState(0);
  const shiftRef = useRef(0);
  const noteTimer = useRef(0);
  const noteCardRequested = useRef<string>("");
  const noteLive = useRef<{ saved: Highlight | null; draft: string }>({ saved: null, draft: "" });
  const commentEditor = useCommentEditor(saved?.id, (change, added) => {
    const item = change.item;
    const add = (draft: string) => added.reduce((text, words) => appendNoteText(text, words), draft);
    if (noteLive.current.saved?.id === item.id) {
      noteLive.current = { saved: item, draft: add(noteLive.current.draft) };
      if (added.length) setNoteDraft(noteLive.current.draft);
    }
    setSaved((prev) => (prev?.id === item.id ? item : prev));
    const rows = highlightsRef.current.map((row) => (row.id === item.id ? item : row));
    highlightsRef.current = rows;
    setHighlights(rows);
  }, (transform, change) => {
    const item = change.item;
    if (noteLive.current.saved?.id === item.id) {
      const draft = transform(noteLive.current.draft);
      noteLive.current = { saved: item, draft };
      setNoteDraft(draft);
    }
    setSaved((prev) => (prev?.id === item.id ? item : prev));
    const rows = highlightsRef.current.map((row) => (row.id === item.id ? item : row));
    highlightsRef.current = rows;
    setHighlights(rows);
  });
  // Older recordings and page handwriting kept their text separately. Combine them once, before editing.
  useEffect(() => {
    if (!saved) return;
    const id = saved.id;
    let alive = true;
    const combine = () => {
      void combineComment(id).then(async () => {
        if (!alive) return;
        const row = await getHighlight(id);
        if (!alive || !row) return;
        // Another device may already have combined this note.
        const liveNote = noteLive.current;
        if (liveNote.saved?.id === id && !liveNote.saved.commentIntegration && row.commentIntegration) {
          const projected = integrateComment({ ...liveNote.saved, note: liveNote.draft, commentTimeline: undefined });
          const draft = liveNote.draft === (liveNote.saved.note || "") ? row.note || "" : projected?.note ?? liveNote.draft;
          noteLive.current = { saved: row, draft };
          setNoteDraft(draft);
          setSaved((prev) => prev?.id === id ? row : prev);
        }
      }).catch(() => undefined);
    };
    if (integrateComment(saved) || saved.voice) combine();
    const voice = (event: Event) => { if ((event as CustomEvent).detail?.id === id) combine(); };
    window.addEventListener("vellum:voice", voice);
    window.addEventListener("vellum:synced", combine);
    return () => {
      alive = false;
      window.removeEventListener("vellum:voice", voice);
      window.removeEventListener("vellum:synced", combine);
    };
  }, [saved?.id, saved?.voice?.audio, saved?.voice?.transcript, saved?.voice?.state, saved?.ink?.text]);

  function saveReaderComment(id: string, value: string) {
    return saveComment(commentEditor.current, id, value, false, true).then((row) => {
      if (!row) return;
      linkWorldChanged();
      setSaved((prev) => (prev?.id === id ? row : prev));
      const rows = highlightsRef.current.map((item) => (item.id === id ? row : item));
      highlightsRef.current = rows;
      setHighlights(rows);
    });
  }
  const [panel, setPanel] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  /** The Contents entry the reader is in (index into the list shown); null while unknown. */
  const [tocNow, setTocNow] = useState<number | null>(null);
  const tocRef = useRef<HTMLElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [brightOpen, setBrightOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const display = useDisplay();
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const [questionsOpen, setQuestionsOpen] = useState(false);
  const questions = useQuestions(book.id);
  const questionsRef = useRef<AiQuestion[]>([]);
  questionsRef.current = questions;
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
  // Reading chrome (top bar and progress): up on open, away after a few seconds, back on a centre tap.
  const [chromeState, setChrome] = useState(true);
  const [held] = useState(chromeHold);
  const chrome = chromeState || held;
  const chromeTimer = useRef(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef(0);
  // Tapping a kept passage first offers a small menu; "open" shows the comment and chips.
  const [keptMode, setKeptMode] = useState<"menu" | "open" | "ask">("open");
  // Articles scroll: how far down (0..1), for the progress line.
  const [scrolled, setScrolled] = useState(0);
  // The synced place: what the library shows, the same number on every device.
  const [percent, setPercent] = useState(book.progress || 0);
  // Positions are written only after a real move, so merely opening a book never overwrites a newer place
  // saved on another device. Automatic placements (opening, reflow, programmatic scroll) do not count.
  const placeRef = useRef<{ locator?: Locator; progress: number }>({ locator: book.locator, progress: book.progress || 0 });
  const moved = useRef(false);
    // Visiting a highlight: the place saved before the jump, kept until the reader reads on to it, goes back, or picks Continue here.
  const visit = useRef<{ locator?: Locator; progress: number } | null>(null);
  const placingJump = useRef(false);
  const [visitBack, setVisitBack] = useState<number | null>(null);
  const opening = useRef(true);
  const showSeq = useRef(0);
  const placedAt = useRef(0);
  const userScrolled = useRef(false);
  const [elsewhere, setElsewhere] = useState<{ locator: Locator; progress: number } | null>(null);
  const dismissedAt = useRef(0);
  // The frame's listeners are attached once per chapter load; they call through this ref so
  // they always reach the current render's handlers (a stale \`turn\` saw ready=false: taps did not turn pages).
  const live = useRef<{ holdSelectionMenu: (on: boolean) => void; turn: (delta: number) => Promise<void>; crossTo: (delta: number) => Promise<void>; touched: () => void; readyPeek: (dir: number) => HTMLIFrameElement | null; warmPeeks: () => Promise<void>; closeToc: () => boolean; showPeek: (el: HTMLIFrameElement | null) => void; closeSelection: () => void; openKept: (item: Highlight, rects: DOMRect[]) => void; hasSelection: () => boolean; startInk: (item: Highlight, anchor: { left: number; top: number }, seed?: InkTarget["seed"]) => void; toggleChrome: () => void; setChrome: (on: boolean) => void; scrolled: (top: number, delta: number) => void; overPop: (x: number, y: number) => boolean; follow: (href: string, label: string) => void; openFigure: (img: HTMLImageElement) => void }>(null!);
  // The appearance the frame shows now, and the passage to keep on screen across reflows.
  const prefsRef = useRef(prefs);
  const anchorRef = useRef<{ spine: number; chunk: number; offset: number; page: number } | null>(null);
  const reflowing = useRef<Promise<void> | null>(null);
  const reflowAgain = useRef(false);
  const inkFeed = useRef<InkFeed>(null);
  const narrow = useNarrow();
  const coarse = useCoarse();
  const phone = usePhone();
  // Touch devices: the first page of the next window and the last page of the previous one are laid out ahead in two
  // hidden frames ("peeks"), so a swipe across a chapter boundary slides the real next page in: no blank frame, no jump.
  const slideMode = slidePaging() && !article;
  const usePeeks = slideMode;
  const peekNextRef = useRef<HTMLIFrameElement>(null);
  const peekPrevRef = useRef<HTMLIFrameElement>(null);
  /** A copy of the window on screen, for the page curl: the page under (or over) the turning one is a real page. */
  const peekTwinRef = useRef<HTMLIFrameElement>(null);
  const curlFxRef = useRef<HTMLDivElement>(null);
  /** Inside the peek box: the window the curl moves (its edge is the fold). Still, and unclipped, otherwise. */
  const peekWinRef = useRef<HTMLDivElement>(null);
  const peekClipRef = useRef<HTMLDivElement>(null);
  const peeks = useRef<Record<number, { key: string; ready: boolean; done?: Promise<void> } | undefined>>({});
  const peekTimer = useRef(0);
  const touchedAt = useRef(-1e9); // last touch on the page (peeks wait for the reader to be still)
  // A turn across a window boundary is loading the next window out of sight (the peek, if any, stands in for it).
  const crossingRef = useRef(false);
  const [crossing, setCrossing] = useState(false);
  // The book has been shown once: later chapter loads never bring the reading chrome back by themselves.
  const openedOnce = useRef(false);
  const keyboard = useKeyboardInset();
  const layout = useRef({ column: 1, gap: COLUMN_GAP, chars: 1 });
  const cache = useRef(new Map<number, string>());
  // Ink on figures: the book's inked figures, the picture paths behind this session's blob URLs, and the one being drawn on.
  const figuresRef = useRef(new Map<string, FigureInk>());
  const assetOf = useRef(new Map<string, string>());
  const [figure, setFigure] = useState<(FigureTarget & { spineIndex: number; asset: string; n: number }) | null>(null);
  const partsCache = useRef(new Map<number, Parts>());
  const chunk = useRef({ spineIndex: 0, textStart: 0, textLength: 1, index: 0, count: 1, fullLength: 1, plainLength: 1 });
  const highlightsRef = useRef<Highlight[]>([]);
  const selectionRef = useRef<Selection | null>(null);
  const prepared = useRef<Prepared | null>(null);
  const warmedAt = useRef(0);
  const askToken = useRef(0);
  const flashTimers = useRef<number[]>([]);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  // #tags and [[links]] typed in a comment offer what the Vault already has.
  const suggestNote = useLinkSuggest({ value: noteDraft, setValue: (next) => { setNoteDraft(next); const node = commentRef.current; if (node) requestAnimationFrame(() => { node.style.height = "auto"; node.style.height = `${Math.min(160, node.scrollHeight)}px`; }); }, field: commentRef, excludeId: saved?.id, bind: activate });
  const pageRef = useRef(page);
  pageRef.current = page;
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const spineIndexRef = useRef(spineIndex);
  spineIndexRef.current = spineIndex;
  highlightsRef.current = highlights;
  selectionRef.current = selection;
  // Ink written in margin mode: kept per book, drawn into the page, synced as margin-ink records.
  const marginOnRef = useRef(marginOn);
  marginOnRef.current = marginOn;
  const [marginTools, setMarginTools] = useState<MarginTools>({ tool: "pen", colour: "ink", draw: false });
  const [marginTick, setMarginTick] = useState(0);
  // Demo Mode: the pre-drawn demo ink is on the page and waiting to be saved to the Vault.
  const [demoInkReady, setDemoInkReady] = useState(false);
  const [demoSaving, setDemoSaving] = useState(false);
  const demoSeededFor = useRef<string | null>(null);
  const [pencilUsed, setPencilUsed] = useState(penSeen);
  const marginInk = useRef<MarginInkController>(null!);
  if (!marginInk.current) {
    marginInk.current = new MarginInkController({
      bookId: book.id,
      frame: () => frameRef.current,
      chunk: () => chunk.current,
      page: () => pageRef.current,
      on: () => marginOnRef.current,
      readColour: (): string | undefined => THEMES[(prefsRef.current as ReadingPrefs).theme]?.read,
      night: (): boolean => Boolean(THEMES[(prefsRef.current as ReadingPrefs).theme]?.night),
      layout: () => marginLayoutId(marginTextRef.current),
      relaid: (frame) => {
        if (frame !== frameRef.current) return;
        const geo = marginLayout(frame);
        if (geo) layout.current = { ...layout.current, column: geo.column, gap: geo.step - geo.column };
      },
      changed: () => {
        setMarginTick((value) => value + 1);
        // The first note locks the book's margin text; erasing every note frees it again.
        const lock = lockedMarginText(marginInk.current.notes.values());
        setMarginLock((prev) => (prev?.size === lock?.size && prev?.spacing === lock?.spacing ? prev : lock));
        // Writing the first note while the setup sheet is up settles it: the sheet steps aside (what is on the
        // page, a preview included, is what the note was written beside and is now kept).
        if (lock && !marginLockedRef.current) { setMarginSetupOpen(false); setMarginPreview(null); }
        marginLockedRef.current = Boolean(lock);
        setPencilUsed(penSeen());
        // The copy of this window used by the page curl gets the new ink too (off the pen's path).
        window.setTimeout(() => {
          const twin = peekTwinRef.current;
          if (marginOnRef.current && twin && peeks.current[0]?.ready) marginInk.current.renderInto(twin, chunk.current);
        }, 0);
      },
    });
  }
  marginInk.current.tools = marginTools;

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

  /** A page turn starts a new reading passage; the beginning of a window may start with a picture. */
  function startTurnAnchor(target: number) {
    const frame = frameRef.current;
    const root = frame?.contentDocument?.getElementById("flow");
    if (!frame || !root) return null;
    const c = chunk.current;
    const offset = target === 0 ? 0 : firstOffsetOnPage(frame, root, target, layout.current.column, layout.current.gap);
    return offset === null ? null : { spine: c.spineIndex, chunk: c.index, offset, page: target };
  }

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
        const marginChanged = root.dataset.margin === "1" && (measured.column !== layout.current.column || measured.gap !== layout.current.gap);
        if (!marginChanged && onlyIfResized && !reflowAgain.current && Math.abs(measured.column - layout.current.column) < 2 && measured.pages === pagesRef.current) return;
        layout.current = { ...layout.current, column: measured.column, gap: measured.gap };
        const anchor = anchorRef.current;
        const c = chunk.current;
        let target = Math.min(pageRef.current, measured.pages - 1);
        if (anchor && anchor.spine === c.spineIndex && anchor.chunk === c.index) {
          const range = rangeFromOffsets(root, anchor.offset, anchor.offset + 1);
          const found = !article && anchor.offset > 0 ? pageAtReadingText(frame, root, anchor.offset, measured.column, measured.gap, measured.pages) : null;
          if (!article && anchor.offset === 0) target = 0;
          else if (found) target = found.page;
          else if (range) target = pageOfRange(frame, range, measured.column, measured.gap, measured.pages);
        }
        showPage(frame, target, measured.column, measured.gap);
        pageRef.current = target;
        pagesRef.current = measured.pages;
        if (anchor) anchorRef.current = { ...anchor, page: target };
        setPages(measured.pages);
        setPage(target);
        setLayoutVersion((value) => value + 1);
        window.__vellumPerf = { ...(window.__vellumPerf || {}), reflowMs: Math.round(performance.now() - started), reflowPages: measured.pages };
        placedAt.current = performance.now();
        userScrolled.current = false;
        const saved = readingPosition(target, measured.pages);
        void remember(c.spineIndex, saved.offset, chapterTitle, layout.current.chars, { auto: true, textOffset: saved.textOffset });
        onlyIfResized = false;
      } while (reflowAgain.current);
      schedulePeeks(200);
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
    else refreshPeeks(before);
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
      const bytes = await ensureBookBytes(book);
      if (cancel) return;
      if (!bytes) {
        setNotice(article && book.url
          ? "This article could not be loaded from your cloud or its original link."
          : article
            ? "This article is not on this device or in your cloud."
            : "This book's file is not on this device or in your cloud.");
        return;
      }
      if (!article) {
        const opened = await openBuffer(book.id, bytes);
        if (cancel) return;
        // Contents read from the file today beat what was stored when an older version imported it (a one-line contents, a dropped nested chapter).
        if (opened && !book.noFile && !sameToc(opened.toc, book.toc)) {
          const fresh = await getBook(book.id).catch(() => undefined);
          const was = fresh ?? book;
          const titles = new Map<number, string>();
          for (const item of opened.toc) if (!titles.has(item.spineIndex)) titles.set(item.spineIndex, item.title);
          const spine = was.spine.map((item, index) => ({ ...item, title: titles.get(index) || `Chapter ${index + 1}` }));
          const next = await patchBook(book.id, { toc: opened.toc, spine }).catch(() => undefined);
          if (next && !cancel) onBook(next);
        }
      }
      const target = jump ? await getHighlight(jump).catch(() => undefined) : undefined;
      if (target && target.bookId === book.id) {
        opening.current = false;
        await jumpTo(target, started);
        window.history.replaceState({}, "", `/read/${encodeURIComponent(book.id)}`);
        return;
      }
      // The position another device saved may have arrived since the library was read.
      const fresh = await getBook(book.id).catch(() => undefined);
      const where = fresh?.locator ?? book.locator;
      placeRef.current = { locator: where, progress: fresh?.progress ?? book.progress ?? 0 };
      setPercent(placeRef.current.progress);
      const index = where?.spineIndex ?? spineIndex;
      await showChapter(index, where?.charOffset ?? 0, started, settings, where ? exactLocatorText(where) : undefined);
      opening.current = false;
    })().catch((error) => setNotice(error instanceof Error ? error.message : "The book could not be opened."));
    return () => { cancel = true; };
    // Open once per book. Chapter changes call showChapter directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  // A book never moves up or down on a touch screen: outside the page (its margins, the bars) no drag may scroll or
  // rubber-band the app, and the window is pinned at the top. Lists, sheets and fields that really scroll still do.
  useEffect(() => {
    if (article) return;
    const root = document.documentElement;
    root.classList.add("reading-book");
    const canScroll = (start: EventTarget | null) => {
      for (let el = start instanceof Element ? start : null; el && el !== document.body; el = el.parentElement) {
        if (el.matches("input, textarea, select, [contenteditable=true]")) return true;
        const style = getComputedStyle(el);
        if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1) return true;
        if (/(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1) return true;
      }
      return false;
    };
    const onMove = (event: TouchEvent) => { if (event.cancelable && !canScroll(event.target)) event.preventDefault(); };
    const pin = () => { if (window.scrollY || window.scrollX) window.scrollTo(0, 0); };
    document.addEventListener("touchmove", onMove, { passive: false, capture: true });
    window.addEventListener("scroll", pin, { passive: true });
    return () => {
      root.classList.remove("reading-book");
      document.removeEventListener("touchmove", onMove, { capture: true } as EventListenerOptions);
      window.removeEventListener("scroll", pin);
    };
  }, [article]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      // The figure viewer has the keyboard (Escape, undo) while it is open.
      if (document.querySelector(".figview")) return;
      if (event.key === "Escape" && brightOpen) {
        event.preventDefault();
        setBrightOpen(false);
        return;
      }
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (marginOnRef.current && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) marginInk.current.redo();
        else marginInk.current.undo();
        return;
      }
      if (event.key === "ArrowRight" || event.key === "PageDown" || event.key === " ") {
        event.preventDefault();
        void turn(1);
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        void turn(-1);
      } else if (event.key === "Escape") {
        if (settingsOpen) setSettingsOpen(false);
        else if (panel) closePanel();
        else if (selectionRef.current) closeSelection();
        else onBack();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Place the action box next to the highlight (above or below), clamped to the
  // viewport and scaled to the screen. Never docked to an edge. After a touch
  // selection settles, the native range is cleared (see report()) so iOS's edit
  // menu is gone and a modest gap is enough. The side is fixed per selection so
  // a streaming answer grows in place instead of flipping over the text.
  const popSide = useRef<{ key: string; below: boolean } | null>(null);
  // The popover glides between places only after its first placement has been painted (it never slides in from off-screen).
  const [popSettled, setPopSettled] = useState(false);
  useEffect(() => {
    if (!popPos) { setPopSettled(false); return; }
    if (popSettled) return;
    const id = requestAnimationFrame(() => requestAnimationFrame(() => setPopSettled(true)));
    return () => cancelAnimationFrame(id);
  }, [Boolean(popPos)]);
  useLayoutEffect(() => {
    if (!selection) {
      if (shiftRef.current) { shiftRef.current = 0; setShift(0); }
      setPopPos(null);
      setPopSize(0); // a stale size equal to the next one would never re-place the popover
      popSide.current = null;
      return;
    }
    const pop = popRef.current;
    const vw = window.innerWidth;
    const vh = window.innerHeight - keyboard;
    const height = pop?.scrollHeight || 120;
    const pad = Math.max(8, Math.round(vw * 0.03));
    const menuBox = Boolean(saved && keptMode === "menu");
    const width = menuBox
      ? Math.min(280, vw - pad * 2)
      : Math.min(vw - pad * 2, ask?.origin === "chip" ? (phone ? 400 : 460) : (phone ? Math.min(340, vw - pad * 2) : (saved ? Math.min(vw - pad * 2, coarse ? 460 : 540) : (narrow ? 380 : 360))));
    // Re-measure the highlight from its offsets so wrapped lines are included
    // (the first report can miss a second line box on a tablet spread).
    let selTop = selection.top, selBottom = selection.bottom, selLeft = selection.left, selRight = selection.right;
    const frame = frameRef.current;
    const root = frame?.contentDocument?.getElementById("flow");
    if (frame && root) {
      const range = rangeFromOffsets(root, selection.start - chunk.current.textStart, selection.end - chunk.current.textStart);
      const doc = frame.contentDocument;
      if (range && !range.collapsed && doc) {
        const box = frame.getBoundingClientRect();
        const viewWidth = doc.documentElement.clientWidth;
        const rects = [...range.getClientRects()].filter((rect) => rect.width > 1 && rect.height > 0 && rect.left < viewWidth && rect.right > 0);
        if (rects.length) {
          selLeft = box.left + Math.min(...rects.map((rect) => rect.left));
          selRight = box.left + Math.max(...rects.map((rect) => rect.right));
          selTop = box.top + Math.min(...rects.map((rect) => rect.top));
          selBottom = box.top + Math.max(...rects.map((rect) => rect.bottom));
          rememberSelRect({ top: selTop, bottom: selBottom, left: selLeft, right: selRight });
        }
      }
    }
    // Measured with the page slid up; work in the page's own place.
    selTop += shiftRef.current;
    selBottom += shiftRef.current;
    const centre = (selLeft + selRight) / 2;
    const barBottom = Math.max(0, document.querySelector(".reader-bar.shown")?.getBoundingClientRect().bottom
      ?? document.querySelector(".safe-top")?.getBoundingClientRect().bottom
      ?? 0);
    // Writing a comment on a touch screen: a bottom sheet (about 70% of the screen on a phone, 60% on a tablet), the
    // passage kept in view above it.
    if (noteOpen && saved && !menuBox) {
      const sheetHeight = Math.round(window.innerHeight / 2);
      const sheetWidth = phone ? vw : Math.min(vw, 680);
      const sheetTop = vh - sheetHeight;
      // The passage is quoted at the top of the sheet, so the page never slides (nothing jumps when the keyboard opens).
      if (shiftRef.current) { shiftRef.current = 0; setShift(0); }
      setPopPos((prev) => (prev && prev.sheet && prev.left === Math.round((vw - sheetWidth) / 2) && prev.top === sheetTop && prev.width === sheetWidth && prev.maxHeight === sheetHeight ? prev : { left: Math.round((vw - sheetWidth) / 2), top: sheetTop, width: sheetWidth, below: true, maxHeight: sheetHeight, sheet: true }));
      return;
    }
    if (shiftRef.current) { shiftRef.current = 0; setShift(0); }
    const left = Math.round(Math.min(Math.max(pad, centre - width / 2), vw - width - pad));
    const gap = Math.max(10, Math.min(16, Math.round(vw * 0.022)));
    const roomBelow = vh - selBottom - gap - 12;
    const roomAbove = selTop - gap - barBottom - 8;
    const want = Math.max(height, ask?.origin === "chip" ? 200 : 96);
    const key = `${selection.start}:${selection.end}:${menuBox ? "menu" : "chips"}`;
    let below: boolean;
    if (popSide.current?.key === key) below = popSide.current.below;
    else {
      // Prefer above the selection's first line; below its last line only when there is no room above.
      below = roomAbove < Math.min(want, height) && roomBelow > roomAbove;
      popSide.current = { key, below };
    }
    const room = Math.max(96, below ? roomBelow : roomAbove);
    const maxHeight = Math.round(Math.min(room, vh * 0.62, 480));
    const shown = Math.min(height, maxHeight);
    const unclamped = below ? Math.round(selBottom + gap) : Math.round(selTop - gap - shown);
    let top = Math.min(vh - 8 - shown, Math.max(barBottom + 8, unclamped));
    // Never cover the highlight itself, even if clamping would push the box over it.
    if (top < selBottom && top + shown > selTop) {
      if (selBottom + gap + shown <= vh - 8) top = Math.round(selBottom + gap);
      else top = Math.round(Math.max(barBottom + 8, selTop - gap - shown));
    }
    setPopPos((prev) => (prev && prev.left === left && prev.top === top && prev.width === width && prev.below === below && prev.maxHeight === maxHeight ? prev : { left, top, width, below, maxHeight }));
  }, [selection, ask, saved, narrow, coarse, popSize, phone, keyboard, keptMode, noteOpen]);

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

  /**
   * The text an AI answer may use: everything up to the end of the selection (or, with no selection, up to the end of the
   * page being read), plus the summaries of earlier chapters. Text after that is only added for "Show anyway".
   */
  async function buildContext(sel: Selection | null, allowLater = false): Promise<{ surroundingText: string; story: string }> {
    let surroundingText = "";
    const before = allowLater ? LATER_BEFORE : undefined;
    const after = allowLater ? LATER_AFTER : 0;
    try {
      const parts = await chapterParts(spineIndex);
      if (sel) surroundingText = contextWindow(parts.fullText, sel.start, sel.end, before, after);
      else {
        const length = parts.chunks.find((entry) => entry.textStart === chunk.current.textStart)?.textLength || 0;
        const at = Math.min(parts.fullText.length, chunk.current.textStart + Math.round(((page + 1) / Math.max(1, pages)) * length));
        surroundingText = contextWindow(parts.fullText, at, at, before, after);
      }
    } catch { /* fall back to no window */ }
    const story = await storySoFar(book, spineIndex).catch(() => "");
    return { surroundingText, story };
  }

  // Another device moved on in this book while it is open here: offer (never force) to continue from there.
  useEffect(() => {
    if (!ready) return;
    const onSynced = async (event: Event) => {
      if (!(event as CustomEvent).detail?.books) return;
      const fresh = await getBook(book.id).catch(() => undefined);
      if (!fresh?.locator) return;
      const here = placeRef.current;
      if (!offerResume({ place: here.locator, progress: here.progress }, { place: fresh.locator, progress: fresh.progress }, deviceId(), dismissedAt.current)) return;
      setElsewhere({ locator: fresh.locator, progress: fresh.progress });
    };
    window.addEventListener("vellum:synced", onSynced);
    return () => window.removeEventListener("vellum:synced", onSynced);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, book.id]);

  // Margin notes: loaded once per book, refreshed when another device writes.
  useEffect(() => {
    let gone = false;
    const load = async () => {
      const rows = await listMarginInk(book.id).catch(() => null);
      if (!gone && rows) marginInk.current.load(rows);
    };
    void load();
    window.addEventListener("vellum:margins", load);
    return () => { gone = true; window.removeEventListener("vellum:margins", load); };
  }, [book.id]);

  // Draw them again whenever the page layout, the chapter, the theme or margin mode changes.
  useEffect(() => {
    if (!ready) return;
    marginInk.current.render();
    setMarginTick((value) => value + 1);
    // Entering/leaving Margin Mode changes which highlights show their yellow fill.
    repaint(frameRef.current, spineIndexRef.current);
  }, [ready, layoutVersion, marginOn, prefs.theme, spineIndex]);

  /** Convert Margin Mode ink in this chapter into real Vault highlights before leaving Margin Mode. */
  async function convertCurrentMarginInk() {
    const c = marginInk.current.context();
    const placed = marginInk.current.placedNotes();
    if (!c || !placed.length) return { created: 0, updated: 0, queuedOcr: 0 };
    const idx = spineIndexRef.current;
    const parts = await chapterParts(idx).catch(() => null);
    const res = await convertMarginInkToVault({
      book,
      spineIndex: idx,
      chapterTitle,
      chunkTextStart: chunk.current.textStart,
      fullText: parts?.fullText || c.root.textContent || "",
      doc: c.doc,
      root: c.root,
      scroller: c.scroller,
      geo: c.geo,
      box: c.box,
      placed,
    }).catch(() => ({ created: 0, updated: 0, queuedOcr: 0 }));
    const rows = await listHighlights(book.id).catch(() => null);
    if (rows) {
      highlightsRef.current = rows;
      setHighlights(rows);
      repaint(frameRef.current, spineIndexRef.current, rows);
    }
    return res;
  }

  // Correct previously saved underline ranges as soon as the chapter opens, in either reading mode.
  const repairInput = useRef<() => Promise<void>>(async () => {});
  const repairRunning = useRef(false);
  repairInput.current = async () => {
    if (repairRunning.current) return;
    const frame = frameRef.current;
    const source = frame?.contentDocument;
    const root = source?.getElementById("flow");
    if (!frame || !source || !root || !ready) return;
    const controller = marginInk.current;
    const current = { ...chunk.current };
    if (current.spineIndex !== spineIndexRef.current) return;
    const notes = [...controller.notes.values()].filter((n) => !n.deleted && n.spineIndex === current.spineIndex);
    // Also run for saved underlines that may continue onto the next page, or sit low under the last line.
    if (!notes.length) return;
    repairRunning.current = true;
    let hidden: HTMLIFrameElement | null = null;
    try {
      const parts = await chapterParts(current.spineIndex).catch(() => null);
      if (frameRef.current !== frame || frame.contentDocument !== source || chunk.current.spineIndex !== current.spineIndex ||
          chunk.current.textStart !== current.textStart) return;
      let context = controller.context();
      let placed = controller.placedNotes();
      if (!context) {
        const width = frame.clientWidth, height = frame.clientHeight;
        if (width < 40 || height < 40) return;
        hidden = document.createElement("iframe");
        hidden.setAttribute("aria-hidden", "true");
        hidden.tabIndex = -1;
        hidden.setAttribute("sandbox", "allow-same-origin");
        hidden.dataset.repairFrame = "";
        hidden.style.cssText = "position:fixed;left:" + (-width - 100) + "px;top:0;width:" + width + "px;height:" + height + "px;border:0;pointer-events:none;opacity:0;";
        (frame.closest(".reader") || document.body).appendChild(hidden);
        const doc = hidden.contentDocument;
        if (!doc) return;
        const locked = lockedMarginText(notes) || marginTextRef.current;
        const mp = marginPrefs(basePrefs, locked);
        doc.open();
        doc.write("<!doctype html><html><head></head><body><div id=\"scroller\"></div></body></html>");
        doc.close();
        for (const attr of Array.from(source.documentElement.attributes)) doc.documentElement.setAttribute(attr.name, attr.value);
        for (const attr of Array.from(source.body.attributes)) doc.body.setAttribute(attr.name, attr.value);
        for (const child of Array.from(source.head.childNodes)) {
          if (child.nodeName === "SCRIPT") continue;
          doc.head.appendChild(doc.importNode(child, true));
        }
        const scroller = doc.getElementById("scroller")!;
        for (const child of Array.from(source.getElementById("scroller")?.childNodes || [])) {
          scroller.appendChild(doc.importNode(child, true));
        }
        applyPrefs(hidden, mp);
        layoutFrame(hidden);
        await fontsSettled(hidden, mp, 1500);
        layoutFrame(hidden);
        const result = controller.placementIn(hidden);
        if (!result) return;
        context = result.context;
        placed = result.placed;
      }
      if (frameRef.current !== frame || frame.contentDocument !== source || !placed.length) return;
      const count = await repairMarginUnderlineRanges({
        book,
        spineIndex: current.spineIndex,
        chapterTitle,
        chunkTextStart: current.textStart,
        fullText: parts?.fullText || context.root.textContent || "",
        doc: context.doc,
        root: context.root,
        scroller: context.scroller,
        geo: context.geo,
        box: context.scroller.getBoundingClientRect(),
        placed,
      });
      if (!count) return;
      const rows = await listHighlights(book.id);
      highlightsRef.current = rows;
      setHighlights(rows);
      repaint(frameRef.current, spineIndexRef.current, rows);
      setSaved((prev) => (prev ? rows.find((row) => row.id === prev.id) || prev : prev));
    } finally {
      hidden?.remove();
      repairRunning.current = false;
    }
  };
  useEffect(() => {
    if (!ready || article) return;
    let timer = 0;
    const schedule = (event?: Event) => {
      const detail = (event as CustomEvent | undefined)?.detail;
      if (detail?.repair) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (repairRunning.current) { schedule(); return; }
        void repairInput.current().catch(() => undefined);
      }, 180);
    };
    schedule();
    window.addEventListener("vellum:margins", schedule);
    window.addEventListener("vellum:synced", schedule);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("vellum:margins", schedule);
      window.removeEventListener("vellum:synced", schedule);
    };
  }, [ready, article, layoutVersion, marginOn, book.id, spineIndex]);

  async function toggleMargin() {
    if (!marginAllowed) return;
    const next = !marginOn;
    let converted = { created: 0, updated: 0, queuedOcr: 0 };
    if (!next) converted = await convertCurrentMarginInk();
    writeMarginMode(next);
    closeSelection();
    setSettingsOpen(false);
    setBrightOpen(false);
    setPencilUsed(penSeen());
    setMarginOn(next);
    if (!next) {
      marginOnRef.current = false;
      marginInk.current.stripAll([peekPrevRef.current, peekNextRef.current, peekTwinRef.current]);
      setMarginTools((value) => ({ ...value, draw: false }));
    }
    // First time in margin mode for a book with no notes: choose its text (size and spacing) for the narrow column.
    if (next && !marginLock && !marginChosen?.confirmed) setMarginSetupOpen(true);
    if (!next) { setMarginSetupOpen(false); setMarginPreview(null); }
    const notes = marginInk.current.countIn(spineIndexRef.current);
    const savedCount = converted.created + converted.updated;
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    showToast(next
      ? (penSeen() ? "Margin mode: write anywhere with the Pencil" : coarse ? "Margin mode: write with the Pencil, or tap the hand to use a finger" : "Margin mode: click Draw to write with the mouse")
      : savedCount
        ? (offline && converted.queuedOcr ? "Margin mode off · saved to Vault (handwriting queued)" : "Margin mode off · saved to Vault")
        : notes ? "Margin mode off. Your notes come back when you turn it on" : "Margin mode off");
  }

  // Keep DemoBar hidden whenever Margin Mode's bottom toolbar is active so they never overlap.
  useEffect(() => {
    if (!DEMO) return;
    if (marginOn && marginAllowed) document.documentElement.dataset.marginBar = "1";
    else delete document.documentElement.dataset.marginBar;
    return () => { delete document.documentElement.dataset.marginBar; };
  }, [marginOn, marginAllowed]);

  // Respond to one-tap Demo bar actions (?demo=margin / ?demo=ask).
  useEffect(() => {
    if (!DEMO || !demoAction) return;
    if (demoAction === "margin" && marginAllowed) {
      writeMarginMode(true);
      setMarginSetupOpen(false);
      setMarginOn(true);
      setMarginTools((v) => ({ ...v, draw: true }));
    } else if (demoAction === "ask") {
      setBrightOpen(false);
      closeSelection();
      if (narrow) { setPanel(false); setQuestionsOpen(true); }
      else { setQuestionsOpen(false); setPanel(true); }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demoAction, demoToken]);

  // Demo Mode, tap 1: once Margin Mode is on and Chapter I is laid out, draw the pre-inked underline + "#ideas".
  useEffect(() => {
    if (!DEMO || demoAction !== "margin" || article || !ready || !marginOn || !marginAllowed) return;
    const key = `${book.id}:${demoToken || ""}:${spineIndex}`;
    if (demoSeededFor.current === key) return;
    let cancel = false;
    let tries = 0;
    const attempt = () => {
      if (cancel) return;
      const frame = frameRef.current;
      const c = marginInk.current.context();
      if (!frame || !c) {
        if (tries++ < 30) window.setTimeout(attempt, 120);
        return;
      }
      const ink = buildDemoInk({
        frame,
        bookId: book.id,
        spineIndex: chunk.current.spineIndex,
        textStart: chunk.current.textStart,
        highlighted: highlightsRef.current.filter((h) => h.spineIndex === chunk.current.spineIndex && !h.deleted).map((h) => ({ id: h.id, start: h.start, end: h.end })),
        geo: c.geo,
        layout: marginLayoutId(marginTextRef.current),
      });
      if (!ink) {
        if (tries++ < 20) window.setTimeout(attempt, 150);
        return;
      }
      demoSeededFor.current = key;
      marginInk.current.putNote(ink.note);
      setDemoInkReady(true);
    };
    const timer = window.setTimeout(attempt, 250);
    return () => { cancel = true; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demoAction, demoToken, ready, marginOn, spineIndex, layoutVersion, book.id]);

  /** Demo Mode, tap 2: turn Margin Mode off (the real conversion), show the yellow highlight, then open #ideas. */
  async function demoSaveToVault() {
    if (demoSaving) return;
    setDemoSaving(true);
    setDemoInkReady(false);
    try {
      await toggleMargin();
      // Meaningful demo transcription for the margin note (the demo has no OCR service).
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => window.setTimeout(r, 150));
        const rows = await listHighlights(book.id).catch(() => [] as Highlight[]);
        const hit = rows.find((h) => !h.deleted && (h.note || "").includes("Demo margin note"));
        if (hit) {
          const note = (hit.note || "").replace("Demo margin note", DEMO_INK_OCR);
          await putHighlight({ ...hit, note, updatedAt: Date.now() }, { silent: true });
          break;
        }
        if (rows.some((h) => (h.note || "").includes("Gossip travels faster"))) break;
      }
      window.dispatchEvent(new CustomEvent("vellum:synced", { detail: { highlights: true } }));
      await new Promise((r) => window.setTimeout(r, 900));
      window.history.pushState({}, "", "/page/ideas");
      window.dispatchEvent(new PopStateEvent("popstate"));
    } finally {
      setDemoSaving(false);
    }
  }

  // Ink on figures: loaded once, refreshed when another device draws.
  useEffect(() => {
    let gone = false;
    const load = async () => {
      const rows = await listFigureInk(book.id).catch(() => [] as FigureInk[]);
      if (gone) return;
      figuresRef.current = new Map(rows.map((row) => [row.id, row]));
      decorateFigures(frameRef.current, spineIndexRef.current);
    };
    void load();
    window.addEventListener("vellum:figures", load);
    return () => { gone = true; window.removeEventListener("vellum:figures", load); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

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
        if (!item.ink?.strokes.length) continue;
        if (item.source === "margin") continue;
        // Margin Mode ink saved to the Vault keeps a stroke preview for Vault cards. Drawing that preview
        // on the page is what left the converted underlines visible after Margin Mode was turned off:
        // the margin SVG layers were removed, but this overlay is a separate .ink-mark.
        if (item.id.startsWith("mhl-")) continue;
        const anchor = anchorOf(item);
        if (anchor) marks.push({ id: item.id, left: anchor.left, top: anchor.top, ink: item.ink });
      }
      setInkMarks(marks);
    };
    const timer = window.setTimeout(place, 30);
    window.addEventListener("resize", place);
    return () => { window.clearTimeout(timer); window.removeEventListener("resize", place); };
  }, [ready, page, pages, spineIndex, highlights, inkTarget, layoutVersion]);

  const pendingAnchor = useRef<string | null>(null);

  async function chapterHtml(index: number, prefetch = true): Promise<string> {
    const cached = cache.current.get(index);
    if (cached) return cached;
    const item = book.spine[index];
    if (!item) return "";
    if (article) {
      const bytes = await loadBytes(book.id, ARTICLE_FILE);
      if (!bytes) return "";
      const html = sanitize(new TextDecoder().decode(bytes));
      cache.current.set(index, html);
      return html;
    }
    const raw = await readText(book.id, item.href);
    const body = normalizeMarkup(sanitize(extractBody(raw)));
    const hrefs = assetHrefs(body);
    const map = new Map<string, string>();
    await Promise.all(hrefs.map(async (href) => {
      try {
        const path = resolveAsset(item.href, href);
        const bytes = await readBytes(book.id, path);
        const blob = new Blob([bytes.slice().buffer], { type: mimeOf(path) });
        const url = URL.createObjectURL(blob);
        map.set(href, url);
        assetOf.current.set(url, path);
      } catch { /* decorative assets can fail quietly */ }
    }));
    const html = rewriteHrefs(body, map);
    cache.current.set(index, html);
    if (prefetch && !cache.current.has(index + 1) && book.spine[index + 1]) void chapterHtml(index + 1, false).catch(() => undefined);
    return html;
  }

  /** The chapter split into the windows the reader lays out, with each window's place in the chapter's text. */
  async function chapterParts(index: number): Promise<Parts> {
    const hit = partsCache.current.get(index);
    if (hit) return hit;
    const html = await chapterHtml(index);
    let at = 0;
    // An article scrolls as one column; books are laid out a window at a time.
    const chunks = (article ? [{ html }] : splitHtml(html)).map((part) => {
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
    const seq = ++showSeq.current;
    const stale = () => showSeq.current !== seq;
    // Books: the frame stays out of sight until its pages are measured and placed (no flash of unpaged text).
    if (!article) frame.style.visibility = "hidden";
    setReady(false);
    const loadResult = await loadFrameDocument(
      frame,
      readerDocument(part.html, prefsRef.current, !article, "en", article, slideMode),
      { timeoutMs: 2500, isStale: stale },
    );
    if (stale() || loadResult === "stale") return;
    if (frame.contentDocument) tidyDocument(frame.contentDocument, { first: partIndex === 0, title, article });
    applyPrefs(frame, prefsRef.current);
    await fontsSettled(frame, prefsRef.current, 1500);
    if (stale()) return;
    await new Promise<void>((resolve) => {
      let tries = 0;
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      const guard = window.setTimeout(() => {
        if (!done && !stale()) {
          setReady(true);
          if (!crossingRef.current) frame.style.visibility = "";
        }
        finish();
      }, 2000);
      const place = () => {
        if (done || stale()) { window.clearTimeout(guard); finish(); return; }
        const measured = layoutFrame(frame);
        if (measured.column < 40 && tries++ < 40) {
          requestAnimationFrame(place);
          return;
        }
        window.clearTimeout(guard);
          layout.current = { column: measured.column, gap: measured.gap, chars: Math.max(1, plain.length) };
          const localPages = measured.pages;
          const within = (pos - part.textStart) / Math.max(1, part.textLength);
          const nextPage = article
            // Scrolling: the same fraction of the way down (a screen is a fractional "page").
            ? Math.max(0, Math.min(localPages - 1, within * localPages - 0.15))
            : lastPage
              ? localPages - 1
              : textTarget !== undefined && textTarget <= part.textStart
                ? 0
                : Math.min(localPages - 1, Math.max(0, Math.floor(within * localPages)));
          let at = nextPage;
          let readingAnchor: number | null = null;
          if (!article && !lastPage && pos > part.textStart) {
            const root = frame.contentDocument?.getElementById("flow");
            const found = root ? pageAtReadingText(frame, root, pos - part.textStart, measured.column, measured.gap, localPages) : null;
            if (found) {
              at = found.page;
              readingAnchor = found.offset;
            }
          }
          if (article) {
            // Scrolling: put the saved character itself near the top (text and scroll fractions differ).
            const root = frame.contentDocument?.getElementById("flow");
            const local = Math.max(0, Math.round(pos - part.textStart));
            const range = root ? rangeFromOffsets(root, local, local + 1) : null;
            if (range && pos > 0) at = pageOfRange(frame, range, measured.column, measured.gap, localPages);
          }
          const wanted = pendingAnchor.current;
          pendingAnchor.current = null;
          if (wanted && !article) {
            const doc = frame.contentDocument;
            const el = doc?.getElementById(wanted) || doc?.getElementsByName(wanted)[0];
            if (doc && el) {
              const range = doc.createRange();
              range.selectNode(el);
              at = pageOfRange(frame, range, measured.column, measured.gap, localPages);
              const root = doc.getElementById("flow");
              if (root) {
                const linked = textOffsetOfElement(root, el);
                const found = linked === null ? null : pageAtReadingText(frame, root, linked, measured.column, measured.gap, localPages);
                readingAnchor = found && found.page === at ? found.offset : null;
              }
            }
          }
          const nextPageFinal = at;
          showPage(frame, nextPageFinal, measured.column, measured.gap);
          if (!article) {
            const root = frame.contentDocument?.getElementById("flow");
            // Keep the passage that opened this page, not merely the first character of a large spread.
            if (readingAnchor === null) {
              if (!lastPage && (pos <= part.textStart) && !wanted && nextPageFinal === 0) readingAnchor = 0;
              else if (root) readingAnchor = firstOffsetOnPage(frame, root, nextPageFinal, measured.column, measured.gap);
            }
            anchorRef.current = readingAnchor === null ? null : { spine: index, chunk: partIndex, offset: readingAnchor, page: nextPageFinal };
          }
          setPages(localPages);
          setPage(nextPageFinal);
          apply(frame, index);
          setReady(true);
          openedOnce.current = true;
          // An article that loaded with readable text leaves the Inbox for Library > Unread (Rohit, 16 Dec).
          if (article && (!book.openedAt || (book.returnedAt && book.openedAt < book.returnedAt)) && plain.trim().length >= 200) {
            const openedAt = Date.now();
            onBook({ ...book, openedAt });
            void patchBook(book.id, { openedAt });
          }
          // A boundary turn reveals the frame itself, in the same frame as the peek leaves (see crossTo).
          if (!crossingRef.current) frame.style.visibility = "";
          window.__vellumPerf = { ...(window.__vellumPerf || {}), openMs: Math.round(performance.now() - started) };
          schedulePeeks();
          placedAt.current = performance.now();
        userScrolled.current = false;
          const saved = readingPosition(nextPageFinal, localPages);
          void remember(index, article && pos > 0 ? Math.round(offset) : saved.offset, title, plain.length, { auto: opening.current, textOffset: saved.textOffset });
          finish();
      };
      place();
    });
  }


  /** The window next to this one (dir 1: the one after, -1: the one before; chunk -1 is a chapter's last window). */
  function peekTarget(dir: number): { spine: number; chunk: number; last: boolean } | null {
    const c = chunk.current;
    if (dir === 0) return { spine: c.spineIndex, chunk: c.index, last: false };
    if (dir > 0) {
      if (c.index < c.count - 1) return { spine: c.spineIndex, chunk: c.index + 1, last: false };
      if (c.spineIndex < book.spine.length - 1) return { spine: c.spineIndex + 1, chunk: 0, last: false };
      return null;
    }
    if (c.index > 0) return { spine: c.spineIndex, chunk: c.index - 1, last: true };
    if (c.spineIndex > 0) return { spine: c.spineIndex - 1, chunk: -1, last: true };
    return null;
  }

  /** Everything a peek's look depends on: a peek laid out for other settings or another frame size is not used. */
  function peekKey(t: { spine: number; chunk: number; last: boolean }, prefs: unknown = prefsRef.current): string {
    const frame = frameRef.current;
    return `${book.id}|${t.spine}|${t.chunk}|${t.last}|${frame?.clientWidth}x${frame?.clientHeight}|${window.innerWidth > window.innerHeight}|${highlightsRef.current.length}|${JSON.stringify(prefs)}`;
  }

  /**
   * Colours changed (no line moves): the neighbours already laid out take the new stylesheet as they are, so the
   * very next swipe still curls or slides against a ready page. With margin notes they are laid out again.
   */
  function refreshPeeks(before: unknown) {
    if (!usePeeks) return;
    if (marginOnRef.current) { peeks.current = {}; schedulePeeks(120); return; }
    for (const dir of [0, 1, -1]) {
      const state = peeks.current[dir];
      const t = peekTarget(dir);
      const el = dir === 0 ? peekTwinRef.current : dir > 0 ? peekNextRef.current : peekPrevRef.current;
      if (!state?.ready || !t || !el?.contentDocument || state.key !== peekKey(t, before)) continue;
      applyPrefs(el, prefsRef.current as ReadingPrefs);
      state.key = peekKey(t);
    }
    schedulePeeks(400); // anything that was not ready is laid out a moment later
  }

  function placePeekClip() {
    const frame = frameRef.current;
    const clip = peekClipRef.current;
    if (!frame || !clip) return;
    // The box is the whole page on screen (running head to footer, margin to margin), so a curl turns all of it;
    // the page frames sit inside it where the real frame is.
    const wrap = frame.parentElement as HTMLElement;
    const host = (wrap.closest(".reader") as HTMLElement | null) || wrap;
    const wr = wrap.getBoundingClientRect();
    const hr = host.getBoundingClientRect();
    const fr = frame.getBoundingClientRect();
    clip.style.left = "0px";
    clip.style.top = `${Math.round(hr.top - wr.top)}px`;
    clip.style.width = `${wrap.clientWidth}px`;
    clip.style.height = `${Math.round(hr.height)}px`;
    clip.style.setProperty("--peek-x", `${Math.round(fr.left - wr.left)}px`);
    clip.style.setProperty("--peek-y", `${Math.round(fr.top - hr.top)}px`);
    // The peek frames keep the page's exact size whatever box holds them (the curl's window is wider).
    clip.style.setProperty("--peek-w", `${frame.offsetWidth}px`);
    clip.style.setProperty("--peek-h", `${frame.offsetHeight}px`);
    const fx = curlFxRef.current;
    if (fx) {
      fx.style.left = clip.style.left;
      fx.style.top = clip.style.top;
      fx.style.width = clip.style.width;
      fx.style.height = clip.style.height;
    }
  }

  /** Lay out the page next to this one in its hidden frame, exactly as the reader would show it. */
  function buildPeek(dir: number): Promise<void> {
    const el = dir === 0 ? peekTwinRef.current : dir > 0 ? peekNextRef.current : peekPrevRef.current;
    const t = peekTarget(dir);
    if (!el || !t) { peeks.current[dir] = undefined; return Promise.resolve(); }
    const key = peekKey(t);
    const have = peeks.current[dir];
    if (have?.key === key) return have.done || Promise.resolve();
    const state: { key: string; ready: boolean; done?: Promise<void> } = { key, ready: false };
    peeks.current[dir] = state;
    state.done = buildPeekFor(dir, el, t, key).catch(() => undefined);
    return state.done;
  }

  async function buildPeekFor(dir: number, el: HTMLIFrameElement, t: { spine: number; chunk: number; last: boolean }, key: string) {
    const current = () => peeks.current[dir]?.key === key;
    placePeekClip();
    const parts = await chapterParts(t.spine).catch(() => null);
    if (!parts || !current()) return;
    const partIndex = t.chunk < 0 ? parts.chunks.length - 1 : t.chunk;
    const part = parts.chunks[partIndex];
    if (!part) return;
    const prefs = prefsRef.current;
    await new Promise<void>((resolve) => {
      el.onload = () => resolve();
      el.srcdoc = readerDocument(part.html, prefs, true, "en", false, true);
    });
    const doc = el.contentDocument;
    if (!doc || !current()) return;
    tidyDocument(doc, { first: partIndex === 0, title: book.spine[t.spine]?.title || `Chapter ${t.spine + 1}`, article: false });
    applyPrefs(el, prefs);
    // See-through: while it slides in beside the current page it must not cover that page's own margin.
    const clear = doc.createElement("style");
    clear.textContent = "html,body{background:transparent !important;}";
    doc.head.appendChild(clear);
    await fontsSettled(el, prefs, 1500);
    if (!current()) return;
    const measured = layoutFrame(el);
    showPage(el, t.last ? measured.pages - 1 : 0, measured.column, measured.gap);
    const root = doc.getElementById("flow");
    if (root) {
      const ranges = highlightsRef.current
        .filter((item) => item.spineIndex === t.spine && !(marginOnRef.current && isMarginInkHighlight(item)))
        .map((item) => rangeFromOffsets(root, item.start - part.textStart, item.end - part.textStart))
        .filter((range): range is Range => Boolean(range) && !range!.collapsed);
      paintHighlights(el, ranges);
    }
    // Margin mode: the page brings its own notes with it.
    if (marginOnRef.current) marginInk.current.renderInto(el, { spineIndex: t.spine, textStart: part.textStart, textLength: part.textLength });
    const done = peeks.current[dir];
    if (done) done.ready = true;
  }

  /** Lay out both neighbours a moment after a window is placed (touch devices only; never on the open's own path). */
  function schedulePeeks(delay = 260) {
    if (!usePeeks) return;
    window.clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(async () => {
      // Never lay a peek out while a finger is on the page or a page is sliding: that work would cost frames.
      if (crossingRef.current || !frameRef.current || performance.now() - touchedAt.current < 250 || document.getAnimations().length) { schedulePeeks(160); return; }
      try {
        // The page curl turns within this window against a copy of it: laid out first when curling is on.
        if (curlOn()) await buildPeek(0);
        await buildPeek(1);
        await buildPeek(-1);
      } catch { /* a peek is an optimisation: a boundary turn without one still works */ }
    }, delay);
  }

  /**
   * A page curl needs the pages beside this one laid out. They are normally built when the reader is idle, but a
   * swipe right after a chapter change (or while swiping on) is not idle: so a touch asks for them at once. The
   * curl then waits for them instead of falling back to the slide, so the chosen turn never changes.
   */
  function warmPeeks(): Promise<void> {
    if (!usePeeks || crossingRef.current || !frameRef.current) return Promise.resolve();
    window.clearTimeout(peekTimer.current);
    return (async () => {
      try {
        if (curlOn()) await buildPeek(0);
        await buildPeek(1);
        await buildPeek(-1);
      } catch { /* a peek is an optimisation */ }
    })();
  }

  /** The peek frame for the page beside this one, when it is laid out for the current settings; otherwise null. */
  function readyPeek(dir: number): HTMLIFrameElement | null {
    if (!usePeeks || crossingRef.current) return null;
    const t = peekTarget(dir);
    const state = peeks.current[dir];
    if (!t || !state?.ready || state.key !== peekKey(t)) return null;
    placePeekClip();
    return dir === 0 ? peekTwinRef.current : dir > 0 ? peekNextRef.current : peekPrevRef.current;
  }

  function showPeek(el: HTMLIFrameElement | null) {
    peekClipRef.current?.classList.toggle("on", Boolean(el));
    for (const node of [peekNextRef.current, peekPrevRef.current, peekTwinRef.current]) {
      if (!node) continue;
      node.classList.toggle("on", node === el);
      if (node !== el) { node.style.transform = ""; node.style.clipPath = ""; }
    }
  }

  /**
   * Finish a turn across a window boundary. The frame loads the next window out of sight while the peek (already
   * showing that exact page) stands in; the frame comes back and the peek leaves in the same painted frame.
   */
  async function crossTo(delta: number) {
    const frame = frameRef.current;
    if (!frame) return;
    const covered = Boolean(peekClipRef.current?.classList.contains("on"));
    crossingRef.current = true;
    setCrossing(true);
    frame.style.visibility = "hidden";
    try {
      await turn(delta);
    } finally {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      frame.style.visibility = "";
      showPeek(null);
      crossingRef.current = false;
      setCrossing(false);
      if (!covered && !reducedMotion()) frame.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: "ease-out" });
      peeks.current = {};
      // Curl must work from the very first swipe in the new chapter: the neighbours are laid out now, not when idle.
      if (curlOn()) void warmPeeks(); else schedulePeeks();
    }
  }

  /** Which spine item a link's file path means (percent-escapes and case are forgiven; a bare file name is enough when unique). */
  function spineIndexFor(path: string): number {
    const norm = (value: string) => { let v = value; try { v = decodeURIComponent(v); } catch { /* keep as written */ } return v.replace(/^\/+/, "").toLowerCase(); };
    const want = norm(path);
    const exact = book.spine.findIndex((item) => norm(item.href) === want);
    if (exact >= 0) return exact;
    const base = want.split("/").pop();
    const hits = book.spine.map((item, i) => (norm(item.href).split("/").pop() === base ? i : -1)).filter((i) => i >= 0);
    return hits.length === 1 ? hits[0] : -1;
  }

  /** Text position (in the chapter's text) of the element a link's #fragment names, or of the heading a dead link's words match (the nth such heading, for a contents entry). */
  function anchorOffset(parts: Parts, id: string, label: string, nth = 0): number {
    if (id) {
      const re = new RegExp(`<[a-zA-Z][^>]*\\s(?:id|name)\\s*=\\s*["']${escapeRe(id)}["']`, "i");
      for (const part of parts.chunks) {
        const hit = re.exec(part.html);
        if (hit) return part.textStart + textOfHtml(part.html.slice(0, hit.index)).length;
      }
      return -1;
    }
    const words = label.replace(/^[\d.\s]+/, "").trim();
    if (words.length < 3) return -1;
    const re = findPattern(words);
    let seen = 0;
    for (const part of parts.chunks) {
      // Words inside links (the contents list itself) are not the heading.
      const masked = part.html.replace(/<a\b[\s\S]*?<\/a>/gi, (m) => " ".repeat(m.length));
      re.lastIndex = 0;
      let hit: RegExpExecArray | null;
      while ((hit = re.exec(masked))) {
        if (seen++ === nth) return part.textStart + textOfHtml(part.html.slice(0, hit.index + 1)).length;
        if (!hit[0]) re.lastIndex++;
      }
    }
    return -1;
  }

  async function goToAnchor(index: number, id: string, label = "", nth = 0, lenient = false) {
    const started = performance.now();
    if (!id && !label) { await showChapter(index, 0, started); return; }
    const parts = await chapterParts(index);
    const at = anchorOffset(parts, id, label, nth);
    if (!id && at < 0 && !lenient) return; // a dead link whose words match nothing stays put
    pendingAnchor.current = id || null;
    await showChapter(index, 0, started, settings, at >= 0 ? at : undefined);
  }

  /** Every link in a book ends up here. Nothing is ever navigated by the browser itself. */
  async function followLink(raw: string, label = "") {
    const href = raw.trim();
    if (/^(?:https?:|mailto:|tel:)/i.test(href) || href.startsWith("//")) {
      window.open(href.startsWith("//") ? `https:${href}` : href, "_blank", "noopener,noreferrer");
      return;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return;
    const hash = href.indexOf("#");
    const path = hash >= 0 ? href.slice(0, hash) : href;
    let id = hash >= 0 ? href.slice(hash + 1) : "";
    try { id = decodeURIComponent(id); } catch { /* keep as written */ }
    const here = spineIndexRef.current;
    if (article) {
      if (!path && id) {
        const el = frameRef.current?.contentDocument?.getElementById(id) || frameRef.current?.contentDocument?.getElementsByName(id)[0];
        el?.scrollIntoView({ block: "start", behavior: "smooth" });
      }
      return;
    }
    let target = here;
    if (path) {
      target = spineIndexFor(resolveAsset(book.spine[here]?.href || "", path));
      if (target < 0) { showToast("That link points outside this book."); return; }
    } else if (!id && !label) return;
    await goToAnchor(target, id, path ? "" : id ? "" : label);
  }

  /** This book's handwritten margin notes in reading order, each with a small picture of the ink (highlights page). */
  function marginNotesList(): { note: MarginInk; svg: string; chapter: string }[] {
    return [...marginInk.current.notes.values()]
      .filter((note) => !note.deleted && note.strokes.length)
      .sort((a, b) => a.spineIndex - b.spineIndex || a.anchor.start - b.anchor.start)
      .map((note) => {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const stroke of note.strokes) for (const [x, y] of decodeStroke(stroke.p)) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
        if (!isFinite(x0)) return { note, svg: "", chapter: "" };
        const pad = 10;
        const box = `${(x0 - pad).toFixed(1)} ${(y0 - pad).toFixed(1)} ${(x1 - x0 + 2 * pad).toFixed(1)} ${(y1 - y0 + 2 * pad).toFixed(1)}`;
        const ink = THEMES[(prefsRef.current as ReadingPrefs).theme]?.read;
        return { note, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}" preserveAspectRatio="xMidYMid meet">${marginMarkup(note.strokes, ink)}</svg>`, chapter: book.spine[note.spineIndex]?.title || `Chapter ${note.spineIndex + 1}` };
      });
  }

  /** Open a margin note's page: go to the line it was written beside, with margin mode on so the ink shows. */
  async function openMarginNote(note: MarginInk) {
    setHighlightsOpen(false);
    await showChapter(note.spineIndex, 0, performance.now(), settings, note.anchor.start);
    if (!marginOnRef.current && marginAllowed) toggleMargin();
  }

  /** The Contents list as shown (a book without one lists its files). */
  function tocItems(): { title: string; href: string; spineIndex: number; anchor?: string; find?: string; nth?: number }[] {
    return book.toc.length ? book.toc : book.spine.map((item, index) => ({ title: item.title, href: item.href, spineIndex: index }));
  }

  /**
   * Which Contents entry the reader is in: the last entry that starts at or before the page on screen. Entries are in
   * reading order; several can share one file (each is placed by its anchor or its heading's words), and a file the
   * contents does not list belongs to the entry before it. Best effort: an entry that cannot be placed is skipped.
   */
  async function currentTocEntry(): Promise<number | null> {
    const items = tocItems();
    const here = spineIndexRef.current;
    const c = chunk.current;
    const pos = c.textStart + ((pageRef.current + 0.35) / Math.max(1, pagesRef.current)) * c.textLength;
    let best: number | null = null;
    let firstHere: number | null = null;
    let parts: Parts | null = null;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.spineIndex > here) break;
      if (item.spineIndex < here) { best = i; continue; }
      if (firstHere === null) firstHere = i;
      if (!item.anchor && !item.find) { if (item.spineIndex === here && !items.slice(0, i).some((x) => x.spineIndex === here && !x.anchor && !x.find)) best = i; else if (i === firstHere) best = i; continue; }
      parts = parts || await chapterParts(here).catch(() => null);
      if (!parts) { best = i; continue; }
      const at = anchorOffset(parts, item.anchor || "", item.anchor ? "" : item.find || "", item.nth || 0);
      if (at < 0) continue;
      if (at <= pos) best = i;
    }
    // Entries of this file that could not be placed: the file's first entry still is where the reader is.
    if (best === null || (items[best].spineIndex < here && firstHere !== null && !items.some((x) => x.spineIndex === here && (x.anchor || x.find)))) best = firstHere ?? best;
    return best;
  }

  /** The actual passage on a book page, shared by saving, reopening and switching reading modes. */
  function readingPosition(target: number, total: number): { offset: number; textOffset?: number } {
    const frame = frameRef.current;
    const root = frame?.contentDocument?.getElementById("flow");
    if (article || !frame || !root) return { offset: offsetAt(target, total) };
    const c = chunk.current;
    const anchor = anchorRef.current;
    let local = anchor && anchor.spine === c.spineIndex && anchor.chunk === c.index && anchor.page === target
      ? anchor.offset
      : firstOffsetOnPage(frame, root, target, layout.current.column, layout.current.gap);
    // An image-only page has no text of its own; keep the previous estimate rather than save another page's text.
    if (local !== null) {
      const found = pageAtReadingText(frame, root, local, layout.current.column, layout.current.gap, total);
      if (!found || (local !== 0 && found.page !== target)) local = null;
    }
    if (local === null) return { offset: offsetAt(target, total) };
    const textOffset = c.textStart + local;
    return { offset: Math.min(c.plainLength, Math.round((textOffset / c.fullLength) * c.plainLength)), textOffset };
  }

  /** The saved plain-text locator for a page of the current window. */
  function offsetAt(target: number, total: number): number {
    const c = chunk.current;
    const textPos = c.textStart + (Math.max(0, target) / Math.max(1, total)) * c.textLength;
    return Math.min(c.plainLength, Math.round((textPos / c.fullLength) * c.plainLength));
  }

  /**
   * Highlights that came from Margin Mode ink. In Margin Mode the ink itself marks the passage, so their
   * yellow fill is hidden there and shown only in normal mode. Selection highlights (no ink origin) stay visible.
   * Older margin highlights predate the source field and are recognised by their mhl- id prefix.
   */
  function isMarginInkHighlight(item: Highlight): boolean {
    return item.source === "margin" || item.id.startsWith("mhl-");
  }

  function repaint(frame: HTMLIFrameElement | null, index: number, rows = highlightsRef.current) {
    const root = frame?.contentDocument?.getElementById("flow");
    if (!frame || !root) return;
    const base = chunk.current.textStart;
    const ranges = rows
      .filter((item) => item.spineIndex === index && !(marginOnRef.current && isMarginInkHighlight(item)))
      .map((item) => rangeFromOffsets(root, item.start - base, item.end - base))
      .filter((range): range is Range => Boolean(range) && !range!.collapsed);
    paintHighlights(frame, ranges);
    const marks = questionsRef.current
      .filter((item) => item.spineIndex === index)
      .map((item) => rangeFromOffsets(root, item.start - base, item.end - base))
      .filter((range): range is Range => Boolean(range) && !range!.collapsed);
    paintQuestions(frame, marks);
  }

  // Questions changed (queued, answered, dismissed, or synced from another device): repaint the dotted underlines.
  useEffect(() => {
    repaint(frameRef.current, spineIndexRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questions]);

  /**
   * Mark the pictures on this page that can be drawn on, and show any ink on them. Ink is drawn into the picture itself
   * (an image of the same size), so it pages and scrolls with the figure and the layout never moves.
   */
  function decorateFigures(frame: HTMLIFrameElement | null, index: number) {
    const root = frame?.contentDocument?.getElementById("flow");
    if (!frame || !root || article) return;
    const before = new Map<string, number>();
    // Occurrences in the chapter's earlier windows count, so a picture's number is the same however the chapter is split.
    const parts = partsCache.current.get(index);
    const seen = new Map<string, number>();
    for (const img of root.querySelectorAll("img")) {
      const src = img.dataset.src0 || img.getAttribute("src") || "";
      const asset = assetOf.current.get(src);
      if (!asset) continue;
      if (!before.has(src) && parts) {
        let count = 0;
        for (let i = 0; i < chunk.current.index; i++) count += (parts.chunks[i]?.html.split(src).length || 1) - 1;
        before.set(src, count);
      }
      const n = (before.get(src) || 0) + (seen.get(src) || 0);
      seen.set(src, (seen.get(src) || 0) + 1);
      const id = figureId(book.id, index, asset, n);
      img.dataset.src0 = src;
      img.dataset.fig = id;
      img.dataset.asset = asset;
      img.dataset.n = String(n);
      const ink = figuresRef.current.get(id);
      if (ink && ink.strokes.length && !ink.deleted) {
        img.dataset.inked = "1";
        void inkedUrl(src, ink).then((url) => { if (img.dataset.fig === id && figuresRef.current.get(id) === ink) img.src = url; }).catch(() => undefined);
      } else if (img.dataset.inked) {
        delete img.dataset.inked;
        img.src = src;
      }
    }
  }

  /** The drawable picture at a point in the frame, if any. */
  function figureAt(doc: Document, x: number, y: number): HTMLImageElement | null {
    const hit = doc.elementFromPoint(x, y);
    if (!(hit instanceof doc.defaultView!.HTMLImageElement) || !hit.dataset.fig) return null;
    const rect = hit.getBoundingClientRect();
    return rect.width >= MIN_FIGURE && rect.height >= MIN_FIGURE ? hit : null;
  }

  function openFigure(img: HTMLImageElement) {
    const id = img.dataset.fig!;
    const src = img.dataset.src0 || img.src;
    const rect = img.getBoundingClientRect();
    const existing = figuresRef.current.get(id);
    const w = existing?.w || img.naturalWidth || Math.round(rect.width);
    const h = existing?.h || img.naturalHeight || Math.round(rect.height);
    const caption = img.closest("figure")?.querySelector("figcaption")?.textContent?.trim() || img.getAttribute("alt")?.trim() || "";
    setFigure({ id, src, w, h, strokes: existing && !existing.deleted ? existing.strokes : [], label: caption.slice(0, 80) || "Figure", spineIndex: spineIndexRef.current, asset: img.dataset.asset || "", n: Number(img.dataset.n || 0) });
  }

  async function closeFigure(strokes: FigureTarget["strokes"]) {
    const open = figure;
    setFigure(null);
    if (!open || isIPhone()) return;
    const existing = figuresRef.current.get(open.id);
    const same = JSON.stringify(existing && !existing.deleted ? existing.strokes : []) === JSON.stringify(strokes);
    if (same) return;
    const now = Date.now();
    const next: FigureInk = { id: open.id, bookId: book.id, spineIndex: open.spineIndex, asset: open.asset, n: open.n, w: open.w, h: open.h, strokes, createdAt: existing?.createdAt || now, updatedAt: now };
    figuresRef.current.set(open.id, next);
    decorateFigures(frameRef.current, spineIndexRef.current);
    await putFigureInk(next);
  }

  function apply(frame: HTMLIFrameElement, index: number) {
    const root = frame.contentDocument?.getElementById("flow");
    if (!root) return;
    // Margin mode's pen listens first (capture), so a Pencil stroke never selects, opens or turns anything.
    if (frame.contentDocument) attachPalmGuard(frame.contentDocument);
    if (marginAllowed && frame.contentDocument) marginInk.current.attach(frame.contentDocument);
    repaint(frame, index);
    decorateFigures(frame, index);
    const doc = frame.contentDocument;
    if (!doc) return;
    let last = "";
    const report = () => {
      if (palmSuppressed()) { doc.getSelection()?.removeAllRanges(); return; }
      const sel = doc.getSelection();
      const text = sel && sel.rangeCount ? passageText(sel.getRangeAt(0)) : "";
      if (!text || !sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      const box = frame.getBoundingClientRect();
      const viewWidth = doc.documentElement.clientWidth;
      // Only the line boxes on the visible page.
      const all = [...range.getClientRects()].filter((rect) => rect.width > 1 && rect.height > 0);
      const union = range.getBoundingClientRect();
      const onPage = all.filter((rect) => rect.left < viewWidth && rect.right > 0);
      const rects = onPage.length ? onPage : all.length ? all : [union];
      const local = offsetsOf(root, range);
      const base = chunk.current.textStart;
      const key = `${local.start}:${local.end}`;
      const next: Selection = {
        text,
        start: local.start + base,
        end: local.end + base,
        left: box.left + Math.max(0, Math.min(...rects.map((rect) => rect.left))),
        right: box.left + Math.min(viewWidth, Math.max(...rects.map((rect) => rect.right))),
        top: box.top + Math.min(union.top, ...rects.map((rect) => rect.top)),
        bottom: box.top + Math.max(union.bottom, ...rects.map((rect) => rect.bottom)),
      };
      rememberSelRect(next);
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
      rememberSelRect(next);
    };
    let timer = 0;
    let collapse = 0;
    const collapseNative = () => {
      if (!coarse) return;
      const selNow = doc.getSelection();
      if (!selNow || selNow.rangeCount === 0) return;
      const live = selNow.getRangeAt(0).cloneRange();
      if (live.collapsed) return;
      paintSelection(frame, live);
      // Keep the native selection (and its iOS handles) so the reader can still adjust it, e.g. shrink a
      // paragraph selection to two words. The iOS edit menu is suppressed by -webkit-touch-callout: none instead.
    };
    const afterReport = () => {
      report();
      window.clearTimeout(collapse);
      if (coarse) collapse = window.setTimeout(collapseNative, 400);
    };
    // The action box shows only once the selection is finished: never while a finger or the mouse is down, and on
    // iOS handle drags only after selectionchange has been quiet for a moment.
    // Pointers currently down, by id: a lost pointerup (iOS can swallow it when a selection or its handles take over)
    // must never leave the menu hidden for good, so a new primary press or the end of all touches resets the set.
    const downIds = new Set<number>();
    const isDown = () => downIds.size > 0;
    let selectingNow = false;
    const holdMenu = () => { selectingNow = true; window.clearTimeout(timer); live.current.holdSelectionMenu(true); };
    const releaseMenu = () => { selectingNow = false; live.current.holdSelectionMenu(false); };
    doc.addEventListener("pointerdown", (event) => {
      if (event.isPrimary) downIds.clear();
      downIds.add(event.pointerId);
      holdMenu();
    });
    const lifted = (event: PointerEvent) => {
      downIds.delete(event.pointerId);
      if (!isDown() && selectingNow && !doc.getSelection()?.toString().trim()) releaseMenu();
    };
    doc.addEventListener("pointerup", lifted);
    doc.addEventListener("pointercancel", lifted);
    const allLifted = () => { if (downIds.size) { downIds.clear(); if (selectingNow && !doc.getSelection()?.toString().trim()) releaseMenu(); } };
    doc.addEventListener("touchend", (event) => { if (event.touches.length === 0) allLifted(); });
    doc.addEventListener("touchcancel", (event) => { if (event.touches.length === 0) allLifted(); });
    doc.addEventListener("mouseup", () => window.setTimeout(() => { if (!isDown()) { releaseMenu(); afterReport(); } }, 0));
    doc.addEventListener("touchend", () => window.setTimeout(() => { if (!isDown()) { releaseMenu(); afterReport(); } }, 60));
    // iOS adjusts the selection with handles after touchend; follow it quietly.
    doc.addEventListener("selectionchange", () => {
      window.clearTimeout(timer);
      if (!doc.getSelection()?.toString().trim()) { if (!isDown()) releaseMenu(); return; }
      if (isDown()) { holdMenu(); return; }
      // No pointer down: a handle drag (or the selection settling). Hide until it has been quiet.
      holdMenu();
      timer = window.setTimeout(() => {
        if (isDown()) return;
        releaseMenu();
        if (doc.getSelection()?.toString().trim()) afterReport();
      }, 360);
    });
    // Taps and swipes are handled from touch pointers directly: a tap inside the frame does
    // not reliably produce a click on every WebKit. Books: the page follows the finger
    // horizontally and settles on the next page or springs back, like Apple Books. Vertical
    // pans are blocked (the frame does not bounce). A long press still selects: a finger
    // held still never becomes a swipe, and a live text selection turns swiping off.
    const scroller = doc.getElementById("scroller")!;
    const scrolling = isScrolling(frame);
    // A book never moves vertically, whatever iOS does (double-tap, focus, a rubber-band): any vertical drift is undone.
    if (!scrolling) {
      const pin = () => {
        if (scroller.scrollTop) scroller.scrollTop = 0;
        const top = doc.scrollingElement;
        if (top && (top.scrollTop || top.scrollLeft)) { top.scrollTop = 0; top.scrollLeft = 0; }
      };
      scroller.addEventListener("scroll", pin, { passive: true });
      doc.addEventListener("scroll", pin, { passive: true });
      doc.addEventListener("dblclick", (event) => event.preventDefault());
    }
    let touchStart: { x: number; y: number; t: number; id: number; swiping: boolean; samples: [number, number][]; tried: boolean; h: number; swipeAt: number; dir: 1 | -1; dx: number; fy: number } | null = null;
    let tapHandled = 0;
    const width = () => doc.documentElement.clientWidth;
    const step = () => layout.current.column + layout.current.gap;
    // Cross-page selection: while a selection is being extended and its moving end (or the pointer) stays at the
    // edge of the page, turn to the next or previous page of this window without clearing the selection.
    if (!scrolling) {
      let edgeTimer = 0;
      let edgeDir: -1 | 0 | 1 = 0;
      let pointer: { x: number; y: number } | null = null;
      let turnedAt = 0;
      const viewW = () => doc.documentElement.clientWidth;
      const viewH = () => doc.documentElement.clientHeight;
      const active = () => { const sel = doc.getSelection(); return !!sel && sel.rangeCount > 0 && !sel.isCollapsed && !!sel.toString().trim(); };
      const focusBox = (): { left: number; right: number; top: number; bottom: number } | null => {
        const sel = doc.getSelection();
        if (!sel || !sel.focusNode) return null;
        try {
          const caret = doc.createRange();
          caret.setStart(sel.focusNode, sel.focusOffset);
          caret.collapse(true);
          const rects = [...caret.getClientRects()].filter((rect) => rect.height > 0);
          const rect = rects[0] || caret.getBoundingClientRect();
          if (rect && (rect.height > 0 || rect.top !== 0)) return { left: rect.left, right: Math.max(rect.right, rect.left + 1), top: rect.top, bottom: rect.bottom };
        } catch { /* detached node */ }
        const all = [...sel.getRangeAt(0).getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
        const last = all[all.length - 1];
        return last ? { left: last.left, right: last.right, top: last.top, bottom: last.bottom } : null;
      };
      const turnForSelection = (dir: -1 | 1) => {
        const next = pageRef.current + dir;
        if (next < 0 || next >= pagesRef.current) return;
        showPage(frame, next, layout.current.column, layout.current.gap);
        pageRef.current = next;
        setPage(next);
        turnedAt = performance.now();
        anchorRef.current = startTurnAnchor(next);
        const saved = readingPosition(next, pagesRef.current);
        void remember(spineIndexRef.current, saved.offset, book.spine[spineIndexRef.current]?.title || "", layout.current.chars, { auto: true, textOffset: saved.textOffset });
        report();
      };
      // Focus-edge turns only while the selection is being adjusted: a pointer/mouse is down, or iOS handle drags,
      // which change the selection repeatedly with no pointer events. A selection that merely ends near the edge never turns.
      let changes = 0;
      let changedAt = 0;
      doc.addEventListener("selectionchange", () => {
        const now = performance.now();
        changes = now - changedAt < 1500 ? changes + 1 : 1;
        changedAt = now;
      });
      doc.addEventListener("pointerdown", () => { changes = 0; }, { passive: true });
      const adjusting = () => isDown() || (changes >= 2 && performance.now() - changedAt < 1500);
      const wanted = (): -1 | 0 | 1 => {
        if (!active()) return 0;
        const focus = focusBox();
        const byFocus = focusEdge(focus, 0, viewW(), 0, viewH());
        // A selection that ran into the next or previous column: go straight to the page holding its moving end.
        if (focus && (focus.left >= viewW() || focus.right <= 0)) {
          const target = pageForX(focus.left >= viewW() ? focus.left : focus.right - 1, scroller.scrollLeft, step(), viewW());
          if (target !== pageRef.current && target < pagesRef.current) return target > pageRef.current ? 1 : -1;
        }
        if (pointer && isDown()) {
          const byPointer = pointerEdge(pointer.x, pointer.y, viewW(), viewH());
          if (byPointer) return byPointer;
        }
        return adjusting() ? byFocus : 0;
      };
      const check = () => {
        const dir = wanted();
        if (!dir) { window.clearTimeout(edgeTimer); edgeTimer = 0; edgeDir = 0; return; }
        if (dir === edgeDir && edgeTimer) return;
        window.clearTimeout(edgeTimer);
        edgeDir = dir;
        edgeTimer = window.setTimeout(() => {
          edgeTimer = 0;
          if (wanted() !== dir) { edgeDir = 0; return; }
          edgeDir = 0;
          turnForSelection(dir);
          // Still held at the edge after the turn: keep going, one page per hold.
          check();
        }, Math.max(EDGE_HOLD_MS, EDGE_HOLD_MS - (performance.now() - turnedAt) + 150));
      };
      const track = (event: PointerEvent | TouchEvent) => {
        const point = "touches" in event ? event.touches[0] : event;
        if (point) pointer = { x: point.clientX, y: point.clientY };
        check();
      };
      doc.addEventListener("pointermove", track, { passive: true });
      doc.addEventListener("touchmove", track, { passive: true });
      doc.addEventListener("pointerdown", track, { passive: true });
      doc.addEventListener("selectionchange", () => window.setTimeout(check, 0));
      const stop = () => { pointer = null; window.clearTimeout(edgeTimer); edgeTimer = 0; edgeDir = 0; window.setTimeout(() => { if (active()) report(); }, 80); };
      doc.addEventListener("pointerup", stop, { passive: true });
      doc.addEventListener("touchend", stop, { passive: true });
      doc.addEventListener("mouseup", stop, { passive: true });
    }
    // The page moves with a compositor transform on the flow (never scrollLeft while the finger is down), so a drag
    // repaints nothing. scrollLeft is changed once, when a turn is committed, in the same frame the transform goes.
    let offset = 0;
    let peek: HTMLIFrameElement | null = null;
    let peekDir = 0;
    let anims: Animation[] = [];
    let commit: (() => void) | null = null;
    const tx = (x: number) => (x ? `translate3d(${x}px,0,0)` : "");
    // Margin ink lives in layers beside the text: they move with it, so a turning page carries its own ink.
    const inkLayers = () => [doc.getElementById("vm-side"), doc.getElementById("vm-text")].filter((el): el is HTMLElement => Boolean(el));
    const setOffset = (x: number) => {
      offset = x;
      root.style.transform = tx(x / marginFlowScale(root));
      for (const layer of inkLayers()) layer.style.transform = tx(x);
      if (peek) peek.style.transform = `translate3d(${peekDir * step() + x}px,0,0)`;
    };
    const usePeek = (dir: number) => {
      const el = dir ? live.current.readyPeek(dir) : null;
      if (el === peek) return;
      peek = el;
      peekDir = el ? dir : 0;
      live.current.showPeek(el);
    };
    // Touch screens keep the page on its own compositor layer (iOS text is greyscale-antialiased either way), so the first
    // frame of a swipe never pays for creating it. Mouse-and-keyboard screens never move the flow, so never promote it.
    const promote = (on: boolean) => { root.style.willChange = slideMode && (on || (!scrolling && touchFirst())) ? "transform" : ""; };
    promote(false);
    /** Slide to `target` (px), then run `done` (the commit). A new touch finishes a running slide at once. */
    const slide = (target: number, done: () => void, quick = false) => {
      finishSlide();
      const from = offset;
      const finish = () => {
        if (commit !== finish) return;
        commit = null;
        setOffset(target);
        for (const anim of anims) anim.cancel();
        anims = [];
        done();
      };
      commit = finish;
      if (reducedMotion() || Math.abs(target - from) < 1) { finish(); return; }
      const remaining = Math.abs(target - from) / Math.max(1, step());
      const duration = Math.round((quick ? 240 : 300) * Math.min(1, Math.max(0.4, remaining)));
      const timing: KeyframeAnimationOptions = { duration, easing: "cubic-bezier(.22,.7,.3,1)", fill: "forwards" };
      anims = [root, ...inkLayers()].map((el) => {
        const k = el === root ? marginFlowScale(root) : 1;
        return el.animate([{ transform: tx(from / k) || "none" }, { transform: tx(target / k) || "none" }], timing);
      });
      if (peek) anims.push(peek.animate([{ transform: `translate3d(${peekDir * step() + from}px,0,0)` }, { transform: `translate3d(${peekDir * step() + target}px,0,0)` }], timing));
      anims[0].onfinish = finish;
      // Safety: a hidden or throttled document may never finish its animation.
      window.setTimeout(finish, duration + 120);
    };
    function finishSlide() { commit?.(); }
    /** Within the window: the next page is already beside this one. */
    const commitWithin = (delta: number, next: number) => () => {
      scroller.scrollLeft = next * step();
      notifyMarginPage(scroller);
      setOffset(0);
      promote(false);
      void live.current.turn(delta);
    };
    /** Across a window boundary: the peek now shows the new page; the frame loads it underneath. */
    const commitCross = (delta: number) => () => {
      peek = null;
      peekDir = 0;
      void live.current.crossTo(delta).finally(() => {
        if (frame.contentDocument !== doc) return; // the new window replaced this document
        setOffset(0);
        promote(false);
      });
    };
    const atBookEnd = (dir: number) => dir > 0
      ? pageRef.current >= pagesRef.current - 1 && chunk.current.index >= chunk.current.count - 1 && spineIndexRef.current >= book.spine.length - 1
      : pageRef.current <= 0 && chunk.current.index === 0 && spineIndexRef.current === 0;
    /** A tap turn on a touch screen slides like a short swipe; keys and clicks elsewhere turn at once. */
    const slideTurn = (delta: number) => {
      if (!slideMode || reducedMotion() || !touchFirst()) { void live.current.turn(delta); return; }
      finishSlide();
      if (frame.contentDocument !== doc) return;
      const next = pageRef.current + delta;
      if (next >= 0 && next < pagesRef.current) {
        promote(true);
        slide(-delta * step(), commitWithin(delta, next), true);
        return;
      }
      if (atBookEnd(delta)) return;
      usePeek(delta);
      if (!peek) { void live.current.crossTo(delta); return; }
      promote(true);
      setOffset(0);
      slide(-delta * step(), commitCross(delta), true);
    };
    // ---- the page curl (touch screens, when chosen) ----
    let curling: { curl: Curl; dir: 1 | -1; within: boolean; next: number; other: HTMLIFrameElement } | null = null;
    let settling: Curl | null = null;
    /** Lift the page for a curl in `dir`; false when the pages it needs are not laid out yet (the slide takes over). */
    const beginCurl = (dir: 1 | -1): boolean => {
      const fx = curlFxRef.current;
      if (!curlOn() || !fx || frame.contentDocument !== doc) return false;
      const next = pageRef.current + dir;
      const within = next >= 0 && next < pagesRef.current;
      if (!within && atBookEnd(dir)) return false;
      const other = live.current.readyPeek(within ? 0 : dir);
      if (!other) return false;
      if (within) showPage(other, next, layout.current.column, layout.current.gap);
      const theme = THEMES[(prefsRef.current as ReadingPrefs).theme];
      // Theme paper (not computed body colour): with grain on, the body is transparent so the tile can show through.
      const paper = theme?.paper || getComputedStyle(doc.documentElement).backgroundColor || "#fff";
      other.style.transform = "";
      other.style.background = paper;
      // Forward: the current page curls away over the next one. Back: the previous page comes back over this one.
      usePeek(0);
      setOffset(0);
      const win = peekWinRef.current;
      if (!win) return false;
      live.current.showPeek(other);
      // The running head and the reading-time footer turn with the page: copies ride on the turning sheet.
      const box = peekClipRef.current!;
      const host = box.closest(".reader") as HTMLElement | null;
      let extra = win.querySelector<HTMLElement>(":scope > .curl-chrome");
      if (!extra) { extra = document.createElement("div"); extra.className = "curl-chrome"; win.appendChild(extra); }
      extra.textContent = "";
      const br = box.getBoundingClientRect();
      for (const el of host ? Array.from(host.querySelectorAll<HTMLElement>(":scope > .running-head, :scope > .reading-time, :scope > .reader-foot")) : []) {
        const r = el.getBoundingClientRect();
        const copy = el.cloneNode(true) as HTMLElement;
        copy.removeAttribute("data-testid");
        // The page number on the sheet underneath is that page's own.
        for (const n of Array.from(copy.querySelectorAll<HTMLElement>("[data-testid]"))) n.removeAttribute("data-testid");
        const num = copy.querySelector<HTMLElement>(".page-label");
        if (num && !article) num.textContent = within ? `Page ${next + 1}` : "";
        copy.style.cssText = `left:${r.left - br.left}px;top:${r.top - br.top}px;width:${r.width}px;height:${r.height}px;right:auto;bottom:auto;transform:none;z-index:auto`;
        extra.appendChild(copy);
      }
      const curl = startCurl({ win, page: other, extra, host, dir, fx, paper, night: Boolean(theme?.night), width: box.clientWidth, height: box.clientHeight });
      curling = { curl, dir, within, next, other };
      return true;
    };
    const endCurl = (turnIt: boolean) => {
      const cur = curling;
      curling = null;
      if (!cur) return;
      settling = cur.curl;
      cur.curl.settle(turnIt, () => {
        settling = null;
        cur.other.style.background = "";
        if (!turnIt) { live.current.showPeek(null); promote(false); return; }
        if (cur.within) {
          commitWithin(cur.dir, cur.next)();
          live.current.showPeek(null);
          return;
        }
        // Across a window: the frame hides and loads the next window under the peek, which stays until it is placed.
        void live.current.crossTo(cur.dir).finally(() => { if (frame.contentDocument === doc) promote(false); });
      });
    };

    const selecting = () => Boolean(doc.getSelection()?.toString().trim());
    // A press that began while a popup or a selection was open only closes it: it never turns the page, opens a link
    // or a kept passage. Page turns come from a swipe, or from a tap when nothing is open.
    let pressHadPopup = false;
    let dismissedAt = -1e9; // when a tap last closed a popup: the same tap's late events must not also act
    doc.addEventListener("pointerdown", (event) => {
      const tocWas = live.current.closeToc(); // a press outside the Contents panel only closes it
      pressHadPopup = live.current.hasSelection() || selecting() || tocWas;
      live.current.touched();
      // A real new press on the page can dismiss again; leftover clicks have no new pointerdown.
      if (event.pointerType === "touch" || event.pointerType === "pen") ignoreIframeClick = false;
      if (event.pointerType !== "touch" || !event.isPrimary) return;
      finishSlide();
      settling?.finishNow();
      if (frame.contentDocument !== doc) return;
      if (!scrolling && slideMode) promote(true); // ready on the compositor before the first move
      touchStart = { x: event.clientX, y: event.clientY, t: performance.now(), id: event.pointerId, swiping: false, samples: [[event.clientX, performance.now()]], tried: false, h: doc.documentElement.clientHeight || 1, swipeAt: 0, dir: 1, dx: 0, fy: 0.5 };
      // A curl needs its neighbour pages laid out: ask for them now (right after a chapter change nothing is idle yet).
      if (curlOn() && !pressHadPopup) void live.current.warmPeeks();
    });
    doc.addEventListener("pointermove", (event) => {
      const start = touchStart;
      if (!start || event.pointerId !== start.id || scrolling) return;
      live.current.touched();
      // A sheet is open over the page: the page stays put (a tap outside still closes the sheet).
      if (isScrollLocked()) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (!start.swiping) {
        // Decide once: a clear horizontal drag, not a held finger (selection) and no live selection.
        // (A press held about as long as iOS's long-press, or one that has become a selection, is never a page turn.)
        if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.2 || selecting() || performance.now() - start.t > HOLD_MS) return;
        start.swiping = true;
        start.swipeAt = performance.now();
        start.dir = dx < 0 ? 1 : -1; // like the curl, the first move sets the direction; the other way does nothing
        if (live.current.hasSelection()) live.current.closeSelection();
      }
      event.preventDefault();
      start.samples.push([event.clientX, performance.now()]);
      if (start.samples.length > 6) start.samples.shift();
      const page = pageRef.current;
      const dir = start.dir;
      // Same for both turn styles: a drag back past where it began leaves the page at rest (the curl does the same).
      const dragX = dir > 0 ? Math.min(0, dx) : Math.max(0, dx);
      start.dx = dx;
      start.fy = event.clientY / start.h;
      // The paper curl: the direction is set by the first move; the page follows the finger until it is let go.
      if (curling) { curling.curl.move(dx, event.clientY / start.h); return; }
      if (!start.tried) {
        if (beginCurl(dir)) { start.tried = true; curling!.curl.move(dx, event.clientY / start.h); return; }
        // The chosen turn is a curl but its pages are still being laid out (a swipe right after a chapter change):
        // hold the page for a moment rather than switching to the slide; the curl takes over the instant they are ready.
        if (curlOn() && !atBookEnd(dir) && performance.now() - start.swipeAt < CURL_WAIT_MS) {
          // The curl starts the moment its pages are ready, even if the finger has stopped moving.
          void live.current.warmPeeks().then(() => {
            if (touchStart !== start || curling || start.tried || !start.swiping) return;
            if (beginCurl(start.dir)) { start.tried = true; curling!.curl.move(start.dx, start.fy); }
          });
          return;
        }
        start.tried = true;
      }
      // Past the first or last page of the window the next window's page (laid out ahead) comes in with the finger;
      // without one ready, or at either end of the book, the page resists.
      const edge = (dir > 0 && page >= pagesRef.current - 1) || (dir < 0 && page <= 0);
      if (edge && !atBookEnd(dir)) usePeek(dir);
      else usePeek(0);
      const follow = !edge || peek ? dragX : dragX * (atBookEnd(dir) ? 0.12 : 0.3);
      setOffset(follow);
    }, { passive: false });
    // iOS: no touchmove in a book may scroll anything (the first one decides). A live selection's handles still move.
    doc.addEventListener("touchmove", (event) => {
      if (scrolling) return; // articles still scroll vertically
      if (selecting() && !touchStart?.swiping) return;
      if (slideMode) { if (event.cancelable) event.preventDefault(); return; }
      // Devices not yet on the slide paging: once this is a page swipe, or a clearly vertical drag, keep the document still.
      if (touchStart?.swiping) { event.preventDefault(); return; }
      if (touchStart && event.touches.length === 1) {
        const dy = Math.abs(event.touches[0].clientY - touchStart.y);
        const dx = Math.abs(event.touches[0].clientX - touchStart.x);
        if (dy > 6 && dy >= dx) event.preventDefault();
      }
    }, { passive: false });
    doc.addEventListener("pointerup", (event) => {
      const start = touchStart;
      touchStart = null;
      if (!start || event.pointerId !== start.id) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      const held = performance.now() - start.t;
      if (start.swiping) {
        tapHandled = performance.now();
        const [x0, t0] = start.samples[0];
        const velocity = (event.clientX - x0) / Math.max(1, performance.now() - t0);
        const sameWay = (dx < 0 ? 1 : -1) === start.dir;
        const far = sameWay && (Math.abs(dx) > width() * 0.22 || (Math.abs(velocity) > 0.35 && Math.abs(dx) > 24));
        if (!curling && !start.tried && curlOn() && beginCurl(start.dir)) curling!.curl.move(dx, event.clientY / start.h);
        if (curling) { endCurl(far && start.dir === curling.dir); return; }
        settle(far ? start.dir : 0);
        return;
      }
      if (!commit) promote(false);
      if (selecting()) return;
      if (Math.hypot(dx, dy) < 10 && held < 400) {
        tapHandled = performance.now();
        tapAt(event.clientX, event.clientY, true, true);
      }
    });
    /** A swipe let go: turn by `delta` (sliding the rest of the way), or spring back when 0. */
    function settle(delta: number) {
        const next = pageRef.current + delta;
        if (delta && next >= 0 && next < pagesRef.current) {
          // Within the window: finish the slide, then commit the turn (no jump).
          usePeek(0);
          slide(-delta * step(), commitWithin(delta, next));
        } else if (delta && peek && peekDir === delta) {
          // Across a boundary with the next page already laid out: it slides fully in, and stays while the frame loads.
          slide(-delta * step(), commitCross(delta));
        } else if (delta && !atBookEnd(delta) && !slideMode) {
          // Devices not yet on the slide paging: spring back, then open the next window (as before).
          slide(0, () => { usePeek(0); promote(false); void live.current.turn(delta); });
        } else if (delta && !atBookEnd(delta)) {
          // No peek ready (settings just changed): the page slides away and the next window fades in.
          usePeek(0);
          slide(-delta * step(), commitCross(delta), true);
        } else {
          slide(0, () => { usePeek(0); promote(false); });
        }
    }
    // Laptops: a two-finger trackpad swipe moves the page with the fingers and settles like a touch swipe. Nothing in
    // a book scrolls vertically (a mouse wheel or a vertical trackpad scroll does nothing; pinch-zoom is left alone).
    let wheelDx = 0;
    let wheelOn = false;
    let wheelSpent = false; // this gesture already turned: its momentum is ignored until the trackpad goes quiet
    let wheelSamples: [number, number][] = [];
    let wheelQuiet = 0;
    const wheelEnd = () => {
      const on = wheelOn && !wheelSpent;
      const dx = wheelDx;
      const samples = wheelSamples;
      wheelOn = false;
      wheelSpent = false;
      wheelDx = 0;
      wheelSamples = [];
      if (!on) return;
      const [x0, t0] = samples[0] || [0, performance.now()];
      const [x1, t1] = samples[samples.length - 1] || [0, performance.now()];
      const velocity = (x1 - x0) / Math.max(1, t1 - t0);
      const far = Math.abs(dx) > width() * 0.12 || (Math.abs(velocity) > 0.5 && Math.abs(dx) > 24);
      settle(far ? (dx < 0 ? 1 : -1) : 0);
    };
    if (!scrolling) doc.addEventListener("wheel", (event) => {
      if (event.ctrlKey) return; // pinch-zoom
      event.preventDefault();
      if (isScrollLocked() || frame.contentDocument !== doc) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? width() : 1;
      const dx = event.deltaX * unit;
      const dy = event.deltaY * unit;
      window.clearTimeout(wheelQuiet);
      wheelQuiet = window.setTimeout(wheelEnd, 140);
      if (wheelSpent) return;
      if (!wheelOn) {
        // Decide once: a clearly horizontal push, not a vertical scroll.
        if (Math.abs(dx) < 2 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
        finishSlide();
        if (live.current.hasSelection()) live.current.closeSelection();
        live.current.touched();
        wheelOn = true;
        wheelDx = 0;
        promote(true);
      }
      wheelDx = Math.max(-step(), Math.min(step(), wheelDx - dx));
      wheelSamples.push([wheelDx, performance.now()]);
      if (wheelSamples.length > 6) wheelSamples.shift();
      const page = pageRef.current;
      const dir = wheelDx < 0 ? 1 : -1;
      const edge = (dir > 0 && page >= pagesRef.current - 1) || (dir < 0 && page <= 0);
      if (edge && !atBookEnd(dir)) usePeek(dir);
      else usePeek(0);
      setOffset(!edge || peek ? wheelDx : wheelDx * (atBookEnd(dir) ? 0.12 : 0.3));
      // Far enough: turn now (the rest of this push and its momentum are spent).
      if (Math.abs(wheelDx) > width() * 0.35 && !atBookEnd(dir)) {
        wheelSpent = true;
        settle(dir);
      }
    }, { passive: false });
    doc.addEventListener("pointercancel", () => {
      const start = touchStart;
      touchStart = null;
      if (curling) { endCurl(false); return; }
      if (start?.swiping) slide(0, () => { usePeek(0); promote(false); });
      else if (!commit) promote(false);
    });
    onPalmCancel(doc, (ids) => {
      const start = touchStart;
      if (start && ids.includes(start.id)) {
        touchStart = null;
        if (curling) endCurl(false);
        else if (start.swiping) settle(0);
        else if (!commit) promote(false);
      }
      if (ids.length) {
        for (const id of ids) downIds.delete(id);
        tapHandled = performance.now();
      }
    });
    /** `touch`: a finger (or Pencil) tap. On touch screens only a swipe turns the page; a tap shows or hides the bar. */
    const tapAt = (x: number, y: number, pressed = false, touch = false) => {
      // iOS can deliver a touch over a position:fixed popover to the iframe underneath.
      if (live.current.overPop(x, y)) return;
      if (selecting()) return; // a fresh selection (a drag that just ended) is not a tap
      if (live.current.hasSelection()) {
        // A leftover click after a pop button (answer X) must not dismiss the chips; a real new press always does.
        if (!pressed && (ignoreIframeClick || performance.now() < ignoreOutsideUntil)) return;
        last = "";
        live.current.closeSelection();
        dismissedAt = performance.now();
        return;
      }
      // The popup was open when this press began (or closed a moment ago): the tap was spent closing it.
      if (pressHadPopup || performance.now() - dismissedAt < 350) return;
      // A link is followed inside the reader, wherever on the page it sits (even in a page-turn zone).
      const link = linkOf(doc.elementFromPoint(x, y));
      if (link) {
        linkHandled = performance.now();
        live.current.follow(link.href, link.label);
        return;
      }
      const hit = highlightAt(doc, root, x, y);
      if (hit) {
        live.current.openKept(hit.item, hit.rects);
        return;
      }
      if (questionAt(doc, root, x, y)) {
        setQuestionsOpen(true);
        return;
      }
      // A figure opens to be drawn on; the screen's outer edges still turn the page.
      const pic = figureAt(doc, x, y);
      if (pic && (scrolling || (x >= width() * 0.12 && x <= width() * 0.88))) {
        live.current.openFigure(pic);
        return;
      }
      // Articles scroll; a tap anywhere only brings the bar back (or sends it away).
      const tapTurns = !(touch && swipeOnly());
      if (!scrolling && tapTurns && x < width() * 0.28) slideTurn(-1);
      else if (!scrolling && tapTurns && x > width() * 0.72) slideTurn(1);
      else live.current.toggleChrome();
    };
    // Nothing in a book navigates, downloads or opens a window by itself: every link click is taken here
    // and handed to the reader, which keeps internal links inside the book and opens web links in a new tab.
    let linkHandled = -1e9;
    doc.addEventListener("click", (event) => {
      const link = linkOf(event.target);
      if (!link) return;
      event.preventDefault();
      event.stopPropagation();
      if ((tapHandled > 0 && performance.now() - tapHandled < 600) || performance.now() - linkHandled < 600 || selecting()) return;
      linkHandled = performance.now();
      live.current.follow(link.href, link.label);
    }, true);
    for (const type of ["auxclick", "contextmenu", "dragstart", "submit", "mousedown"] as const) {
      doc.addEventListener(type, (event) => {
        if (type === "mousedown" && !(event as MouseEvent).button) return;
        if (type === "submit" || linkOf(event.target)) event.preventDefault();
      }, true);
    }
    doc.addEventListener("click", (event) => {
      if (performance.now() - tapHandled < 600) return;
      const mouse = event.detail > 0 && performance.now() - lastMouseDown < 1500;
      // A click on a touch-first screen without a real mouse press is a finger's (or the Pencil's): it never turns.
      tapAt(event.clientX, event.clientY, mouse, touchFirst() && !mouse);
    });
    // A real mouse press in this page (a touch's compatibility mousedown/click is not one: it can land here after a pop
    // button shrank the pop, and must not close it).
    let lastMouseDown = -1e9;
    doc.addEventListener("pointerdown", (event) => { if (event.pointerType === "mouse") lastMouseDown = performance.now(); }, true);
    // Keys pressed while the page has focus (after selecting) reach the reader's shortcuts.
    doc.addEventListener("keydown", (event) => {
      const copy = new KeyboardEvent("keydown", { key: event.key, code: event.code, shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey, bubbles: true, cancelable: true });
      window.dispatchEvent(copy);
      if (copy.defaultPrevented) event.preventDefault();
    });
    // Articles: reading position, progress and the bar follow the scroll.
    if (scrolling) {
      let lastTop = scroller.scrollTop;
      let frameRequest = 0;
      scroller.addEventListener("scroll", () => {
        cancelAnimationFrame(frameRequest);
        frameRequest = requestAnimationFrame(() => {
          const top = scroller.scrollTop;
          live.current.scrolled(top, top - lastTop);
          lastTop = top;
        });
      }, { passive: true });
    }
    // Apple Pencil on or beside a kept passage starts a handwritten note there.
    // Fingers are untouched: they still select, tap and turn pages.
    doc.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "pen" || isIPhone()) return;
      if (marginOnRef.current) return;
      notePen();
      // The Pencil on a figure opens it to draw on.
      const pic = figureAt(doc, event.clientX, event.clientY);
      if (pic && !live.current.hasSelection()) {
        event.preventDefault();
        doc.getSelection()?.removeAllRanges();
        tapHandled = performance.now();
        live.current.openFigure(pic);
        return;
      }
      const near = highlightNear(doc, root, event.clientX, event.clientY);
      if (!near) return;
      event.preventDefault();
      doc.getSelection()?.removeAllRanges();
      const box = frame.getBoundingClientRect();
      tapHandled = performance.now();
      live.current.startInk(near.item, { left: box.left + near.rect.left, top: box.top + near.rect.top }, { x: box.left + event.clientX, y: box.top + event.clientY, pressure: event.pressure || 0.5, pointerId: event.pointerId });
    });
  }

  /** A queued/answered question's passage under a point (frame coordinates). */
  function questionAt(doc: Document, root: HTMLElement, x: number, y: number): boolean {
    const base = chunk.current.textStart;
    for (const item of questionsRef.current) {
      if (item.spineIndex !== spineIndexRef.current) continue;
      const range = rangeFromOffsets(root, item.start - base, item.end - base);
      if (!range) continue;
      if ([...range.getClientRects()].some((rect) => rect.width > 1 && x >= rect.left && x <= rect.right && y >= rect.top - 2 && y <= rect.bottom + 4)) return true;
    }
    void doc;
    return false;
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
    if (isIPad() && !isIPhone()) {
      window.clearTimeout(noteTimer.current);
      setNoteOpen(false);
    }
    setSaved(item);
    setKeptMode("menu");
    setNoteDraft(item.note || "");
    const next = {
      text: item.text,
      start: item.start,
      end: item.end,
      left: box.left + Math.min(...rects.map((rect) => rect.left)),
      right: box.left + Math.max(...rects.map((rect) => rect.right)),
      top: box.top + Math.min(...rects.map((rect) => rect.top)),
      bottom: box.top + Math.max(...rects.map((rect) => rect.bottom)),
    };
    rememberSelRect(next);
    setSelection(next);
  }

  /** Apple Pencil on a kept passage opens that passage's note card; writing happens only inside the card. */
  function startInk(item: Highlight, anchor: { left: number; top: number }, seed?: InkTarget["seed"], mode: InkTarget["mode"] = "page") {
    if (isIPhone()) return;
    const frame = frameRef.current;
    if (!frame) return;
    const pending = noteLive.current;
    if (pending.saved && pending.draft.trim() !== (pending.saved.note || "")) {
      void saveReaderComment(pending.saved.id, pending.draft);
    }
    const current = highlightsRef.current.find((h) => h.id === item.id) || item;
    const same = savedRef.current?.id === current.id;
    askToken.current++;
    setAsk(null);
    frame.contentDocument?.getSelection()?.removeAllRanges();
    (document.activeElement as HTMLElement | null)?.blur?.();
    setSaved(current);
    setKeptMode("open");
    const draft = same && pending.saved?.id === current.id ? pending.draft : current.note || "";
    setNoteDraft(draft);
    noteLive.current = { saved: current, draft };
    focusComment.current = false;
    window.clearTimeout(noteTimer.current);
    noteCardRequested.current = current.id;
    setNoteOpen(true);
    setSelHeld(false);
    const next = { text: current.text, start: current.start, end: current.end, left: anchor.left, right: anchor.left + 1, top: anchor.top, bottom: anchor.top + 1 };
    rememberSelRect(next);
    setSelection(next);
  }

  function dismissToast() {
    window.clearTimeout(toastTimer.current);
    setToast(null);
  }

  function showToast(text: string, undo?: () => void, duration?: number) {
    window.clearTimeout(toastTimer.current);
    const id = Date.now();
    setToast({ id, text, undo });
    toastTimer.current = window.setTimeout(() => setToast((prev) => (prev?.id === id ? null : prev)), duration ?? (undo ? 6500 : 5000));
  }

  /** Take a kept passage off the page immediately, then persist the tombstone. Undo puts it back. */
  function removeKept(item: Highlight, undoText = "Highlight deleted") {
    const rows = highlightsRef.current.filter((row) => row.id !== item.id);
    highlightsRef.current = rows;
    setHighlights(rows);
    closeSelection();
    // Repaint immediately; do not bump layoutVersion (that reflows the whole chapter and feels laggy).
    repaint(frameRef.current, spineIndexRef.current, rows);
    showToast(undoText, () => restoreKept(item));
    void deleteHighlight(item.id, { silent: true });
  }

  /** Undo Save to Vault, keeping anything written since the highlight was saved in the Bin. */
  async function undoSavedHighlight(item: Highlight) {
    const id = item.id;
    if (undoingSave.current.has(id) || !highlightsRef.current.some((row) => row.id === id)) return;
    const busy = () => hasPendingDictation(id) || (recTarget.current === id && ["asking", "recording"].includes(recState.current));
    const keepForRecording = () => showToast("Highlight kept: a recording or dictation is still in progress", () => void undoSavedHighlight(item), 10000);
    if (busy()) { keepForRecording(); return; }
    undoingSave.current.add(id);
    try {
      let wrote = false;
      let stored: Highlight | undefined;
      for (let attempt = 0; ; attempt++) {
        const flush: NoteInkFlush = { id, promises: [], hasInk: false };
        window.dispatchEvent(new CustomEvent(FLUSH_NOTE_INK, { detail: flush }));
        wrote ||= flush.hasInk;
        await Promise.all(flush.promises);
        stored = await getHighlight(id);
        if (!stored) return;
        const pending = noteLive.current;
        if (pending.saved?.id === id && pending.draft.trim() !== (stored.note || "")) {
          if (pending.draft.trim()) wrote = true;
          await saveReaderComment(id, pending.draft);
          stored = await getHighlight(id);
          if (!stored) return;
        }
        const after = noteLive.current;
        if (after.saved?.id !== id || after.draft.trim() === (stored.note || "")) break;
        if (attempt >= 2) throw new Error("The comment is still changing.");
      }
      if (busy()) { keepForRecording(); return; }
      const content = (row?: Highlight) => Boolean(row && (
        row.note?.trim() || row.ink?.strokes.length || row.ink?.text?.trim() ||
        row.noteInk?.some((block) => block.strokes.length > 0 || block.text?.trim()) ||
        row.voice || row.aiClips?.length || row.noteHistory?.length
      ));
      wrote ||= content(stored) || hasPendingNoteInk(id) || content(highlightsRef.current.find((row) => row.id === id));

      const rows = highlightsRef.current.filter((row) => row.id !== id);
      highlightsRef.current = rows;
      setHighlights(rows);
      if (savedRef.current?.id === id || noteLive.current.saved?.id === id) {
        const active = document.activeElement as HTMLElement | null;
        if (active && popRef.current?.contains(active)) active.blur();
        noteLive.current = { saved: null, draft: "" };
        live.current.closeSelection();
      }
      window.clearTimeout(noteTimer.current);
      repaint(frameRef.current, spineIndexRef.current, rows);
      try {
        await deleteHighlight(id, { silent: true });
      } catch (error) {
        const kept = (await getHighlightRaw(id)) || stored;
        if (!kept.deleted) {
          const restored = [...highlightsRef.current.filter((row) => row.id !== id), kept];
          highlightsRef.current = restored;
          setHighlights(restored);
          repaint(frameRef.current, spineIndexRef.current, restored);
        }
        throw error;
      }
      wrote ||= content(await getHighlightRaw(id)) || hasPendingNoteInk(id);
      const restore = async () => {
        dismissToast();
        try {
          const back = await restoreHighlight(id);
          if (!back) return;
          const restored = [...highlightsRef.current.filter((row) => row.id !== id), back];
          highlightsRef.current = restored;
          setHighlights(restored);
          repaint(frameRef.current, spineIndexRef.current, restored);
          if (back.noteInk?.some((block) => !block.transcribed)) void closeNoteInk(id);
        } catch {
          showToast("Couldn't restore the highlight. It is still in the Bin.");
        }
      };
      showToast(wrote ? "Removed from Vault — your writing is in the Bin" : "Removed from Vault", () => void restore(), wrote ? 10000 : undefined);
    } catch {
      showToast("Couldn't undo saving. Your highlight and writing are kept.");
    } finally {
      undoingSave.current.delete(id);
    }
  }

  function restoreKept(item: Highlight) {
    dismissToast();
    const back = { ...item, deleted: false, updatedAt: Date.now() };
    const rows = [...highlightsRef.current.filter((row) => row.id !== item.id), back];
    highlightsRef.current = rows;
    setHighlights(rows);
    repaint(frameRef.current, spineIndexRef.current, rows);
    void putHighlight(back);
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
    const next = await mutateHighlight(id, (latest) => ({ ...latest, ...patch, updatedAt: Date.now() }));
    if (!next) return;
    const rows = highlightsRef.current.map((item) => (item.id === id ? next : item));
    highlightsRef.current = rows;
    setHighlights(rows);
    setSaved((prev) => (prev?.id === id ? next : prev));
  }

  function closeSelection() {
    // A comment typed but not yet saved is kept, never lost to a tap elsewhere.
    const pending = noteLive.current;
    if (pending.saved && highlightsRef.current.some((item) => item.id === pending.saved!.id) && pending.draft.trim() !== (pending.saved.note || "")) {
      void saveReaderComment(pending.saved.id, pending.draft);
      setHighlights(highlightsRef.current);
    }
    setNoteOpen(false);
    askToken.current++;
    setSelection(null);
    setAsk((prev) => (prev?.origin === "chip" ? null : prev));
    setSaved(null);
    setNoteDraft("");
    rememberSelRect(null);
    const frame = frameRef.current;
    frame?.contentDocument?.getSelection()?.removeAllRanges();
    if (frame) paintSelection(frame, null);
  }

  async function turn(delta: number) {
    const frame = frameRef.current;
    if (!frame || !ready) return;
    if (selectionRef.current) closeSelection();
    setChrome(false);
    if (article) {
      // Articles scroll: keys and the space bar move most of a screen, keeping a line of overlap.
      const scroller = frame.contentDocument?.getElementById("scroller");
      scroller?.scrollBy({ top: delta * Math.max(80, scroller.clientHeight - 64), behavior: "smooth" });
      return;
    }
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
    pageRef.current = next;
    setPage(next);
    anchorRef.current = startTurnAnchor(next);
    const saved = readingPosition(next, pages);
    void remember(spineIndex, saved.offset, chapterTitle, layout.current.chars, { textOffset: saved.textOffset });
    window.__vellumPerf = { ...(window.__vellumPerf || {}), turnMs: Math.round(performance.now() - started) };
  }

  async function remember(index: number, offset: number, title: string, chars: number, how: { auto?: boolean; fraction?: number; event?: JumpEvent; textOffset?: number } = {}) {
    const before = book.spine.slice(0, index).reduce((sum, item) => sum + item.chars, 0);
    const total = book.spine.reduce((sum, item) => sum + item.chars, 0) || 1;
    const progress = how.fraction ?? bookFraction(before, chars, offset, total);
    const last = placeRef.current.locator;
    if (how.auto && !moved.current) return; // keep showing the synced place until the reader moves
    if (visit.current) {
      // After a highlight jump the saved place is left alone until he reads on to it (or past it), or picks "Continue here".
      const event: JumpEvent = how.event ?? (placingJump.current ? "jump" : how.auto ? "jump" : "move");
      if (!jumpMaySave(event, visit.current.progress, progress)) return;
      endVisit();
    }
    if (last && last.spineIndex === index && last.charOffset === offset && last.textOffset === how.textOffset && Math.abs(placeRef.current.progress - progress) < 0.0005) return;
    if (!how.auto) moved.current = true;
    // Reading on from a book you marked unread puts it back under Reading.
    const resume = book.read === false && Math.abs(progress - book.progress) > 0.001 ? { read: undefined } : {};
    const locator: Locator = { spineIndex: index, charOffset: offset, chapterTitle: title, at: Date.now(), device: deviceName(), deviceId: deviceId(), ...(how.textOffset !== undefined ? { textOffset: how.textOffset } : {}) };
    placeRef.current = { locator, progress };
    setPercent(progress);
    setElsewhere(null);
    const next = { ...book, progress, locator, ...resume };
    onBook(next);
    await patchBook(book.id, { progress, locator, ...resume });
  }

  function endVisit() {
    visit.current = null;
    setVisitBack(null);
  }

  /** Remember the real place before showing a highlight, so the jump cannot overwrite it. */
  function beginVisit() {
    if (!visit.current) {
      visit.current = { locator: placeRef.current.locator ?? book.locator, progress: placeRef.current.progress };
      setVisitBack(visit.current.progress);
    }
  }

  /** The "Back to 80%" pill: return to the place saved before the jump. Nothing is written. */
  async function backFromVisit() {
    const held = visit.current;
    if (!held) return;
    endVisit();
    placingJump.current = true;
    try {
      await showChapter(held.locator?.spineIndex ?? 0, held.locator?.charOffset ?? 0, performance.now(), settings, held.locator ? exactLocatorText(held.locator) : undefined);
    } finally {
      placingJump.current = false;
    }
  }

  /** "Continue here": make the place on screen the saved reading position. */
  function continueHere() {
    if (!visit.current) return;
    const saved = readingPosition(pageRef.current, pagesRef.current);
    void remember(spineIndexRef.current, saved.offset, chapterTitle, layout.current.chars, { event: "continue", textOffset: saved.textOffset });
    endVisit();
  }

  function agoLabel(at?: number): string {
    if (!at) return "";
    const minutes = Math.round((Date.now() - at) / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} h ago`;
    return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  }

  /** Go to the place another device saved (the "Continue" button). */
  async function continueThere() {
    const there = elsewhere;
    if (!there) return;
    setElsewhere(null);
    dismissedAt.current = there.locator.at || Date.now();
    placeRef.current = { locator: there.locator, progress: there.progress };
    setPercent(there.progress);
    onBook({ ...book, progress: there.progress, locator: there.locator });
    moved.current = false;
    await showChapter(there.locator.spineIndex, there.locator.charOffset, performance.now(), settings, exactLocatorText(there.locator));
  }

  function stayHere() {
    dismissedAt.current = elsewhere?.locator.at || Date.now();
    setElsewhere(null);
  }

  /** Open the chapter that holds a kept passage, turn to its page, and flash it. */
  async function jumpTo(item: Highlight, started = performance.now()) {
    beginVisit();
    placingJump.current = true;
    try {
      await placeHighlight(item, started);
    } finally {
      placingJump.current = false;
    }
  }

  async function placeHighlight(item: Highlight, started = performance.now()) {
    const parts = await chapterParts(item.spineIndex);
    const found = item.marginPage ? { start: item.marginPage.anchor, end: item.marginPage.anchor }
      : locateQuote(parts.fullText, item) || { start: item.start, end: item.end };
    await showChapter(item.spineIndex, 0, started, settings, found.start);
    const frame = frameRef.current;
    const root = frame?.contentDocument?.getElementById("flow");
    if (!frame || !root) return;
    const base = chunk.current.textStart;
    // A page anchor is a single point; use the first character there to find its page.
    const pageAnchor = Boolean(item.marginPage);
    const endOffset = pageAnchor ? Math.min(root.textContent?.length || 0, found.start - base + 1) : found.end - base;
    const range = rangeFromOffsets(root, found.start - base, endOffset);
    if (!range) return;
    const measured = layoutFrame(frame);
    layout.current = { ...layout.current, column: measured.column, gap: measured.gap };
    const target = pageOfRange(frame, range, measured.column, measured.gap, measured.pages);
    showPage(frame, target, measured.column, measured.gap);
    if (!article) anchorRef.current = { spine: item.spineIndex, chunk: chunk.current.index, offset: found.start - base, page: target };
    setPages(measured.pages);
    setPage(target);
    if (!pageAnchor) flash(frame, range, item.id, target);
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
    if (/\s/.test(word)) return null;
    if (kind === "synonyms") {
      const list = await synonymsFor(word);
      return list.length ? list.join(", ") : null;
    }
    if (kind === "meaning") {
      const entry = await lookup(word);
      if (!entry) return null;
      const senses = entry.senses?.length ? entry.senses : [[entry.p || "", entry.d] as [string, string]];
      return senses.map(([pos, d], i) => (senses.length > 1 ? (i + 1) + ". " : "") + (pos ? pos + " · " : "") + d).join("\n");
    }
    return null;
  }

  function questionAction(kind: Intent, label: string): QuestionAction {
    if (label === "Who is this?") return "who_is_this";
    if (kind === "example") return "example";
    if (kind === "learn") return "learn_more";
    if (kind === "freeform") return "ask";
    if (kind === "meaning" || kind === "synonyms") return kind;
    return "explain";
  }

  /** Offline (or the network failed): keep the question, mark the passage with a dotted underline, and say so briefly. */
  function readerHighlightNote(): string | undefined {
    const note = noteDraft.trim() || saved?.note?.trim() || "";
    return note || undefined;
  }

  async function queueQuestion(kind: Intent, label: string, text: string, freeform?: string, pageLevel = false) {
    const parts = await chapterParts(spineIndex).catch(() => null);
    let sel = selectionRef.current as { start: number; end: number; text: string } | null;
    if (!sel && !pageLevel) return;
    if (!sel) {
      // A question about the whole page: anchor it to the text of the page being read.
      const here = parts?.chunks.find((entry) => entry.textStart === chunk.current.textStart);
      const length = here?.textLength || 0;
      const start = chunk.current.textStart;
      const end = Math.min(parts?.fullText.length ?? start + length, start + length) || start + 1;
      sel = { start, end, text: (parts?.fullText.slice(start, end) || "").replace(/\s+/g, " ").trim().slice(0, 600) || chapterTitle };
    }
    const context = parts && !pageLevel ? quoteContext(parts.fullText, sel.start, sel.end) : { prefix: "", suffix: "" };
    const action = questionAction(kind, label);
    const item: AiQuestion = {
      id: crypto.randomUUID(),
      itemId: book.id,
      itemTitle: book.title,
      itemAuthor: book.author,
      sourceKind: article ? "article" : "book",
      url: book.url,
      spineIndex,
      start: sel.start,
      end: sel.end,
      chapterTitle,
      href: book.spine[spineIndex]?.href,
      prefix: context.prefix,
      suffix: context.suffix,
      cfi: cfiFor(spineIndex, sel.start, sel.end),
      passage: pageLevel ? sel.text : text || sel.text,
      action,
      question: action === "who_is_this" ? "Who is this?" : label,
      prompt: freeform,
      intent: kind,
      note: readerHighlightNote(),
      status: "queued",
      createdAt: Date.now(),
    };
    await putQuestion(item);
    if (!pageLevel) closeSelection();
    window.clearTimeout(toastTimer.current);
    const id = Date.now();
    setToast({ id, text: "Queued · will answer when online" });
    toastTimer.current = window.setTimeout(() => setToast((prev) => (prev?.id === id ? null : prev)), 2500);
  }

  async function runAsk(origin: Ask["origin"], kind: Intent, label: string, text: string, freeform?: string, allowLater = false) {
    const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    if (origin === "panel" && isOffline) {
      await queueQuestion(kind, freeform || label, "", freeform, true);
      setAsk(null);
      return;
    }
    if (origin === "chip" && isOffline && kind !== "meaning" && kind !== "synonyms") {
      await queueQuestion(kind, label, text, freeform);
      return;
    }
    const token = ++askToken.current;
    const live = () => token === askToken.current;
    const tapped = performance.now();
    let visibleMs: number | undefined;
    let firstAiMs: number | undefined;
    let needsLater = false;
    setAsk({ origin, intent: kind, label, answer: "", streaming: true, error: "", later: allowLater || undefined, text, freeform });
    setNotice("");
    let dictionary: string | undefined;
    if (kind === "meaning" || kind === "synonyms") {
      const local = await answerLocal(kind, text);
      if (!live()) return;
      // Synonyms stay offline. Meaning shows the dictionary at once, then streams the nuance in this passage.
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      if (offline && (local || kind === "synonyms" || kind === "meaning")) {
        // No connection: the built-in dictionary answers at once. A multi-word phrase is not a dictionary word.
        if (local) setAsk({ origin, intent: kind, label, answer: local, streaming: false, error: "", offline: true, text, freeform });
        else if (kind === "meaning" && /\s/.test(text.trim())) setAsk({ origin, intent: kind, label, answer: "", streaming: false, error: "You're offline. Meaning here needs a connection.", text, freeform });
        else if (origin === "chip" && selectionRef.current) await queueQuestion(kind, label, text, freeform);
        else setAsk({ origin, intent: kind, label, answer: "", streaming: false, error: "Not in the offline dictionary — try again when online.", text, freeform });
        return;
      }
      if (local && (kind === "synonyms" || aiReady === false || DEMO)) {
        setAsk({ origin, intent: kind, label, answer: local, streaming: false, error: "", text, freeform });
        return;
      }
      if (local) {
        dictionary = local;
        visibleMs = Math.round(performance.now() - tapped);
        setAsk({ origin, intent: kind, label, answer: "", local, streaming: true, error: "", text, freeform });
      }
    }
    if (aiReady === false) {
      setAsk({ origin, intent: kind, label, answer: "", streaming: false, error: "AI not configured.", text, freeform });
      return;
    }
    const sel = selectionRef.current;
    const key = sel ? `${spineIndex}:${sel.start}:${sel.end}` : "";
    const ready = !allowLater && origin === "chip" && sel && prepared.current?.key === key ? prepared.current.context : buildContext(origin === "chip" ? sel : null, allowLater);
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
        ...(readerHighlightNote() ? { note: readerHighlightNote() } : {}),
        allowLater,
      }, (delta) => {
        if (firstAiMs === undefined) firstAiMs = Math.round(performance.now() - tapped);
        if (visibleMs === undefined) visibleMs = firstAiMs;
        if (live()) setAsk((prev) => (prev ? { ...prev, answer: prev.answer + delta } : prev));
      }, (done) => {
        if (done.needsLater) needsLater = true;
        const tokens = done.inputTokens || done.estimatedTokens || 0;
        window.__vellumTokens = [...(window.__vellumTokens || []), {
          kind: `tap:${kind}`, tokens, outputTokens: done.outputTokens, thoughtTokens: done.thoughtTokens, firstTokenMs: done.firstTokenMs, totalMs: done.totalMs, cached: done.cached,
          model: done.model, uiVisibleMs: visibleMs, uiFirstAiMs: firstAiMs, uiTotalMs: Math.round(performance.now() - tapped),
        }];
      });
      if (live()) setAsk((prev) => (prev ? { ...prev, streaming: false, needsLater: needsLater || undefined, answer: needsLater ? "" : prev.answer } : prev));
    } catch (error) {
      const message = error instanceof Error ? error.message : "The companion could not answer.";
      const networkFail = error instanceof TypeError || (typeof navigator !== "undefined" && navigator.onLine === false);
      if (origin === "panel" && networkFail && live()) {
        void queueQuestion(kind, freeform || label, "", freeform, true);
        setAsk(null);
        return;
      }
      if (origin === "chip" && networkFail && selectionRef.current && !(kind === "meaning" || kind === "synonyms") && live()) {
        void queueQuestion(kind, label, text, freeform);
        return;
      }
      if (origin === "chip" && networkFail && selectionRef.current && (kind === "meaning" || kind === "synonyms") && live()) {
        const local = await answerLocal(kind, text).catch(() => null);
        if (!local) { void queueQuestion(kind, label, text, freeform); return; }
      }
      if (live()) setAsk((prev) => {
        if (!prev) return prev;
        // The network failed: keep the dictionary definition that is already shown, or say the word is not in it.
        if (prev.local) return { ...prev, streaming: false, error: "", answer: "", offline: true };
        if ((kind === "meaning" || kind === "synonyms") && typeof navigator !== "undefined" && navigator.onLine === false) return { ...prev, streaming: false, error: "Not in the offline dictionary — try again when online." };
        return { ...prev, streaming: false, error: message };
      });
    }
    // Make the next tap richer without making this one wait.
    void backfillSummaries(book, spineIndex, async (index) => (await chapterParts(index)).fullText);
  }

  async function saveToVault() {
    const sel = selectionRef.current;
    if (!sel) return;
    const parts = await chapterParts(spineIndex).catch(() => null);
    const context = parts ? quoteContext(parts.fullText, sel.start, sel.end) : { prefix: "", suffix: "" };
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
      note: noteDraft.trim() || undefined,
    };
    await putHighlight(highlight);
    const next = [...highlightsRef.current, highlight];
    highlightsRef.current = next;
    setHighlights(next);
    setSaved(highlight);
    setKeptMode("open");
    if (isIPad() && !isIPhone()) {
      // Saving a selection opens the full note card, ready for the Pencil without raising the keyboard.
      window.clearTimeout(noteTimer.current);
      const active = document.activeElement as HTMLElement | null;
      if (active && popRef.current?.contains(active)) active.blur();
      askToken.current++;
      setAsk((prev) => (prev?.origin === "chip" ? null : prev));
      noteLive.current = { saved: highlight, draft: noteDraft };
      focusComment.current = false;
      noteCardRequested.current = highlight.id;
      setNoteOpen(true);
    } else if (isIPhone()) {
      // The phone's small panel collapses its comment field; open the full writing space without focusing it.
      window.clearTimeout(noteTimer.current);
      const active = document.activeElement as HTMLElement | null;
      if (active && popRef.current?.contains(active)) active.blur();
      askToken.current++;
      setAsk((prev) => (prev?.origin === "chip" ? null : prev));
      focusComment.current = false;
      noteCardRequested.current = highlight.id;
      setNoteOpen(true);
    }
    repaint(frameRef.current, spineIndex, next);
    // The kept colour shows clean once the native selection (iOS blue, and its edit menu) is gone.
    frameRef.current?.contentDocument?.getSelection()?.removeAllRanges();
    showToast("Saved", () => void undoSavedHighlight(highlight));
    // Keyboard first: the comment field takes focus (not on touch, where it would raise the keyboard uninvited).
    if (!coarse && !(isIPad() && !isIPhone())) focusComment.current = true;
  }

  // Track text selection inside any Ask Q&A thread (works with iOS touch handles and desktop mouse).
  useEffect(() => {
    const updateAskSelection = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) { setAskSel(null); return; }
      const range = sel.getRangeAt(0);
      const elOf = (node: Node): Element | null => (node.nodeType === 1 ? (node as Element) : node.parentElement);
      const startEl = elOf(range.startContainer);
      const endEl = elOf(range.endContainer);
      if (!startEl || !endEl) { setAskSel(null); return; }
      if (startEl.closest("input, textarea, button") || endEl.closest("input, textarea, button")) { setAskSel(null); return; }
      const startBox = startEl.closest<HTMLElement>("[data-ask-selectable]");
      const endBox = endEl.closest<HTMLElement>("[data-ask-selectable]");
      if (!startBox || startBox !== endBox) { setAskSel(null); return; }
      const origin = startBox.dataset.askSelectable === "chip" ? "chip" : "panel";
      const text = passageText(range) || sel.toString().trim();
      if (!text) { setAskSel(null); return; }
      const rect = range.getBoundingClientRect();
      const firstRect = rect.width || rect.height ? rect : range.getClientRects()[0];
      if (!firstRect || (!firstRect.width && !firstRect.height)) { setAskSel(null); return; }
      const pillHalf = 78;
      const cx = firstRect.left + firstRect.width / 2;
      const left = Math.max(12 + pillHalf, Math.min(window.innerWidth - 12 - pillHalf, cx));
      const below = firstRect.top < 72;
      const top = below ? Math.min(window.innerHeight - 52, firstRect.bottom + 10) : Math.max(12, firstRect.top - 46);
      setAskSel({ origin, text, left, top, below });
    };
    const onScroll = () => updateAskSelection();
    document.addEventListener("selectionchange", updateAskSelection);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("selectionchange", updateAskSelection);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, []);

  useEffect(() => {
    const el = aiSaveTextRef.current;
    if (!el || !aiSaveSheet) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [aiSaveSheet?.text, Boolean(aiSaveSheet)]);

  function openAiSaveSheet(origin: "chip" | "panel", text: string) {
    const clean = text.trim();
    if (!clean) return;
    window.getSelection()?.removeAllRanges();
    setAskSel(null);
    const quote = origin === "chip" ? (saved?.text || selectionRef.current?.text || "").trim() : "";
    // Remember where the excerpt came from; the popover can close while this sheet is open.
    const source = origin === "chip" ? (saved ? { highlightId: saved.id } : { selection: selectionRef.current || undefined, selectionNote: noteDraft.trim() || undefined }) : {};
    setAiSaveSheet({ origin, text: clean, note: "", quote: quote || undefined, ...source });
  }

  async function confirmAiSave() {
    const sheet = aiSaveSheet;
    if (!sheet || !sheet.text.trim()) return;
    const now = Date.now();
    const clip: AiClip = {
      id: crypto.randomUUID(),
      text: sheet.text.trim(),
      ...(sheet.note.trim() ? { note: sheet.note.trim() } : {}),
      createdAt: now,
    };
    if (sheet.origin === "chip") {
      const originId = sheet.highlightId || (!sheet.selection ? saved?.id : undefined);
      if (originId) {
        const updated = await mutateHighlight(originId, (current) => appendAiClip(current, clip, now) as Highlight);
        if (!updated) { setAiSaveSheet(null); return; }
        const next = highlightsRef.current.map((item) => (item.id === updated.id ? updated : item));
        highlightsRef.current = next;
        setHighlights(next);
        setSaved((prev) => (prev?.id === updated.id ? updated : prev));
        repaint(frameRef.current, spineIndex, next);
      } else {
        const sel = sheet.selection || selectionRef.current;
        if (!sel) { setAiSaveSheet(null); return; }
        const parts = await chapterParts(spineIndex).catch(() => null);
        const context = parts ? quoteContext(parts.fullText, sel.start, sel.end) : { prefix: "", suffix: "" };
        const highlight: Highlight = {
          id: crypto.randomUUID(),
          bookId: book.id,
          spineIndex,
          start: sel.start,
          end: sel.end,
          text: sel.text,
          chapterTitle,
          createdAt: now,
          href: book.spine[spineIndex]?.href,
          prefix: context.prefix,
          suffix: context.suffix,
          cfi: cfiFor(spineIndex, sel.start, sel.end),
          sourceTitle: book.title,
          sourceAuthor: book.author,
          sourceKind: article ? "article" : "book",
          url: book.url,
          note: sheet.selection ? sheet.selectionNote : noteDraft.trim() || undefined,
          aiClips: [clip],
        };
        await putHighlight(highlight);
        const next = [...highlightsRef.current, highlight];
        highlightsRef.current = next;
        setHighlights(next);
        setSaved(highlight);
        if (isIPad() && !isIPhone()) {
          setKeptMode("open");
          setNoteOpen(false);
        }
        repaint(frameRef.current, spineIndex, next);
        frameRef.current?.contentDocument?.getSelection()?.removeAllRanges();
      }
    } else {
      const parts = await chapterParts(spineIndex).catch(() => null);
      const curChunk = parts?.chunks.find((entry) => entry.textStart === chunk.current.textStart);
      const anchorOffset = parts && curChunk
        ? Math.min(parts.fullText.length, chunk.current.textStart + Math.round((page / Math.max(1, pages)) * curChunk.textLength))
        : chunk.current.textStart;
      const highlight: Highlight = {
        id: crypto.randomUUID(),
        bookId: book.id,
        spineIndex,
        start: anchorOffset,
        end: anchorOffset,
        text: "",
        chapterTitle,
        createdAt: now,
        href: book.spine[spineIndex]?.href,
        cfi: cfiFor(spineIndex, anchorOffset, anchorOffset),
        sourceTitle: book.title,
        sourceAuthor: book.author,
        sourceKind: article ? "article" : "book",
        url: book.url,
        aiClips: [clip],
      };
      await putHighlight(highlight);
      const next = [...highlightsRef.current, highlight];
      highlightsRef.current = next;
      setHighlights(next);
    }
    setAiSaveSheet(null);
    showToast("Saved to Vault");
  }

  // After the sheet with the comment field has rendered (a timeout could run before React commits).
  const focusComment = useRef(false);
  useEffect(() => {
    if (!focusComment.current || !saved) return;
    focusComment.current = false;
    commentRef.current?.focus();
  }, [saved, keptMode]);

  async function runFollowUp(q: string, allowLater = false) {
    const current = ask;
    if (!current || current.origin !== "chip" || !q.trim()) return;
    const token = askToken.current;
    const live = () => token === askToken.current;
    // A turn that still waits for "Show anyway" is the one being asked again. Earlier answers that used later text
    // are not fed back into an ordinary question, so a spoiler cannot leak in through the conversation.
    const usable = (turn: Turn) => !turn.streaming && !turn.error && !turn.needsLater && turn.a.trim() && (allowLater || !turn.later);
    const history = [
      ...(current.later && !allowLater ? [] : [{ q: current.label, a: answerText(current) }]),
      ...(current.thread || []).filter(usable).map((turn) => ({ q: turn.q, a: plainAnswer(turn.a).trim() })),
    ].slice(-MAX_TURNS);
    setFollowDraft("");
    const fresh: Turn = { q: q.trim(), a: "", streaming: true, error: "", later: allowLater || undefined };
    setAsk((prev) => (prev ? { ...prev, thread: [...(allowLater ? (prev.thread || []).slice(0, -1) : prev.thread || []), fresh] } : prev));
    const update = (fn: (turn: Turn) => Turn) => setAsk((prev) => {
      if (!prev?.thread?.length) return prev;
      const thread = [...prev.thread];
      thread[thread.length - 1] = fn(thread[thread.length - 1]);
      return { ...prev, thread };
    });
    const sel = selectionRef.current;
    const key = sel ? `${spineIndex}:${sel.start}:${sel.end}` : "";
    const { surroundingText, story } = await (!allowLater && sel && prepared.current?.key === key ? prepared.current.context : buildContext(sel, allowLater));
    const tapped = performance.now();
    let firstAiMs: number | undefined;
    let needsLater = false;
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
        ...(readerHighlightNote() ? { note: readerHighlightNote() } : {}),
        allowLater,
      }, (delta) => {
        if (firstAiMs === undefined) firstAiMs = Math.round(performance.now() - tapped);
        if (live()) update((turn) => ({ ...turn, a: turn.a + delta }));
      }, (done) => {
        if (done.needsLater) needsLater = true;
        window.__vellumTokens = [...(window.__vellumTokens || []), {
          kind: "tap:followup", tokens: done.inputTokens || done.estimatedTokens || 0, outputTokens: done.outputTokens, thoughtTokens: done.thoughtTokens, firstTokenMs: done.firstTokenMs, totalMs: done.totalMs, model: done.model, uiFirstAiMs: firstAiMs, uiTotalMs: Math.round(performance.now() - tapped),
        }];
      });
      if (live()) update((turn) => ({ ...turn, streaming: false, needsLater: needsLater || undefined, a: needsLater ? "" : turn.a }));
    } catch (error) {
      const message = error instanceof Error ? error.message : "The companion could not answer.";
      if (live()) update((turn) => ({ ...turn, streaming: false, error: message }));
    }
  }

  async function updateSaved(patch: Partial<Highlight>) {
    if (!saved) return;
    const next = await mutateHighlight(saved.id, (current) => ({ ...current, ...patch, updatedAt: Date.now() }));
    if (!next) return;
    linkWorldChanged();
    // The reader may have moved on to another selection while this was writing.
    setSaved((prev) => (prev?.id === next.id ? next : prev));
    const rows = highlightsRef.current.map((item) => (item.id === next.id ? next : item));
    highlightsRef.current = rows;
    setHighlights(rows);
  }

  // Something open (a panel, a selection, writing) keeps the chrome up; otherwise it leaves after a few seconds.
  // A tap or click anywhere outside the Contents panel closes it (and does nothing else: the page does not turn).
  const tocOpenRef = useRef(false);
  tocOpenRef.current = tocOpen;
  useEffect(() => {
    if (!tocOpen) return;
    const away = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.(".drawer, [aria-label=Contents]")) return;
      setTocOpen(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [tocOpen]);
  // Opening Contents marks where the reader is and brings that entry into view.
  useEffect(() => {
    if (!tocOpen) { setTocNow(null); return; }
    let alive = true;
    void currentTocEntry().then((now) => { if (alive) setTocNow(now); }).catch(() => undefined);
    return () => { alive = false; };
  }, [tocOpen]);
  useEffect(() => {
    if (!tocOpen || tocNow === null) return;
    const drawer = tocRef.current;
    const el = drawer?.querySelector<HTMLElement>("button.on");
    if (!drawer || !el) return;
    drawer.scrollTop = Math.max(0, el.offsetTop - (drawer.clientHeight - el.offsetHeight) / 2);
  }, [tocOpen, tocNow]);
  const busy = settingsOpen || tocOpen || panel || highlightsOpen || Boolean(selection) || (!ready && !openedOnce.current);
  // A sheet or a kept passage's card is open: the page behind stays put (no scroll, no page turn, no rubber-band).
  const noteSheetOpen = Boolean((isIPad() && !isIPhone() ? noteOpen : popPos?.sheet) && saved && keptMode !== "menu");
  const noteCard = useNoteCard(noteSheetOpen);
  useScrollLock(noteSheetOpen || (coarse && Boolean(selection) && (Boolean(saved) || ask?.origin === "chip")) || (panel && narrow) || (settingsOpen && coarse));
  // iPhone: the page steps back behind the note sheet, like a stacked iOS sheet.
  useEffect(() => {
    window.clearTimeout(chromeTimer.current);
    if (busy) {
      setChrome(true);
      return;
    }
    if (!chrome || chromeHold()) return;
    chromeTimer.current = window.setTimeout(() => { setChrome(false); setBrightOpen(false); }, CHROME_HIDE_MS);
    return () => window.clearTimeout(chromeTimer.current);
  }, [chrome, busy]);

  // Desktop: the pointer near the top edge brings the bar back.
  useEffect(() => {
    const onMove = (event: MouseEvent) => { if (event.clientY < 72 && !chrome) setChrome(true); };
    window.addEventListener("mousemove", onMove);
    return () => window.removeEventListener("mousemove", onMove);
  }, [chrome]);

  /** Article scrolled: remember the place, move the progress line, slide the popover with its text. */
  const scrollSave = useRef(0);
  function onArticleScroll(top: number, delta: number) {
    const frame = frameRef.current;
    const scroller = frame?.contentDocument?.getElementById("scroller");
    if (!frame || !scroller) return;
    const height = Math.max(1, scroller.clientHeight);
    const room = Math.max(1, scroller.scrollHeight - height - scroller.clientHeight * 0.4);
    setScrolled(Math.min(1, Math.max(0, top / room)));
    const fractional = top / height;
    pageRef.current = fractional;
    // A scroll right after the app placed the page is the app's own; later ones are the reader's.
    if (delta && Math.abs(top - Number(scroller.dataset.appTop ?? Number.NaN)) >= 2) userScrolled.current = true;
    if (!selectionRef.current) { if (delta > 2) setChrome(false); else if (delta < -12) setChrome(true); }
    if (delta) setSelection((prev) => (prev ? { ...prev, top: prev.top - delta, bottom: prev.bottom - delta } : prev));
    window.clearTimeout(scrollSave.current);
    scrollSave.current = window.setTimeout(() => {
      const pagesNow = Math.max(1, scroller.scrollHeight / height);
      setPage(fractional);
      setPages(pagesNow);
      anchorRef.current = null;
      captureAnchor();
      setLayoutVersion((value) => value + 1);
      // The first character on screen is the place (exact on reopen, whatever the images and headings).
      const c = chunk.current;
      const first = anchorRef.current as { offset: number } | null;
      const offset = first ? Math.min(c.plainLength, Math.round(((c.textStart + first.offset) / c.fullLength) * c.plainLength)) : offsetAt(fractional, pagesNow);
      // The end of the article is 100% on every screen (the first character on screen differs by screen size).
      const atEnd = top >= room - 2 && spineIndexRef.current === book.spine.length - 1 && c.index >= c.count - 1;
      const auto = opening.current || !userScrolled.current;
      void remember(spineIndexRef.current, offset, chapterTitle, layout.current.chars, { auto, fraction: atEnd ? 1 : undefined });
    }, 250);
  }

  // A click or tap anywhere outside the box (the page margins, the bars, empty space) closes it, like Escape does.
  useEffect(() => {
    if (!selection) return;
    const opened = performance.now();
    const away = (event: PointerEvent) => {
      const target = event.target as Element | null;
      // The box is still fading in (and measured mid-animation); a press that early is aimed at it.
      if (performance.now() - opened < 400) return;
      if (!target || popRef.current?.contains(target)) return;
      // iOS can report the press at a point the box covers while the target is the bar underneath: use the position too.
      const box = popRef.current?.getBoundingClientRect();
      if (box && event.clientX >= box.left - 2 && event.clientX <= box.right + 2 && event.clientY >= box.top - 2 && event.clientY <= box.bottom + 2) return;
      if (target.closest?.('.toast, .ink-tools, .ink-session, .panel, .sheet, .sheet-backdrop, .reader-rec, .ai-save-pill, [data-testid="ai-save-sheet"]')) return;
      live.current.closeSelection();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [Boolean(selection)]);

  // iPad has no small saved-highlight panel: when an answer for a saved passage ends, return to the page.
  const endedSavedAnswer = isIPad() && !isIPhone() && Boolean(saved) && keptMode === "open" && !noteOpen && ask?.origin !== "chip";
  useEffect(() => {
    if (endedSavedAnswer) live.current.closeSelection();
  }, [endedSavedAnswer]);

  // A keyboard after Save to Vault: typing goes straight into the comment, no tap needed.
  useEffect(() => {
    if (!saved || keptMode !== "open") return;
    if (ask?.origin === "chip" && !noteOpen) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA)$/.test(target.tagName)) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.key.length !== 1 || event.key === " ") return;
      commentRef.current?.focus();
      // Forwarded from the page (focus was in the text): the keystroke itself would be lost, so add it.
      if (!event.isTrusted) {
        event.preventDefault();
        setNoteDraft((draft) => draft + event.key);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [saved, keptMode, ask?.origin, noteOpen]);

  noteLive.current = { saved, draft: noteDraft };
  const chips: Chip[] = selection ? chipsFor(selection.text) : [];
  const chipAsk = ask?.origin === "chip" ? ask : null;
  const panelAsk = ask?.origin === "panel" ? ask : null;
  const answerDone = chipAsk && !chipAsk.streaming && !chipAsk.error && !chipAsk.needsLater && (chipAsk.answer || chipAsk.local);

  const menu = Boolean(saved && keptMode === "menu");
  const pencil = (
    <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M13.6 3.4l3 3L7 16H4v-3z" /><path d="M11.8 5.2l3 3" /></svg>
  );
  const ipadReader = isIPad() && !isIPhone();
  const ipadPanel = ipadPopupPanel({ ipad: ipadReader, saved: Boolean(saved), mode: keptMode, noteOpen, answer: Boolean(chipAsk) });
  const noteSheet = ipadReader ? ipadPanel === "note" : Boolean(popPos?.sheet && saved && !menu);
  // An Ask answer is its own panel. Notes remain available from the highlight and in the full note card.
  const askAnswer = ipadReader ? ipadPanel === "ask" : Boolean(chipAsk && !noteSheet && !menu);
  const openIPadComment = () => {
    if (!saved || !ipadReader) return;
    window.clearTimeout(noteTimer.current);
    (document.activeElement as HTMLElement | null)?.blur?.();
    // The Pencil writes directly; a finger tap on the field mounts the textarea and raises the keyboard.
    focusComment.current = false;
    noteCardRequested.current = saved.id;
    setKeptMode("open");
    setAsk((prev) => (prev?.origin === "chip" ? null : prev));
    askToken.current++;
    setNoteOpen(true);
  };
  const closeAnswer = () => {
    if (ipadReader && saved && keptMode !== "ask") closeSelection();
    else setAsk(null);
  };
  const swipeNote = (event: React.PointerEvent<HTMLElement>) => {
    if (!(ipadReader || isIPhone()) || event.pointerType === "pen" || palmSuppressed()) return;
    dragToDismiss(event, popRef.current, doneNote);
  };
  const doneNote = () => {
    const live = saved && noteLive.current.saved?.id === saved.id ? noteLive.current : null;
    const draft = live ? live.draft : noteDraft;
    if (saved && draft.trim() !== ((live?.saved || saved)?.note || "")) void saveReaderComment(saved.id, draft);
    closeSelection();
  };
  const popover = selection && !selHeld && (chips.length || menu) && ipadPanel !== "saved" ? (
    <div
      ref={popRef}
      data-sheet=""
      className={`pop${popPos?.below ? " below" : ""}${chipAsk ? " open" : ""}${menu ? " menu" : ""}${popPos?.sheet || (ipadReader && noteSheet) ? (noteSheet ? (isDesktopNote() && !phone && !coarse ? " note-sheet note-card desktop-note" : " note-sheet note-card") : " note-sheet") : ""}${saved && !menu ? " kept" : ""}${popSettled && !popPos?.sheet ? " settled" : ""}`}
      // Placed with the `translate` property (composited; separate from the sheet's own transform): a new word, a growing answer or a flip glides there (no jump, no re-fade).
      style={popPos?.sheet || (ipadReader && noteSheet)
        ? noteCard.style
        : { left: 0, top: 0, translate: `${popPos?.left ?? -9999}px ${popPos?.top ?? -9999}px`, width: menu ? undefined : popPos?.width, maxHeight: popPos?.maxHeight }}
      data-testid="chips"
      role="dialog"
      aria-label={menu ? "Kept passage" : noteSheet ? "Note" : "Ask about the selection"}
      onMouseDown={(event) => {
        // Keep the temporary highlight, but never cancel the click on a button — iOS won't fire click
        // after a real touch if mousedown is preventDefault'd on the control.
        if ((event.target as HTMLElement).closest("button, input, textarea, a, [role=menuitem]")) return;
        event.preventDefault();
      }}
      onPointerDown={(event) => {
        // Pencil on the small kept-passage menu or popup opens the note card without raising the keyboard.
        // In an Ask answer, leave the Pencil free to select part of the answer.
        if (event.pointerType !== "pen" || !saved || noteSheet || askAnswer || !isIPad()) return;
        const target = event.target as HTMLElement;
        if (target.closest("input, textarea, button, a, [role=menuitem]")) return;
        event.preventDefault();
        startInk(saved, anchorOf(saved) || { left: 24, top: 120 });
      }}
    >
      {menu && saved ? (
        <div className="kept-menu" data-testid="kept-menu" role="menu">
          <button type="button" role="menuitem" {...activate(() => removeKept(saved))} data-testid="kept-delete" className="danger">Delete</button>
          <button type="button" role="menuitem" {...activate(() => {
            if (ipadReader) {
              openIPadComment();
            } else {
              focusComment.current = true;
              setKeptMode("open");
            }
          })}>{saved.note ? "Edit comment" : "Comment"}</button>
          <button type="button" role="menuitem" {...activate(() => {
            if (ipadReader) {
              window.clearTimeout(noteTimer.current);
              focusComment.current = false;
              setNoteOpen(false);
              setKeptMode("ask");
            } else setKeptMode("open");
          })}>Ask</button>
          {onVault ? <button type="button" role="menuitem" {...activate(onVault)}>Open in Vault</button> : null}
        </div>
      ) : null}
      {menu ? null : <>
      {!noteSheet ? <div className="pop-grab" aria-hidden="true" /> : null}
      {!noteSheet && selection && selection.text.trim().split(/\s+/).length === 1 ? (
        <div className="pop-word-row">
          <span className="pop-word">{selection.text.trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") || selection.text.trim()}</span>
          <button type="button" className="pop-word-close" aria-label="Close" {...activate(closeSelection)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" aria-hidden="true"><path d="M6.6 6.6l10.8 10.8M17.4 6.6L6.6 17.4" /></svg>
          </button>
        </div>
      ) : null}
      {noteSheet && saved ? (
        <>
          {noteCard.grip}
          <div className="vsheet-head note-head" data-testid="note-head">
            <div className="vsheet-title" onPointerDown={swipeNote}><h2>Note</h2></div>
            <div className="note-card-actions">
              <button type="button" className="note-card-done" data-testid="note-done" aria-label="Done" title="Done" onPointerDown={(event) => event.preventDefault()} {...activate(doneNote)}>Done</button>
            </div>
          </div>
          <blockquote className="note-quote" data-testid="note-quote" onPointerDown={swipeNote}>{saved.text}</blockquote>
        </>
      ) : null}
      <div className="pop-head pop-lookup-head">
      <div className="pop-chips">
        {chips.map((chip) => (
          <button
            key={chip.id}
            type="button"
            className={`chip${chipAsk?.intent === chip.id ? " on" : ""}${chipAsk?.intent === chip.id && chipAsk.streaming ? " thinking" : ""}`}
            data-intent={chip.id}
            // Tapping the chip that is already answering (or answered) keeps that answer: no blank-and-refill flicker.
            {...activate(() => { if (chipAsk?.intent === chip.id && !chipAsk.error && (chipAsk.streaming || chipAsk.answer || chipAsk.local)) return; void runAsk("chip", chip.id, chip.label, selection.text, chip.id === "freeform" ? WHO_QUESTION : undefined); })}
          >{chip.label}</button>
        ))}
      </div>
      </div>
      {menu || noteSheet || (ipadReader ? Boolean(chipAsk) : askAnswer) ? null : (
        <form className="pop-ask" data-testid="pop-ask" onSubmit={(event) => { event.preventDefault(); const q = popAskDraft.trim(); if (!q || !selection) return; setPopAskDraft(""); void runAsk("chip", "freeform", q, selection.text, q); }}>
          <input
            data-testid="pop-ask-input"
            value={popAskDraft}
            onChange={(event) => setPopAskDraft(event.target.value)}
            placeholder="Ask about this…"
            aria-label="Ask about this selection"
            enterKeyHint="send"
            autoComplete="off"
          />
          <button type="submit" className="pop-ask-send" aria-label="Send question" data-testid="pop-ask-send" disabled={!popAskDraft.trim()}>
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 16V4M5 9l5-5 5 5" /></svg>
          </button>
        </form>
      )}
      {chipAsk ? (
        <div className="pop-answer" data-testid="inline-answer" aria-live="polite">
          <div
            className="pop-answer-bar"
            data-testid="answer-grab"
            onPointerDown={(event) => startDismissDrag(event, ".pop", closeAnswer)}
          >
            <span className="pop-answer-title">{chips.find((chip) => chip.id === chipAsk.intent)?.label || "Answer"}</span>
            {selection && selection.text.trim().split(/\s+/).length === 1 ? null : <button type="button" className="icon-close" aria-label="Close answer" data-testid="close-answer" {...activate(closeAnswer)}>
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" /></svg>
            </button>}
          </div>
          <div className="ask-selectable" data-ask-selectable="chip">
          {chipAsk.error ? (
            <div className="pop-error-row">
              <p className="pop-error" data-testid="answer">{chipAsk.error}</p>
              <button type="button" className="pop-link" data-testid="retry-answer" {...activate(() => void runAsk("chip", chipAsk.intent, chipAsk.label, selection.text))}>Retry</button>
            </div>
          ) : (
            <>
              {chipAsk.local ? <p className="pop-dict" data-testid="dictionary">{chipAsk.local}</p> : null}
              {chipAsk.offline ? <p className="pop-offline" data-testid="offline-dictionary">Offline dictionary</p> : null}
              {chipAsk.needsLater ? (
                <SpoilerWarning onShow={() => void runAsk("chip", chipAsk.intent, chipAsk.label, chipAsk.text ?? selection.text, chipAsk.freeform, true)} onSkip={() => closeAnswer()} />
              ) : chipAsk.later && (chipAsk.answer || chipAsk.streaming) ? <SpoilerTag /> : null}
              {chipAsk.needsLater ? null : chipAsk.error ? null : chipAsk.streaming && !chipAsk.answer ? (
                <p className="typing" data-testid="typing" aria-label="Thinking"><span className="thinking-label" data-testid="thinking">Thinking…</span><i /><i /><i /></p>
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
              ) : turn.needsLater ? (
                <SpoilerWarning onShow={() => void runFollowUp(turn.q, true)} onSkip={() => setAsk((prev) => (prev ? { ...prev, thread: (prev.thread || []).slice(0, -1) } : prev))} />
              ) : <>{turn.later ? <SpoilerTag /> : null}<Streamed testId="turn-answer" text={turn.a} streaming={turn.streaming} /></>}
            </div>
          ))}
          </div>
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
      {saved && !askAnswer && (!ipadReader || noteSheet) ? (
        <div className="pop-kept">
          {suggestNote.list}
          <NoteComposer reader key={saved.id} id={saved.id} value={noteDraft} ink={saved.noteInk} legacyInk={saved.ink} card={noteSheet} onInkStart={() => { window.clearTimeout(noteTimer.current); noteCardRequested.current = saved.id; setNoteOpen(true); }}>
            <textarea
              ref={commentRef}
              className="pop-comment"
              data-testid="comment"
              rows={2}
              value={noteDraft}
              placeholder={isIPad() ? "Add a note with Apple Pencil…" : noteSheet ? "Add a note…" : "Add a note — #tags work"}
              aria-label="Comment"
              enterKeyHint="done"
              onChange={(event) => { noteLive.current = { saved, draft: event.target.value }; setNoteDraft(event.target.value); suggestNote.refresh(event.target.value, event.target.selectionStart ?? undefined); event.target.style.height = "auto"; event.target.style.height = `${Math.min(160, event.target.scrollHeight)}px`; }}
              onSelect={() => suggestNote.refresh()}
              // Focusing opens the note sheet and re-flows the pop under the finger; the touch's follow-up click
              // must stay in the comment, never press a chip (which would ask the AI).
              onPointerDown={(event) => { if (event.pointerType !== "mouse") swallowGhostClick(event.clientX, event.clientY, event.currentTarget); }}
              onKeyDown={(event) => {
                if (suggestNote.onKeyDown(event)) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  if (noteDraft.trim() !== (saved.note || "")) void saveReaderComment(saved.id, noteLive.current.saved?.id === saved.id ? noteLive.current.draft : noteDraft);
                  closeSelection();
                  return;
                }
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  // Return saves, puts the keyboard away and settles back to the kept passage's card
                  // (the keyboard's own dismiss keeps the sheet; ✓, a tap outside, a swipe down or Escape close it).
                  void saveReaderComment(saved.id, noteLive.current.saved?.id === saved.id ? noteLive.current.draft : noteDraft);
                  event.currentTarget.blur();
                  // Return puts the keyboard away; on iPad and iPhone the full note card stays open.
                  if (!ipadReader && !isIPhone()) setNoteOpen(false);
                }
              }}
              onFocus={() => { window.clearTimeout(noteTimer.current); noteCardRequested.current = ""; setNoteOpen(true); }}
              // The note sheet stays open when the keyboard goes down (✓, a tap outside or a swipe down close it).
              onBlur={() => { suggestNote.close(); window.clearTimeout(noteTimer.current); if (!noteSheet) noteTimer.current = window.setTimeout(() => {
                if (popRef.current?.contains(document.activeElement) && document.activeElement?.closest(".note-mic")) return;
                if (noteCardRequested.current === saved.id && popRef.current?.classList.contains("note-card")) return;
                setNoteOpen(false);
              }, 220); if (noteDraft.trim() !== (saved.note || "")) void saveReaderComment(saved.id, noteLive.current.saved?.id === saved.id ? noteLive.current.draft : noteDraft); }}
            />
          </NoteComposer>
          {noteSheet ? null : <div className="note-compact-done"><button type="button" className="pop-done" data-testid="note-done" onPointerDown={(event) => event.preventDefault()} {...activate(doneNote)}>Done</button></div>}
          {noteSheet ? <span data-testid="note-status" className="visually-hidden" role="status">{saved.note && saved.note === noteDraft.trim() ? "Saved to Vault" : ""}</span> : null}
          {noteSheet ? null : <div className="pop-foot">
            <span className="pop-ink-slot" aria-hidden="true" />
            <span data-testid="note-status" className="visually-hidden" role="status">{saved.note && saved.note === noteDraft.trim() ? "Saved to Vault" : ""}</span>
            <div className="pop-actions">
              {onVault ? <button type="button" className="pop-icon" data-testid="open-vault" aria-label="Open Vault" title="Open Vault" {...activate(onVault)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 3.8h8.2A1.8 1.8 0 0 1 16 5.6v10.6H6.2A1.7 1.7 0 0 1 4.5 14.5V5.5A1.7 1.7 0 0 1 6.2 3.8Z" /><path d="M4.5 14.6A1.7 1.7 0 0 1 6.2 13H16" /></svg></button> : null}
            </div>
          </div>}
        </div>
      ) : null}
      {menu || noteSheet ? null : (
        <div className="pop-save-foot">
          {saved ? (
            <span className="pop-check pop-save-done" data-testid="saved" role="status" aria-label="Saved to Vault" title="Saved to Vault">
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.8 10.4l3.3 3.3 7.1-7.4" /></svg>
              <span>Saved to Vault</span>
            </span>
          ) : (
            <button type="button" className="chip save-chip" data-testid="save-vault" {...activate(() => void saveToVault())}>Save to Vault</button>
          )}
        </div>
      )}
      </>}
    </div>
  ) : null;

  const closePanel = () => { setPanel(false); setQuestion(""); };
  /** The Ask box grows with what is typed (up to about six lines), then scrolls. */
  function growAsk(el: HTMLTextAreaElement, reset = false) {
    el.style.height = "auto";
    if (!reset) el.style.height = `${el.scrollHeight}px`;
  }
  const companion = (
    <>
      <div className="companion-head" onPointerDown={(event) => startSheetDrag(event, closePanel)}>
        {narrow ? <span className="grab" aria-hidden="true"><i /></span> : null}
        <button className="icon-close" aria-label="Close" data-testid="companion-close" onClick={closePanel}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" /></svg>
        </button>
      </div>
      {panelAsk?.needsLater ? (
        <div className="answer" data-testid="panel-answer">
          <SpoilerWarning onShow={() => void runAsk("panel", "freeform", "Question", panelAsk.text ?? "", panelAsk.freeform, true)} onSkip={() => setAsk(null)} />
        </div>
      ) : panelAsk || notice || aiReady === false ? (
        <div className="answer" data-testid="panel-answer" data-ask-selectable="panel">{panelAsk?.later && panelAsk.answer ? <SpoilerTag /> : null}{panelAsk?.error || (panelAsk?.answer ? plainAnswer(panelAsk.answer) : "") || (aiReady === false ? "AI not configured." : "")}{panelAsk?.streaming ? <span className="caret" /> : null}</div>
      ) : (
        <p className="companion-empty">Highlight a passage, or type a question.</p>
      )}
      {notice ? <p className="note">{notice}</p> : null}
      {questions.length ? (
        <section className="ask-questions" data-testid="ask-questions">
          <div className="kicker">Questions</div>
          <QuestionCards rows={questions} itemId={book.id} onSave={async (q) => {
            const ok = await saveQuestionToVault(q);
            const rows = await listHighlights(book.id).catch(() => null);
            if (rows) { highlightsRef.current = rows; setHighlights(rows); repaint(frameRef.current, spineIndexRef.current, rows); }
            return ok;
          }} />
        </section>
      ) : null}
      <form className="composer" onSubmit={(event) => { event.preventDefault(); if (!question.trim()) return; void runAsk("panel", "freeform", "Question", selection?.text || "", question); setQuestion(""); }}>
        <textarea rows={1} value={question} enterKeyHint="send" placeholder="Ask…" aria-label="Ask about this page" data-testid="companion-input" onChange={(event) => { setQuestion(event.target.value); growAsk(event.target); }} onKeyDown={(event) => {
          if (event.key === "Escape") { event.stopPropagation(); closePanel(); return; }
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (!question.trim()) return;
            void runAsk("panel", "freeform", "Question", selection?.text || "", question);
            setQuestion("");
            growAsk(event.currentTarget, true);
          }
        }} />
        <button type="submit" disabled={!question.trim()}>Ask</button>
      </form>
    </>
  );

  live.current = {
    holdSelectionMenu: (on: boolean) => setSelHeld(on),
    turn,
    crossTo,
    touched: () => { touchedAt.current = performance.now(); },
    readyPeek,
    warmPeeks,
    closeToc: () => { if (!tocOpenRef.current) return false; setTocOpen(false); return true; },
    showPeek,
    closeSelection,
    openKept,
    startInk,
    hasSelection: () => !!selectionRef.current,
    toggleChrome: () => setChrome((on) => !on),
    setChrome,
    scrolled: onArticleScroll,
    follow: (href, label) => void followLink(href, label),
    openFigure,
    overPop: (x, y) => {
      const frame = frameRef.current;
      if (!frame) return false;
      const box = frame.getBoundingClientRect();
      const vx = box.left + x;
      const vy = box.top + y;
      // The pop, and the floating voice-recording bar: touches on either never reach the page under them.
      return [popRef.current, document.querySelector(".reader-rec"), document.querySelector(".ai-save-pill"), document.querySelector('[data-testid="ai-save-sheet"]')].some((node) => {
        if (!node) return false;
        const r = node.getBoundingClientRect();
        return vx >= r.left && vx <= r.right && vy >= r.top && vy <= r.bottom;
      });
    },
  };

  /**
   * Reading time: words read and left, from the spine's character counts (already stored, so nothing is parsed on open).
   * A chapter runs from one Contents entry's file to the next entry's file; without Contents, a file is a chapter.
   */
  function readingPlace(): ReadingPlace | null {
    if (!ready) return null;
    const spine = book.spine;
    const total = spine.reduce((sum, item) => sum + item.chars, 0);
    if (!total) return null;
    const index = Math.min(spineIndex, spine.length - 1);
    const before = spine.slice(0, index).reduce((sum, item) => sum + item.chars, 0);
    const here = article ? Math.round(scrolled * total) : before + offsetAt(page, pages);
    const starts = [...new Set((book.toc.length ? book.toc.map((item) => item.spineIndex) : spine.map((_, i) => i)))].filter((i) => i >= 0 && i < spine.length).sort((a, b) => a - b);
    let chapterEnd = total;
    if (!article) {
      const next = starts.find((start) => start > index);
      if (next !== undefined) chapterEnd = spine.slice(0, next).reduce((sum, item) => sum + item.chars, 0);
    }
    return { words: wordsOf(here), bookLeft: wordsOf(total - here), chapterLeft: wordsOf(Math.max(here, chapterEnd) - here), tick: article ? Math.round(scrolled * 400) : page + index * 1000 };
  }

  void marginTick;
  const marginNotes = highlightsOpen ? marginNotesList() : [];
  const marginCount = ready ? marginInk.current.countIn(spineIndex) : 0;
  const marginOnPage = ready && marginOn ? marginInk.current.onPage().length : 0;

  return (
    <div className={`reader${marginOn && marginAllowed ? " margin-mode" : ""}`} data-margin={marginOn && marginAllowed ? "1" : undefined} data-theme={prefs.theme} data-layout={layoutVersion} data-testid="reader" data-flash={flashId || undefined} data-kind={article ? "article" : "book"}>
      {rec.state !== "idle" ? <div className="reader-rec" onPointerDown={(event) => event.stopPropagation()}><RecordingBar rec={rec} bind={activate} /></div> : null}
      {!highlightsOpen ? <Dimmer /> : null}
      <div className="safe-top" aria-hidden="true" />
      {!chrome && !article ? <div className="running-head" aria-hidden="true">{displayTitle(chapterTitle)}</div> : null}
      <header className={`reader-bar${chrome ? " shown" : ""}`} data-testid="reader-bar" aria-hidden={chrome ? undefined : true}>
        <button className="bar-back" onClick={() => { setMoreOpen(false); if (marginOn) void convertCurrentMarginInk().finally(onBack); else onBack(); }} aria-label="Library" tabIndex={chrome ? undefined : -1}>
          <BackChevronIcon />
        </button>
        <div className="reader-actions">
          <SyncStatus dotOnly />
          <button className={`aa${settingsOpen ? " on" : ""}`} aria-label="Aa" title="Text and display" tabIndex={chrome ? undefined : -1} onClick={() => { closeSelection(); setSettingsOpen((value) => !value); setBrightOpen(false); setTocOpen(false); setMoreOpen(false); }}><span>Aa</span></button>
          {marginAllowed ? (
            <button className={`margin-btn${marginOn ? " on" : ""}`} aria-label="Margin mode" title={marginOn ? "Margin mode (on)" : "Margin mode: write in the margins"} aria-pressed={marginOn} data-testid="margin-mode" data-notes={marginCount || undefined} tabIndex={chrome ? undefined : -1} onClick={() => { setMoreOpen(false); toggleMargin(); }}>
              <PencilIcon />
              {marginCount && !marginOn ? <i className="margin-dot" aria-hidden="true" /> : null}
            </button>
          ) : null}
          {aiReady !== false || questions.length ? (
            <button className={`questions-btn${panel || questionsOpen ? " on" : ""}`} aria-label={questions.length ? `Questions, ${questions.length}` : "Questions"} title="Questions" data-testid="questions-button" tabIndex={chrome ? undefined : -1} onClick={() => { setBrightOpen(false); setMoreOpen(false); closeSelection(); if (narrow) { setPanel(false); setQuestionsOpen(true); } else { setQuestionsOpen(false); setPanel((value) => !value); } }}>
              <SpeechBubbleIcon />
              {questions.length ? <i className="questions-badge" data-testid="questions-badge" aria-hidden="true">{questions.length}</i> : null}
            </button>
          ) : null}
          <div className="reader-more-wrap">
            <button type="button" className={`reader-more-btn${moreOpen ? " on" : ""}`} aria-label="More" title="More" aria-haspopup="menu" aria-expanded={moreOpen} data-testid="reader-more" tabIndex={chrome ? undefined : -1} onClick={() => { closeSelection(); setMoreOpen((v) => !v); setSettingsOpen(false); setTocOpen(false); }}>
              <EllipsisCircleIcon />
            </button>
            {moreOpen ? (
              <div className="more-menu reader-more-menu" role="menu" data-testid="reader-more-menu">
                {!article ? (
                  <button type="button" role="menuitem" aria-label="Contents" onClick={() => { setMoreOpen(false); setBrightOpen(false); setTocOpen(true); }}>Table of Contents</button>
                ) : null}
                <button type="button" role="menuitem" aria-label="Highlights" data-testid="reader-highlights-btn" onClick={() => { setMoreOpen(false); setBrightOpen(false); setHighlightsOpen(true); }}>Book Highlights</button>
                {aiReady !== false || questions.length ? (
                  <button type="button" role="menuitem" aria-label={questions.length ? `Questions (${questions.length})` : "Questions"} data-testid="reader-more-questions" onClick={() => { setMoreOpen(false); setBrightOpen(false); closeSelection(); if (narrow) { setPanel(false); setQuestionsOpen(true); } else { setQuestionsOpen(false); setPanel(true); } }}>{questions.length ? `Questions (${questions.length})` : "Questions"}</button>
                ) : null}
                <button type="button" role="menuitem" aria-label="Dim the page" data-testid="brightness-open" onClick={() => { setMoreOpen(false); setBrightOpen((v) => !v); }}>Dim the page</button>
              </div>
            ) : null}
            {brightOpen ? (
              <div className="bright-pop" data-testid="brightness-pop" role="dialog" aria-label="Dim the page">
                <div className="set-row">
                  <span className="sun small" aria-hidden="true" />
                  <input type="range" min={0} max={100} step={1} value={display.brightness} aria-label="Brightness" aria-valuetext={`${display.brightness}%`}
                    onChange={(event) => setDisplay({ brightness: Number(event.target.value) })} style={{ "--fill": `${display.brightness}%` } as React.CSSProperties} />
                  <span className="sun" aria-hidden="true" />
                  <output className="set-value" data-testid="brightness-value">{display.brightness}%</output>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </header>
      <div className={`reader-body${panel ? " with-panel" : ""}`}>
        <div className="frame-wrap" style={shift ? { top: `-${shift}px` } : undefined} data-shift={shift || undefined}>
          <iframe ref={frameRef} title={book.title} data-testid="page" sandbox="allow-same-origin allow-scripts" referrerPolicy="no-referrer" />
          {usePeeks ? (
            <div className="peek-clip" ref={peekClipRef} aria-hidden="true">
              <div className="peek-win" ref={peekWinRef}>
                <iframe ref={peekPrevRef} title="" tabIndex={-1} sandbox="allow-same-origin allow-scripts" referrerPolicy="no-referrer" />
                <iframe ref={peekNextRef} title="" tabIndex={-1} sandbox="allow-same-origin allow-scripts" referrerPolicy="no-referrer" />
                <iframe ref={peekTwinRef} title="" tabIndex={-1} sandbox="allow-same-origin allow-scripts" referrerPolicy="no-referrer" />
              </div>
            </div>
          ) : null}
          {usePeeks ? <div className="curl-fx" ref={curlFxRef} aria-hidden="true" data-testid="curl-fx" /> : null}
          {!ready && !crossing ? <div className={`opening-status${openedOnce.current ? " later" : ""}`} data-testid="content-loading" role="status">{notice || "Opening"}</div> : null}
        </div>
        {panel && !narrow ? <aside className="panel" data-testid="companion"><Boundary name="companion" onError={() => setPanel(false)}>{companion}</Boundary></aside> : null}
      </div>
      {DEMO && demoInkReady && marginOn && marginAllowed && marginInk.current.hasNote(DEMO_INK_NOTE) ? (
        <div className="demo-save-wrap">
          <button type="button" className="demo-save-vault" data-testid="demo-save-vault" disabled={demoSaving} onClick={() => void demoSaveToVault()}>
            <span>Save to Vault →</span>
            <small>Convert ink to Vault highlight</small>
          </button>
        </div>
      ) : null}
      {marginOn && marginAllowed ? (
        <MarginToolbar
          tools={marginTools}
          onTools={setMarginTools}
          canUndo={marginInk.current.canUndo}
          canRedo={marginInk.current.canRedo}
          onPage={marginOnPage}
          showDraw={!pencilUsed}
          hint={pencilUsed ? "Pencil writes · fingers turn pages" : marginTools.draw ? (coarse ? "Finger writes · tap the hand again to turn pages" : "Mouse writes · arrow keys turn pages") : (coarse ? "Tap the hand to write with a finger" : "Click Draw to write with the mouse")}
          onUndo={() => marginInk.current.undo()}
          onRedo={() => marginInk.current.redo()}
          onClear={() => { const n = marginInk.current.clearPage(); if (n) showToast(n === 1 ? "Note cleared" : `${n} notes cleared`, () => marginInk.current.undo()); }}
          textLocked={Boolean(marginLock)}
          onText={() => setMarginSetupOpen((open) => !open)}
        />
      ) : null}
      <footer className={`reader-foot${chrome ? " shown" : ""}`}>
        <div className="reader-foot-track" aria-hidden="true"><i style={{ width: `${Math.max(1, Math.round(percent * 100))}%` }} /></div>
        <div className="reader-foot-row">
          <span className="reader-foot-chap">{displayTitle(chapterTitle)}</span>
          <ReadingTime ready={ready} place={readingPlace()} />
          <span className="page-label" data-testid="page-label">{ready ? (article ? percentLabel(percent) : `Page ${page + 1} · ${percentLabel(percent)}`) : "Opening"}</span>
        </div>
      </footer>
      {noteSheet ? <div className="note-backdrop note-card-backdrop" data-testid="note-backdrop" aria-hidden="true" /> : null}
      <Boundary name="selection" onError={() => closeSelection()}>{popover}</Boundary>
      <div className="ink-layer" aria-hidden="true">
        {inkMarks.filter((mark) => !(noteSheet && saved?.id === mark.id)).map((mark) => (mark.ink.pad
          // Written on a phone's card: a small pen mark in the margin; the writing is in the Vault.
          ? <div key={mark.id} className="ink-mark pad" data-testid="ink-mark" style={{ left: Math.max(2, mark.left - 16), top: mark.top + 2 }}>{pencil}</div>
          : <div key={mark.id} className="ink-mark" data-testid="ink-mark" style={{ left: mark.left, top: mark.top }}><InkSvg ink={mark.ink} /></div>))}
      </div>
      {figure ? (
        <Boundary name="figure" onError={() => { setFigure(null); setInkNotice("Drawing closed after an error."); window.setTimeout(() => setInkNotice(""), 3200); }}>
          <FigureViewer target={figure} onDone={(strokes) => void closeFigure(strokes)} />
        </Boundary>
      ) : null}
      {toast && (!popPos?.sheet || ((ipadReader || isIPhone()) && noteSheet)) ? (
        <div
          className={`toast${toast.text.startsWith("Queued") ? " toast-queued" : ""}`}
          role="status"
          data-testid="toast"
          key={toast.id}
          style={(ipadReader || isIPhone()) && noteSheet ? noteCardToast(noteCard.style) : toastAbovePop(popRef.current) ?? { bottom: `calc(${16 + keyboard + (marginOn && marginAllowed ? 96 : 0)}px + env(safe-area-inset-bottom))` }}
          onPointerDown={(event) => startToastDismiss(event, dismissToast)}
          onPointerUp={(event) => {
            if ((event.target as HTMLElement).closest("button")) return;
            if ((event.currentTarget as HTMLElement).dataset.swiped === "1") return;
            dismissToast();
          }}
        >
          <span>{toast.text}</span>
          {toast.undo ? <button type="button" data-testid="toast-undo" {...activate(() => { const undo = toast.undo; dismissToast(); undo?.(); })}>Undo</button> : null}
        </div>
      ) : null}
      {visitBack !== null && !highlightsOpen && !elsewhere && !popPos?.sheet && !selection ? (
        <div className="resume jump-back" role="status" data-testid="jump-back" style={{ bottom: `calc(${toast ? 96 : 46}px + env(safe-area-inset-bottom))` }}>
          <div className="resume-actions">
            <button type="button" className="resume-go" data-testid="jump-back-go" {...activate(() => void backFromVisit())}>← {visitBack >= 0.005 ? `Back to ${percentLabel(visitBack)}` : "Back to where you were"}</button>
            <button type="button" className="resume-stay" data-testid="jump-continue" {...activate(continueHere)}>Continue here</button>
          </div>
        </div>
      ) : null}
      {elsewhere && !popPos?.sheet && !selection ? (
        <div className="resume" role="dialog" aria-label="Continue reading" data-testid="resume" style={{ bottom: `calc(${toast ? 96 : 46}px + env(safe-area-inset-bottom))` }}>
          <div className="resume-text">
            <strong>Continue from {elsewhere.progress >= 0.005 ? percentLabel(elsewhere.progress) : "the beginning"} on {elsewhere.locator.device || "your other device"}?</strong>
            <span>{[book.spine.length > 1 ? elsewhere.locator.chapterTitle : "", agoLabel(elsewhere.locator.at)].filter(Boolean).join(" · ")}</span>
          </div>
          <div className="resume-actions">
            <button type="button" className="resume-stay" data-testid="resume-stay" {...activate(stayHere)}>Stay</button>
            <button type="button" className="resume-go" data-testid="resume-go" {...activate(() => void continueThere())}>Continue</button>
          </div>
        </div>
      ) : null}
      {inkNotice ? <div className="ink-notice" role="status" data-testid="ink-notice">{inkNotice}</div> : null}
      {tocOpen ? (
        <nav className="drawer" data-testid="toc" ref={tocRef}>
          <div className="kicker">Contents</div>
          {tocItems().map((item, index) => (
            <button key={`${item.spineIndex}-${item.title}-${index}`} className={index === tocNow ? "on" : ""} aria-current={index === tocNow ? "location" : undefined} data-current={index === tocNow ? "true" : undefined} onClick={() => { setTocOpen(false); const at = item as { anchor?: string; find?: string; nth?: number }; void goToAnchor(item.spineIndex, at.anchor || "", at.anchor ? "" : at.find || "", at.nth || 0, true); }}>{displayTitle(item.title)}</button>
          ))}
        </nav>
      ) : null}
      {marginSetupOpen && marginOn && marginAllowed ? (
        <MarginSetup
          text={marginText}
          locked={Boolean(marginLock)}
          onPreview={setMarginPreview}
          onSave={(text) => { writeMarginText(book.id, text); setMarginChosen({ text, confirmed: true }); setMarginPreview(null); setMarginSetupOpen(false); }}
          onClose={() => { setMarginPreview(null); setMarginSetupOpen(false); }}
        />
      ) : null}
      {settingsOpen ? <Boundary name="settings" onError={() => setSettingsOpen(false)}><SettingsPanel settings={settings} prefs={prefs} onChange={onSettings} onClose={() => setSettingsOpen(false)} /></Boundary> : null}
      {questionsOpen ? (
        <Sheet onClose={() => setQuestionsOpen(false)} label={article ? "Ask about this article" : "Ask about this page"} testId="questions-sheet" className="questions-sheet ask-sheet">
          <SheetHeader title={article ? "Ask about this article" : "Ask about this page"} sub={questions.length ? `${questions.length} question${questions.length === 1 ? "" : "s"} · ${book.title}` : book.title}>
            <button type="button" className="vsheet-round" aria-label="Close" data-testid="questions-close" onClick={() => setQuestionsOpen(false)}>{closeIcon}</button>
          </SheetHeader>
          <div className="ask-sheet-body" data-testid="ask-sheet-body">
            {panelAsk?.needsLater ? (
              <div className="answer" data-testid="panel-answer">
                <SpoilerWarning onShow={() => void runAsk("panel", "freeform", "Question", panelAsk.text ?? "", panelAsk.freeform, true)} onSkip={() => setAsk(null)} />
              </div>
            ) : panelAsk ? (
              <div className="ask-thread" data-ask-selectable="panel">
                {panelAsk.freeform ? <p className="question-q typed">“{panelAsk.freeform}”</p> : null}
                <div className="answer" data-testid="panel-answer">{panelAsk.later && panelAsk.answer ? <SpoilerTag /> : null}{panelAsk.error || (panelAsk.answer ? plainAnswer(panelAsk.answer) : "")}{panelAsk.streaming ? <span className="caret" /> : null}</div>
              </div>
            ) : !questions.length ? (
              <p className="companion-empty">Ask about this {article ? "article" : "page"}, in your own words if you like. Questions you ask offline wait here until they are answered.</p>
            ) : null}
            {questions.length ? (
              <section className="ask-questions" data-testid="ask-questions">
                <div className="kicker">Questions</div>
                <QuestionCards rows={questions} itemId={book.id} onSave={async (q) => {
                  const ok = await saveQuestionToVault(q);
                  const rows = await listHighlights(book.id).catch(() => null);
                  if (rows) { highlightsRef.current = rows; setHighlights(rows); repaint(frameRef.current, spineIndexRef.current, rows); }
                  return ok;
                }} />
              </section>
            ) : null}
          </div>
          <form className="composer ask-composer" onSubmit={(event) => { event.preventDefault(); if (!question.trim()) return; void runAsk("panel", "freeform", "Question", "", question); setQuestion(""); }}>
            <textarea
              rows={1}
              value={question}
              enterKeyHint="send"
              placeholder={article ? "Ask about this article…" : "Ask about this page…"}
              aria-label={article ? "Ask about this article" : "Ask about this page"}
              data-testid="companion-input"
              onChange={(event) => { setQuestion(event.target.value); growAsk(event.target); }}
              onKeyDown={(event) => {
                if (event.key === "Escape") { event.stopPropagation(); setQuestionsOpen(false); return; }
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  if (!question.trim()) return;
                  void runAsk("panel", "freeform", "Question", "", question);
                  setQuestion("");
                  growAsk(event.currentTarget, true);
                }
              }}
            />
            <button type="submit" disabled={!question.trim()}>Ask</button>
          </form>
        </Sheet>
      ) : null}
      {askSel && !aiSaveSheet ? (
        <button
          type="button"
          className={`ai-save-pill${askSel.below ? " below" : ""}`}
          data-testid="ai-save-pill"
          style={{ left: askSel.left, top: askSel.top }}
          onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
          onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            openAiSaveSheet(askSel.origin, askSel.text);
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
            <path d="M12 7v6M9 10h6" />
          </svg>
          <span>Save to Vault</span>
        </button>
      ) : null}
      {aiSaveSheet ? (
        <Sheet onClose={() => setAiSaveSheet(null)} label="Save to Vault" testId="ai-save-sheet" className="ai-save-sheet">
          <SheetHeader title="Save to Vault" sub={[book.title, chapterTitle].filter(Boolean).join(" · ")}>
            <button type="button" className="vsheet-round" aria-label="Close" data-testid="ai-save-close" onClick={() => setAiSaveSheet(null)}>{closeIcon}</button>
          </SheetHeader>
          <div className="ai-save-body">
            {aiSaveSheet.quote ? (
              <blockquote className="ai-save-quote"><PassageText text={aiSaveSheet.quote} /></blockquote>
            ) : null}
            <div className="ai-clip-box ai-clip-box-sheet">
              <div className="ai-clip-head"><span className="ai-clip-label">AI</span></div>
              <textarea
                ref={aiSaveTextRef}
                className="ai-clip-edit"
                data-testid="ai-save-text"
                aria-label="AI excerpt"
                rows={2}
                value={aiSaveSheet.text}
                onChange={(event) => {
                  const val = event.target.value;
                  setAiSaveSheet((prev) => (prev ? { ...prev, text: val } : prev));
                  event.currentTarget.style.height = "auto";
                  event.currentTarget.style.height = `${event.currentTarget.scrollHeight}px`;
                }}
              />
            </div>
            <label className="ai-save-label" htmlFor="ai-save-comment">
              <span>Your comment</span>
              <em>Optional</em>
            </label>
            <textarea
              id="ai-save-comment"
              className="ai-save-input"
              data-testid="ai-save-comment"
              rows={3}
              placeholder="Add your thoughts…"
              value={aiSaveSheet.note}
              onChange={(event) => {
                const val = event.target.value;
                setAiSaveSheet((prev) => (prev ? { ...prev, note: val } : prev));
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void confirmAiSave();
                }
              }}
            />
            <button
              type="button"
              className="ai-save-primary"
              data-testid="ai-save-confirm"
              disabled={!aiSaveSheet.text.trim()}
              onClick={() => void confirmAiSave()}
            >
              {aiSaveSheet.origin === "chip" ? "Save to highlight" : "Save to Vault"}
            </button>
          </div>
        </Sheet>
      ) : null}
      {highlightsOpen ? (
        <div className="app" data-testid="highlights" style={{ position: "absolute", inset: 0, zIndex: 20 }}>
          <header className="bar hl-bar">
            <button onClick={() => setHighlightsOpen(false)}>‹ {book.title}</button>
            {onVault ? <button onClick={onVault}>Vault</button> : null}
          </header>
          {!highlights.length && !marginNotes.length ? (
            <main className="hl-empty" data-testid="highlights-empty">
              <div className="hl-empty-glyph" aria-hidden="true"><EmptyBookIcon /></div>
              <h1>No highlights yet</h1>
              <p>Select text or write in the margins to save highlights here.</p>
            </main>
          ) : (
          <main className="empty hl-page">
            <div className="kicker">This {article ? "article" : "book"}</div>
            <h1>Highlights</h1>
            <p className="lede">{highlights.length ? `${highlights.length} passages kept from the pages.` : "No passages kept yet. Select a line in the text."}</p>
            <div className="hl-list">
              {highlights.map((item) => (
                <button key={item.id} className="hl-row" onClick={() => { setHighlightsOpen(false); void jumpTo(item); }}>
                  <span className="hl-row-head">
                    <span className="hl-row-chapter">{item.chapterTitle || ""}</span>
                    {item.createdAt ? <time className="hl-row-date" dateTime={new Date(item.createdAt).toISOString()}>{new Date(item.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</time> : null}
                  </span>
                  {item.text.trim() ? <span className="hl-passage"><PassageText text={item.text} /></span> : null}
                  {item.note?.trim() ? <span className="hl-comment">{item.note}</span> : null}
                  {item.aiClips?.length ? (
                    <span className="hl-ai-clips">
                      {item.aiClips.map((clip) => (
                        <span key={clip.id} className="hl-ai-entry">
                          <span className="ai-clip-box">
                            <span className="ai-clip-head"><span className="ai-clip-label">{item.aiClips!.length >= 2 ? `AI · ${formatClipTime(clip.createdAt)}` : "AI"}</span></span>
                            <span className="ai-clip-body"><PassageText text={clip.text} /></span>
                          </span>
                          {clip.note?.trim() ? <span className="hl-comment">{clip.note}</span> : null}
                        </span>
                      ))}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
            {marginNotes.length ? (
              <section className="margin-notes" data-testid="margin-notes">
                <div className="kicker">Handwritten in the margin · {marginNotes.length}</div>
                <div className="hl-list">
                  {marginNotes.map(({ note, svg, chapter }) => (
                    <button key={note.id} className="margin-note" data-testid="margin-note" onClick={() => void openMarginNote(note)}>
                      <span className="margin-thumb" aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />
                      <span className="margin-note-text"><b>{note.anchor.prefix.replace(/\s+/g, " ").trim().slice(0, 90) || chapter}…</b><span className="note">{chapter}</span></span>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
          </main>
          )}
        </div>
      ) : null}
      {panel && narrow ? (
        <>
          <div className="sheet-backdrop" data-testid="sheet-backdrop" onClick={closePanel} />
          <div className="sheet" data-testid="sheet" data-sheet="" role="dialog" aria-label="Ask about this page">
            <Boundary name="companion" onError={() => setPanel(false)}>{companion}</Boundary>
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * Drag a bottom sheet down by its header to dismiss it (like iOS sheets). Buttons and fields in
 * the header keep working; a short drag springs back.
 */
function startSheetDrag(event: React.PointerEvent<HTMLElement>, onClose: () => void) {
  startDismissDrag(event, ".sheet", onClose);
}

/**
 * Fire once on a real pointerup (touch or mouse) or on click (keyboard / some tests), never twice.
 * iOS Safari often never delivers click after a touch if a parent called preventDefault on mousedown.
 */
let ignoreOutsideUntil = 0;
let ignoreIframeClick = false;

// Where the current press began. A press that began elsewhere (the comment box, which then re-flows the pop)
// must not fire the button that slid under the finger by the time it lifts.
let pressStart: { target: EventTarget | null; at: number } | null = null;
if (typeof window !== "undefined") window.addEventListener("pointerdown", (event) => { pressStart = { target: event.target, at: performance.now() }; }, true);

function activate(fn: () => void) {
  return {
    onPointerUp: (event: React.PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const start = pressStart;
      if (start && performance.now() - start.at < 3000 && start.target instanceof Node && !(event.currentTarget as Node).contains(start.target)) return;
      if ((event.target as HTMLElement).closest("input, textarea") && event.currentTarget !== event.target) return;
      (event.currentTarget as HTMLElement).dataset.acted = String(performance.now());
      event.preventDefault();
      event.stopPropagation();
      // After a pop button fires, the pop can shrink (answer closes). A leftover
      // compatibility click must not land on the iframe and dismiss the chips.
      ignoreIframeClick = true;
      ignoreOutsideUntil = performance.now() + 2000;
      // The pop can re-flow under the finger (Save turns into a check, chips move): the touch's follow-up click
      // must not press whatever lands there, e.g. an AI chip.
      if (event.pointerType !== "mouse") swallowGhostClick(event.clientX, event.clientY, event.currentTarget as Element);
      fn();
    },
    onClick: (event: React.MouseEvent) => {
      const at = Number((event.currentTarget as HTMLElement).dataset.acted || 0);
      if (at && performance.now() - at < 600) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      fn();
    },
  };
}

function startToastDismiss(event: React.PointerEvent<HTMLElement>, onDismiss: () => void) {
  if ((event.target as Element).closest("button")) return;
  const el = event.currentTarget;
  const startX = event.clientX;
  const startY = event.clientY;
  const id = event.pointerId;
  let dx = 0;
  let dy = 0;
  const move = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    dx = e.clientX - startX;
    dy = e.clientY - startY;
    el.style.transform = `translate(calc(-50% + ${dx}px), ${Math.max(0, dy)}px)`;
    el.style.opacity = String(Math.max(0.25, 1 - Math.hypot(dx, dy) / 140));
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    if (Math.hypot(dx, dy) > 40) {
      el.dataset.swiped = "1";
      onDismiss();
    } else {
      el.style.transform = "";
      el.style.opacity = "";
    }
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

function startDismissDrag(event: React.PointerEvent<HTMLElement>, closest: string, onClose: () => void) {
  if ((event.target as Element).closest("button, input, textarea, a, [role=menuitem]")) return;
  const sheet = (event.currentTarget as HTMLElement).closest<HTMLElement>(closest);
  if (!sheet) return;
  const startY = event.clientY;
  const id = event.pointerId;
  let dy = 0;
  sheet.style.transition = "none";
  const move = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    dy = Math.max(0, e.clientY - startY);
    sheet.style.transform = `translateY(${dy}px)`;
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    sheet.style.transition = "";
    if (dy > 70) onClose();
    else sheet.style.transform = "";
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

/** The earlier text could not answer, so the reader decides: nothing after their position is used unless they say so. */
function SpoilerWarning({ onShow, onSkip }: { onShow: () => void; onSkip: () => void }) {
  return (
    <div className="spoiler-warning" data-testid="spoiler-warning" role="alert">
      <p className="spoiler-title">This might contain spoilers. Show anyway?</p>
      <p className="spoiler-sub">What you have read so far does not answer this. Showing it means reading ahead of where you are.</p>
      <div className="spoiler-actions">
        <button type="button" className="spoiler-show" data-testid="spoiler-show" {...activate(onShow)}>Show anyway</button>
        <button type="button" className="spoiler-skip" data-testid="spoiler-skip" {...activate(onSkip)}>Not now</button>
      </div>
    </div>
  );
}

function SpoilerTag() {
  return <span className="spoiler-tag" data-testid="spoiler-tag">May contain spoilers</span>;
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

async function streamAnswer(body: unknown, onDelta: (delta: string) => void, onDone?: (data: { needsLater?: boolean; inputTokens?: number; estimatedTokens?: number; outputTokens?: number; thoughtTokens?: number; firstTokenMs?: number; totalMs?: number; cached?: boolean; model?: string }) => void) {
  const ac = new AbortController();
  let gotToken = false;
  const timer = window.setTimeout(() => { if (!gotToken) ac.abort(); }, 12_000);
  let response: Response;
  try {
    response = await fetch("/api/companion", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ canAskLater: true, ...(body as object) }), signal: ac.signal });
  } catch (error) {
    window.clearTimeout(timer);
    if (ac.signal.aborted && !gotToken) throw new Error("That took too long. Try again.");
    throw error;
  }
  if (!response.ok || !response.body) {
    window.clearTimeout(timer);
    const payload = await response.json().catch(() => ({})) as { message?: string };
    throw new Error(payload.message || "The companion could not answer.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop() || "";
    for (const part of parts) {
      const line = part.split("\n").find((item) => item.startsWith("data:"));
      if (!line) continue;
      const data = JSON.parse(line.slice(5).trim()) as { needsLater?: boolean; delta?: string; error?: string; done?: boolean; inputTokens?: number; estimatedTokens?: number; outputTokens?: number; thoughtTokens?: number; firstTokenMs?: number; totalMs?: number; cached?: boolean; model?: string };
      if (data.error) throw new Error(data.error);
      if (data.delta) {
        gotToken = true;
        window.clearTimeout(timer);
        // Arrival times of streamed chunks (last 200), for the streaming checks.
        const trace = (window.__vellumDeltas ||= []);
        trace.push(Math.round(performance.now()));
        if (trace.length > 200) trace.shift();
        onDelta(data.delta);
      }
      if (data.done) onDone?.(data);
    }
  }
  } catch (error) {
    window.clearTimeout(timer);
    if (ac.signal.aborted && !gotToken) throw new Error("That took too long. Try again.");
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

/** A book's margin-mode text chosen on this device (before it has notes), and whether it was confirmed. */
function readMarginText(bookId: string): { text: MarginText; confirmed: boolean } | null {
  try {
    const raw = JSON.parse(localStorage.getItem(`vellum:margin-text:${bookId}`) || "null");
    if (!raw || typeof raw.size !== "number" || typeof raw.spacing !== "string") return null;
    return { text: { size: raw.size, spacing: raw.spacing }, confirmed: Boolean(raw.confirmed) };
  } catch { return null; }
}
function writeMarginText(bookId: string, text: MarginText) {
  try { localStorage.setItem(`vellum:margin-text:${bookId}`, JSON.stringify({ ...text, confirmed: true })); } catch { /* private mode */ }
}

const MARGIN_KEY = "vellum:margin-mode";
function readMarginMode(): boolean {
  try { return localStorage.getItem(MARGIN_KEY) === "1"; } catch { return false; }
}
function writeMarginMode(on: boolean) {
  try { localStorage.setItem(MARGIN_KEY, on ? "1" : "0"); } catch { /* private mode */ }
}

/** Keep Saved / Undo above the iPad note card, clear of its controls. */
function noteCardToast(style: CSSProperties): CSSProperties {
  const css = style as Record<string, string>;
  const height = parseFloat(css["--note-height"]) || window.innerHeight / 2;
  const bottom = parseFloat(css["--note-bottom"]) || 36;
  const cardTop = window.innerHeight - bottom - height;
  if (cardTop >= 76) return { top: "auto", bottom: height + bottom + 12, zIndex: 71 };
  return { top: "calc(env(safe-area-inset-top) + 12px)", bottom: "auto", zIndex: 71 };
}

/** A kept-passage card docked at the bottom of a phone: the Saved/Undo toast sits just above it instead of over its buttons. */
function toastAbovePop(pop: HTMLElement | null): CSSProperties | null {
  if (!pop || pop.classList.contains("note-sheet")) return null;
  const box = pop.getBoundingClientRect();
  if (!box.height || box.bottom < window.innerHeight - 120 || box.top < 120) return null;
  return { bottom: "auto", top: `${Math.round(box.top - 52)}px` };
}
