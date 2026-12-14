import { useEffect, useMemo, useRef, useState } from "react";
import "./pdf.css";
import { Dimmer } from "../display";
import { ReadingTime, type ReadingPlace } from "../reader/ReadingTime";
import { getMeta, setMeta } from "../storage/db";
import { SyncStatus } from "../sync/SyncStatus";
import { Sheet, SheetHeader, closeIcon } from "../shell/sheet";
import { deleteHighlight, getBook, getHighlight, listHighlights, patchBook, putHighlight, type BookRecord, type Highlight, type Locator, type Settings } from "../storage/db";
import { hasLocalBytes } from "../storage/files";
import { ensureBookBytes } from "../library/importArticle";
import { completePdf } from "../library/importPdf";
import { deviceId, deviceName } from "../sync/device";
import { offerResume, percentLabel } from "../../shared/resume";
import { jumpMaySave } from "../../shared/jump";
import { PDF_FILE } from "../../shared/pdfDoc";
import { THEMES, THEME_ORDER, pickTheme, type ReadingPrefs } from "../reader/prefs";
import { PdfOpenError, openPdf, readOutline, type OutlineEntry } from "./pdfjs";
import { FRACTION_SCALE, pdfProgress } from "./place";
import { PdfView, ZOOM_MAX, ZOOM_MIN, type PdfMode, type PdfPlace, type PdfSelection } from "./view";
import type { PDFDocumentProxy } from "pdfjs-dist";

const MODE_KEY = "vellum:pdf-mode";
const CHROME_HIDE_MS = 3000;


function defaultMode(): PdfMode {
  try {
    const saved = localStorage.getItem(MODE_KEY);
    if (saved === "scroll" || saved === "pages") return saved;
  } catch { /* private mode */ }
  // A phone reads a PDF best fitted to its width and scrolled; iPad and laptop turn pages (a spread when wide).
  return window.innerWidth < 600 ? "scroll" : "pages";
}

function chromeHold(): boolean {
  try { return localStorage.getItem("vellum:chrome-hold") === "1"; } catch { return false; }
}

type Popover =
  | { kind: "select"; sel: PdfSelection }
  | { kind: "mark"; id: string; rect: DOMRect };

export function PdfReaderPage({ book, jump, onBack, settings, prefs, onSettings, onBook }: {
  book: BookRecord;
  jump?: string;
  onBack: () => void;
  onVault?: () => void;
  settings: Settings;
  prefs: ReadingPrefs;
  onSettings: (next: Settings) => void;
  onBook: (next: BookRecord) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<PdfView | null>(null);
  const docRef = useRef<PDFDocumentProxy | null>(null);
  const bookRef = useRef(book);
  bookRef.current = book;
  const [status, setStatus] = useState<{ state: "opening" | "downloading" | "ready" | "error"; message?: string }>({ state: "opening" });
  const [pages, setPages] = useState(book.pages || 0);
  const [place, setPlace] = useState<PdfPlace>(() => book.locator ? { page: book.locator.spineIndex || 0, fraction: (book.locator.charOffset || 0) / FRACTION_SCALE } : { page: 0, fraction: 0 });
  const [mode, setMode] = useState<PdfMode>(defaultMode);
  const [zoom, setZoom] = useState(1);
  const [chrome, setChrome] = useState(true);
  const [panel, setPanel] = useState<null | "contents" | "display" | "marks">(null);
  const [outline, setOutline] = useState<OutlineEntry[] | null>(null);
  const [marks, setMarks] = useState<Highlight[]>([]);
  const [pop, setPop] = useState<Popover | null>(null);
  const [note, setNote] = useState<{ id?: string; sel?: PdfSelection; text: string } | null>(null);
  const [toast, setToast] = useState("");
  const [elsewhere, setElsewhere] = useState<{ locator: Locator; progress: number } | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const dismissedAt = useRef(0);
  const moved = useRef(false);
  // Visiting a highlight: the place saved before the jump, kept until the reader reads on to it, goes back, or picks "Continue here".
  const visit = useRef<{ locator?: Locator; progress: number } | null>(null);
  const [visitBack, setVisitBack] = useState<number | null>(null);
  function beginVisit() {
    if (!visit.current) {
      visit.current = { locator: placeRef.current.locator ?? bookRef.current.locator, progress: placeRef.current.progress };
      setVisitBack(visit.current.progress);
    }
  }
  function endVisit() {
    visit.current = null;
    setVisitBack(null);
  }
  function backFromVisit() {
    const held = visit.current;
    if (!held) return;
    endVisit();
    const loc = held.locator;
    viewRef.current?.goTo(loc?.spineIndex ?? 0, (loc?.charOffset || 0) / FRACTION_SCALE);
  }
  function continueHere() {
    const view = viewRef.current;
    if (!visit.current || !view) return;
    endVisit();
    moved.current = true;
    const here = view.current;
    void persist(here, pdfProgress(here.page, here.fraction, view.pageCount));
  }
  const placeRef = useRef<{ locator?: Locator; progress: number }>({ locator: book.locator, progress: book.progress || 0 });
  const outlineRef = useRef<OutlineEntry[]>([]);
  /** Words on each page, counted once in the background after the first paint and kept on this device. */
  const [pageWords, setPageWords] = useState<number[] | null>(null);
  const night = THEMES[prefs.theme]?.night || false;

  // ---- open ----
  useEffect(() => {
    let gone = false;
    const started = performance.now();
    (async () => {
      const local = await hasLocalBytes(book.id, PDF_FILE).catch(() => false);
      if (!local) setStatus({ state: "downloading" });
      const bytes = await ensureBookBytes(book);
      if (gone) return;
      if (!bytes) {
        setStatus({ state: "error", message: navigator.onLine ? "This PDF isn't in your cloud yet. Open it on the device you added it from, so it can upload." : "This PDF is in your cloud. Connect to the internet once to download it." });
        return;
      }
      let doc: PDFDocumentProxy;
      try { doc = await openPdf(bytes); } catch (error) {
        if (!gone) setStatus({ state: "error", message: error instanceof PdfOpenError ? error.message : "This PDF could not be opened." });
        return;
      }
      if (gone) { void doc.loadingTask.destroy(); return; }
      docRef.current = doc;
      const first = (await doc.getPage(1)).getViewport({ scale: 1 });
      if (gone || !hostRef.current) return;
      setPages(doc.numPages);
      const startPlace = jumpPlace.current || place;
      const view = new PdfView(hostRef.current, doc, { w: first.width, h: first.height }, {
        mode,
        start: startPlace,
        onPlace: (next) => { setPlace(next); remember(next); },
        onTap: (zone) => {
          if (zone === "middle") setChrome((value) => !value);
          else setChrome(false);
          setPop(null);
        },
        onZoom: setZoom,
        onSelect: (sel) => setPop((old) => (sel ? { kind: "select", sel } : old?.kind === "select" ? null : old)),
        onMarkTap: (id, rect) => setPop({ kind: "mark", id, rect }),
        onFirstPaint: () => {
          window.__vellumPerf = { ...(window.__vellumPerf || {}), readerOpenMs: Math.round(performance.now() - started) };
          setStatus({ state: "ready" });
        },
      });
      viewRef.current = view;
      (window as unknown as { __vellumPdf?: PdfView }).__vellumPdf = view; // for tests and debugging
      view.setDim(night);
      // Fill in what a Share-sheet PDF lacks (cover, page count, title) once the page is up.
      window.setTimeout(() => {
        if (gone) return;
        void completePdf(bookRef.current, doc).then((next) => { if (next && !gone) onBook(next); }).catch(() => undefined);
        void readOutline(doc).then((entries) => { if (!gone) { outlineRef.current = entries; setOutline(entries); } }).catch(() => setOutline([]));
      }, 600);
      // Reading time: word counts per page, after opening, a few pages at a time so nothing waits on them.
      window.setTimeout(() => { if (!gone) void countWords(doc, () => gone); }, 1500);
    })();
    return () => {
      gone = true;
      viewRef.current?.destroy();
      viewRef.current = null;
      void docRef.current?.loadingTask.destroy();
      docRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  useEffect(() => { viewRef.current?.setDim(night); }, [night]);

  // ---- kept passages ----
  const jumpPlace = useRef<PdfPlace | null>(null);
  const [flashId, setFlashId] = useState("");
  useEffect(() => {
    let gone = false;
    const load = async () => {
      const rows = await listHighlights(book.id).catch(() => []);
      if (!gone) setMarks(rows);
    };
    void load();
    const onSynced = (event: Event) => { if ((event as CustomEvent).detail?.highlights) void load(); };
    window.addEventListener("vellum:synced", onSynced);
    return () => { gone = true; window.removeEventListener("vellum:synced", onSynced); };
  }, [book.id]);
  useEffect(() => {
    if (!jump) return;
    void getHighlight(jump).then((item) => {
      if (!item || item.bookId !== book.id) return;
      jumpPlace.current = { page: item.spineIndex, fraction: 0 };
      beginVisit();
      viewRef.current?.goTo(item.spineIndex, 0);
      setFlashId(item.id);
      window.setTimeout(() => setFlashId(""), 1800);
    });
  }, [jump, book.id]);
  useEffect(() => {
    viewRef.current?.setMarks(marks.filter((item) => !item.kind).map((item) => ({ id: item.id, page: item.spineIndex, start: item.start, end: item.end, flash: item.id === flashId })));
  }, [marks, flashId, status.state]);

  // ---- reading place ----
  const saveTimer = useRef(0);
  function remember(next: PdfPlace) {
    const total = viewRef.current?.pageCount || pages || 1;
    const progress = pdfProgress(next.page, next.fraction, total);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void persist(next, progress), 700);
  }
  async function persist(next: PdfPlace, progress: number) {
    const last = placeRef.current.locator;
    const offset = Math.round(next.fraction * FRACTION_SCALE);
    if (last && last.spineIndex === next.page && Math.abs((last.charOffset || 0) - offset) < 40) return;
    if (!moved.current && !visit.current) return; // opening at the saved place (or another device's) is not reading on
    if (visit.current) {
      // After a highlight jump the saved place is left alone until he reads on to it (or past it), or picks "Continue here".
      if (!jumpMaySave(moved.current ? "move" : "jump", visit.current.progress, progress)) return;
      endVisit();
    }
    const current = bookRef.current;
    const resume = current.read === false && Math.abs(progress - current.progress) > 0.001 ? { read: undefined } : {};
    const locator: Locator = { spineIndex: next.page, charOffset: offset, chapterTitle: sectionAt(next.page) || `Page ${next.page + 1}`, at: Date.now(), device: deviceName(), deviceId: deviceId() };
    placeRef.current = { locator, progress };
    setElsewhere(null);
    onBook({ ...current, progress, locator, ...resume });
    await patchBook(current.id, { progress, locator, ...resume });
  }
  // Leaving (or the app going to the background) writes the place at once.
  useEffect(() => {
    const flush = () => {
      if (!saveTimer.current || !viewRef.current) return;
      window.clearTimeout(saveTimer.current);
      saveTimer.current = 0;
      const here = viewRef.current.current;
      void persist(here, pdfProgress(here.page, here.fraction, viewRef.current.pageCount));
    };
    const onHide = () => { if (document.visibilityState === "hidden") flush(); };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);
    return () => { flush(); document.removeEventListener("visibilitychange", onHide); window.removeEventListener("pagehide", flush); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function countWords(doc: PDFDocumentProxy, gone: () => boolean) {
    const key = "pdf-words:" + book.id;
    const kept = await getMeta<number[]>(key).catch(() => undefined);
    if (kept && kept.length === doc.numPages) { if (!gone()) setPageWords(kept); return; }
    const counts: number[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      if (gone()) return;
      try {
        const content = await (await doc.getPage(i)).getTextContent();
        const text = content.items.map((item) => ("str" in item ? item.str : "")).join(" ");
        counts.push((text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length);
      } catch { counts.push(0); }
      if (i % 8 === 0) await new Promise((done) => window.setTimeout(done, 0));
    }
    if (gone()) return;
    setPageWords(counts);
    void setMeta(key, counts).catch(() => undefined);
  }

  function readingPlace(): ReadingPlace | null {
    if (!pageWords || !pageWords.length) return null;
    const total = pageWords.reduce((a, b) => a + b, 0);
    if (!total) return null;
    const page = Math.min(place.page, pageWords.length - 1);
    const here = pageWords.slice(0, page).reduce((a, b) => a + b, 0) + (place.fraction || 0) * pageWords[page];
    const entries = outline || [];
    let chapterLeft: number | null = null;
    if (entries.length) {
      const next = entries.find((entry) => entry.page > page);
      const end = next ? pageWords.slice(0, Math.min(next.page, pageWords.length)).reduce((a, b) => a + b, 0) : total;
      chapterLeft = Math.max(0, end - here);
    }
    return { words: here, bookLeft: Math.max(0, total - here), chapterLeft, tick: page };
  }

  function sectionAt(page: number): string {
    let title = "";
    for (const entry of outlineRef.current) if (entry.page <= page) title = entry.title; else break;
    return title;
  }

  // Another device read on: offer (never force) to go there.
  useEffect(() => {
    if (status.state !== "ready") return;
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
  }, [status.state, book.id]);

  // ---- chrome ----
  useEffect(() => {
    if (!chrome || panel || pop || note || chromeHold()) return;
    const timer = window.setTimeout(() => setChrome(false), CHROME_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [chrome, panel, pop, note, place.page]);

  // ---- keyboard (laptop, iPad keyboard) ----
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target?.closest?.("input, textarea, [contenteditable=true]") || panel || note) return;
      const view = viewRef.current;
      if (!view) return;
      moved.current = true;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && (event.key === "=" || event.key === "+")) { event.preventDefault(); view.zoomBy(1.25); return; }
      if (mod && event.key === "-") { event.preventDefault(); view.zoomBy(0.8); return; }
      if (mod && event.key === "0") { event.preventDefault(); view.setZoom(1); return; }
      if (mod || event.altKey) return;
      if (event.key === "ArrowRight" || event.key === "PageDown" || (event.key === " " && !event.shiftKey)) {
        if (view.mode === "scroll" && (event.key === "ArrowRight")) return;
        event.preventDefault(); view.turn(1); setPop(null);
      } else if (event.key === "ArrowLeft" || event.key === "PageUp" || (event.key === " " && event.shiftKey)) {
        if (view.mode === "scroll" && (event.key === "ArrowLeft")) return;
        event.preventDefault(); view.turn(-1); setPop(null);
      } else if (event.key === "Home") { event.preventDefault(); view.goTo(0); }
      else if (event.key === "End") { event.preventDefault(); view.goTo(view.pageCount - 1); }
      else if (event.key === "Escape") { if (pop) setPop(null); else if (zoom > 1) view.setZoom(1); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [panel, note, pop, zoom]);

  function flashToast(text: string) {
    setToast(text);
    window.setTimeout(() => setToast((value) => (value === text ? "" : value)), 2400);
  }

  // ---- keep a passage ----
  function contextOf(page: number, start: number, end: number) {
    const text = viewRef.current?.textOf(page) || "";
    return { prefix: text.slice(Math.max(0, start - 32), start), suffix: text.slice(end, end + 32) };
  }
  async function keep(sel: PdfSelection, noteText?: string): Promise<Highlight> {
    const current = bookRef.current;
    const section = sectionAt(sel.page);
    const item: Highlight = {
      id: crypto.randomUUID(),
      bookId: current.id,
      spineIndex: sel.page,
      start: sel.start,
      end: sel.end,
      text: sel.text,
      chapterTitle: section ? `${section} · p. ${sel.page + 1}` : `Page ${sel.page + 1}`,
      createdAt: Date.now(),
      href: PDF_FILE,
      ...contextOf(sel.page, sel.start, sel.end),
      sourceTitle: current.title,
      sourceAuthor: current.author,
      sourceKind: "book",
      note: noteText?.trim() || undefined,
    };
    await putHighlight(item);
    setMarks((rows) => [...rows, item]);
    document.getSelection()?.removeAllRanges();
    setPop(null);
    return item;
  }
  async function highlight(sel: PdfSelection) {
    await keep(sel);
    flashToast("Saved to your Vault");
  }
  async function saveNote() {
    if (!note) return;
    if (note.id) {
      const row = marks.find((item) => item.id === note.id);
      if (row) {
        const next = { ...row, note: note.text.trim() || undefined, updatedAt: Date.now() };
        await putHighlight(next);
        setMarks((rows) => rows.map((item) => (item.id === row.id ? next : item)));
      }
      flashToast("Note saved");
    } else if (note.sel) {
      await keep(note.sel, note.text);
      flashToast("Saved to your Vault");
    }
    setNote(null);
  }
  async function removeMark(id: string) {
    setPop(null);
    await deleteHighlight(id); // to the Bin; the app-wide Undo appears
    setMarks((rows) => rows.filter((item) => item.id !== id));
  }
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); flashToast("Copied"); } catch { flashToast("Copy isn't allowed here"); }
    setPop(null);
  }

  function goTo(page: number) {
    setPanel(null);
    viewRef.current?.goTo(page, 0);
    moved.current = true;
  }
  function chooseMode(next: PdfMode) {
    setMode(next);
    try { localStorage.setItem(MODE_KEY, next); } catch { /* private mode */ }
    viewRef.current?.setMode(next);
  }

  const pageCount = pages || 1;
  const shownPage = scrub ?? place.page;
  const kept = useMemo(() => marks.filter((item) => !item.kind).sort((a, b) => a.spineIndex - b.spineIndex || a.start - b.start), [marks]);
  const markRow = pop?.kind === "mark" ? marks.find((item) => item.id === pop.id) : undefined;

  const popStyle = (rect: DOMRect): React.CSSProperties => {
    const width = 260;
    const left = Math.min(window.innerWidth - width / 2 - 10, Math.max(width / 2 + 10, rect.left + rect.width / 2));
    // Below the words on touch (iOS puts its own menu above); above on a laptop.
    const coarse = matchMedia("(pointer: coarse)").matches;
    const below = coarse ? rect.bottom + 14 : rect.top - 56;
    const top = below < 70 ? rect.bottom + 14 : below > window.innerHeight - 70 ? Math.max(70, rect.top - 60) : below;
    return { left, top };
  };

  return (
    <div className="reader pdf-reader" data-theme={prefs.theme} data-testid="reader" data-kind="pdf" data-mode={mode}>
      <Dimmer />
      <div className="safe-top" aria-hidden="true" />
      <header className={`reader-bar${chrome ? " shown" : ""}`} data-testid="reader-bar" aria-hidden={chrome ? undefined : true}>
        <button className="bar-back" onClick={onBack} aria-label="Library" tabIndex={chrome ? undefined : -1}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4L6.5 10l6 6" /></svg><span>Library</span>
        </button>
        <div className="chapter" data-testid="pdf-title">{book.title}</div>
        <div className="reader-actions">
          <SyncStatus dotOnly />
          <button aria-label="Contents" title="Contents" tabIndex={chrome ? undefined : -1} onClick={() => { setPop(null); setPanel("contents"); }}>
            <svg viewBox="0 0 22 22" aria-hidden="true"><path d="M4 6h14M4 11h14M4 16h9" /></svg>
          </button>
          <button className="aa" aria-label="Display" title="Pages, zoom and theme" data-testid="pdf-display" tabIndex={chrome ? undefined : -1} onClick={() => { setPop(null); setPanel("display"); }}>Aa</button>
          <button aria-label="Highlights" title="Highlights" tabIndex={chrome ? undefined : -1} onClick={() => { setPop(null); setPanel("marks"); }}>
            <svg viewBox="0 0 22 22" aria-hidden="true"><path d="M6 3.5h10v15l-5-3.5-5 3.5z" /></svg>
          </button>
        </div>
      </header>
      <div className="pdf-body" onPointerDown={() => { moved.current = true; }} onWheel={() => { moved.current = true; }} onTouchStart={() => { moved.current = true; }}>
        <div ref={hostRef} className="pdf-scroll" data-testid="pdf-scroll" tabIndex={-1} />
        {status.state !== "ready" ? (
          <div className={`opening-status pdf-status${status.state === "error" ? " error" : ""}`} data-testid="content-loading" role="status">
            {status.state === "downloading" ? "Downloading from your cloud…" : status.state === "error" ? status.message : "Opening"}
            {status.state === "error" ? <button className="btn" onClick={onBack}>Back to Library</button> : null}
          </div>
        ) : null}
        {zoom > 1.01 ? (
          <button className="pdf-zoom-chip" data-testid="pdf-zoom-chip" onClick={() => viewRef.current?.setZoom(1)} aria-label="Fit the page">{Math.round(zoom * 100)}% · Fit</button>
        ) : null}
      </div>
      <ReadingTime ready={status.state === "ready"} place={readingPlace()} />
      <footer className={`reader-foot pdf-foot${chrome ? " shown" : ""}`}>
        {chrome && pageCount > 1 ? (
          <input className="pdf-scrub" type="range" min={1} max={pageCount} step={1} value={shownPage + 1} aria-label="Page" data-testid="pdf-scrub"
            style={{ "--fill": `${(shownPage / Math.max(1, pageCount - 1)) * 100}%` } as React.CSSProperties}
            onChange={(event) => setScrub(Number(event.target.value) - 1)}
            onPointerUp={() => { if (scrub !== null) { goTo(scrub); setScrub(null); } }}
            onKeyUp={() => { if (scrub !== null) { goTo(scrub); setScrub(null); } }}
            onBlur={() => { if (scrub !== null) { goTo(scrub); setScrub(null); } }} />
        ) : <div className="meter" data-testid="progress"><i style={{ width: `${Math.max(2, Math.round(pdfProgress(place.page, place.fraction, pageCount) * 100))}%` }} /></div>}
        <div className="page-label" data-testid="page-label">{status.state === "ready" || pages ? `Page ${shownPage + 1} of ${pageCount}` : "Opening"}</div>
      </footer>

      {pop?.kind === "select" ? (
        <div className="pdf-pop" role="toolbar" aria-label="Selection" data-testid="pdf-pop" style={popStyle(pop.sel.rect)} onPointerDown={(event) => event.preventDefault()}>
          <button onClick={() => void highlight(pop.sel)} data-testid="pdf-highlight"><i className="swatch" aria-hidden="true" />Highlight</button>
          <button onClick={() => { setNote({ sel: pop.sel, text: "" }); setPop(null); }} data-testid="pdf-note">Note</button>
          <button onClick={() => void copy(pop.sel.text)}>Copy</button>
        </div>
      ) : null}
      {pop?.kind === "mark" && markRow ? (
        <div className="pdf-pop" role="toolbar" aria-label="Kept passage" data-testid="pdf-mark-pop" style={popStyle(pop.rect)}>
          <button onClick={() => { setNote({ id: markRow.id, text: markRow.note || "" }); setPop(null); }}>{markRow.note ? "Edit note" : "Note"}</button>
          <button onClick={() => void copy(markRow.text)}>Copy</button>
          <button className="danger" onClick={() => void removeMark(markRow.id)} data-testid="pdf-mark-remove">Remove</button>
        </div>
      ) : null}

      {note ? (
        <Sheet onClose={() => setNote(null)} label="Note" testId="pdf-note-sheet" stacked={false}>
          <SheetHeader title="Note">
            <button className="vsheet-round" aria-label="Close" onClick={() => setNote(null)}>{closeIcon}</button>
          </SheetHeader>
          <blockquote className="pdf-note-quote">{note.sel?.text || marks.find((item) => item.id === note.id)?.text}</blockquote>
          <textarea className="pdf-note-field" autoFocus value={note.text} placeholder="What do you make of it? #tags work here" onChange={(event) => setNote({ ...note, text: event.target.value })}
            onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void saveNote(); }} data-testid="pdf-note-field" />
          <div className="pdf-sheet-actions"><button className="btn primary" onClick={() => void saveNote()} data-testid="pdf-note-save">Save</button></div>
        </Sheet>
      ) : null}

      {panel === "contents" ? (
        <Sheet onClose={() => setPanel(null)} label="Contents" testId="toc" stacked={false}>
          <SheetHeader title="Contents" sub={`${pageCount} pages`}>
            <button className="vsheet-round" aria-label="Close" onClick={() => setPanel(null)}>{closeIcon}</button>
          </SheetHeader>
          <GoToPage pages={pageCount} current={place.page} onGo={goTo} />
          {outline === null ? <p className="note pdf-empty">Reading the contents…</p> : outline.length ? (
            <ol className="pdf-toc">
              {outline.map((entry, i) => (
                <li key={i} style={{ paddingLeft: `${entry.depth * 16}px` }}>
                  <button className={sectionAt(place.page) === entry.title && entry.page <= place.page ? "on" : ""} onClick={() => goTo(entry.page)}>
                    <span>{entry.title}</span><small>{entry.page + 1}</small>
                  </button>
                </li>
              ))}
            </ol>
          ) : <p className="note pdf-empty">This PDF has no contents list. Go to a page by number above.</p>}
        </Sheet>
      ) : null}

      {panel === "display" ? (
        <Sheet onClose={() => setPanel(null)} label="Display" testId="pdf-display-sheet" stacked={false}>
          <SheetHeader title="Display">
            <button className="vsheet-round" aria-label="Close" onClick={() => setPanel(null)}>{closeIcon}</button>
          </SheetHeader>
          <div className="pdf-set">
            <span className="pdf-set-label">Layout</span>
            <div className="pdf-seg" role="radiogroup" aria-label="Layout">
              <button role="radio" aria-checked={mode === "scroll"} className={mode === "scroll" ? "on" : ""} onClick={() => chooseMode("scroll")} data-testid="pdf-mode-scroll">Scroll</button>
              <button role="radio" aria-checked={mode === "pages"} className={mode === "pages" ? "on" : ""} onClick={() => chooseMode("pages")} data-testid="pdf-mode-pages">Pages</button>
            </div>
          </div>
          <div className="pdf-set">
            <span className="pdf-set-label">Zoom</span>
            <div className="pdf-zoom">
              <button aria-label="Zoom out" disabled={zoom <= ZOOM_MIN + 0.01} onClick={() => viewRef.current?.zoomBy(0.8)}>−</button>
              <output data-testid="pdf-zoom">{Math.round(zoom * 100)}%</output>
              <button aria-label="Zoom in" disabled={zoom >= ZOOM_MAX - 0.01} onClick={() => viewRef.current?.zoomBy(1.25)}>+</button>
              <button className="fit" disabled={zoom <= 1.01} onClick={() => viewRef.current?.setZoom(1)}>Fit</button>
            </div>
          </div>
          <div className="pdf-set">
            <span className="pdf-set-label">Theme</span>
            <div className="themes pdf-themes" role="radiogroup" aria-label="Theme">
              {THEME_ORDER.map((id) => {
                const theme = THEMES[id];
                return (
                  <button key={id} type="button" role="radio" aria-checked={prefs.theme === id} aria-label={theme.label} className={prefs.theme === id ? "theme on" : "theme"}
                    style={{ background: theme.paper, color: theme.read, borderColor: theme.line }} onClick={() => onSettings(pickTheme(settings, id))}>
                    <span>Aa</span><small>{theme.label}</small>
                  </button>
                );
              })}
            </div>
          </div>
          <p className="note pdf-hint">{matchMedia("(pointer: coarse)").matches ? "Pinch or double-tap to zoom. Press and hold on text to highlight it." : "Pinch the trackpad or press ⌘ + / ⌘ − to zoom. Select text to highlight it."}</p>
        </Sheet>
      ) : null}

      {panel === "marks" ? (
        <Sheet onClose={() => setPanel(null)} label="Highlights" testId="pdf-marks" stacked={false}>
          <SheetHeader title="Highlights" sub={kept.length ? `${kept.length} in this PDF` : undefined}>
            <button className="vsheet-round" aria-label="Close" onClick={() => setPanel(null)}>{closeIcon}</button>
          </SheetHeader>
          {kept.length ? (
            <ul className="pdf-kept">
              {kept.map((item) => (
                <li key={item.id}>
                  <button onClick={() => { beginVisit(); goTo(item.spineIndex); setFlashId(item.id); window.setTimeout(() => setFlashId(""), 1800); }}>
                    <small>Page {item.spineIndex + 1}</small>
                    <span>{item.text}</span>
                    {item.note ? <em>{item.note}</em> : null}
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="note pdf-empty">Select text on a page and tap Highlight. It goes to your Vault with the page number.</p>}
        </Sheet>
      ) : null}

      {elsewhere ? (
        <div className="resume" role="status" data-testid="resume">
          <div className="resume-text">
            <strong>Continue on page {elsewhere.locator.spineIndex + 1}?</strong>
            <span>{elsewhere.locator.device ? `From your ${elsewhere.locator.device}` : ""}</span>
          </div>
          <div className="resume-actions">
            <button className="resume-stay" onClick={() => { dismissedAt.current = elsewhere.locator.at || Date.now(); setElsewhere(null); }}>Stay</button>
            <button className="resume-go" onClick={() => {
              const there = elsewhere;
              dismissedAt.current = there.locator.at || Date.now();
              setElsewhere(null);
              placeRef.current = { locator: there.locator, progress: there.progress };
              moved.current = false;
              viewRef.current?.goTo(there.locator.spineIndex, (there.locator.charOffset || 0) / FRACTION_SCALE);
            }}>Continue</button>
          </div>
        </div>
      ) : null}
      {visitBack !== null && !elsewhere ? (
        <div className="resume jump-back" role="status" data-testid="jump-back">
          <div className="resume-actions">
            <button className="resume-go" data-testid="jump-back-go" onClick={backFromVisit}>← {visitBack >= 0.005 ? `Back to ${percentLabel(visitBack)}` : "Back to where you were"}</button>
            <button className="resume-stay" data-testid="jump-continue" onClick={continueHere}>Continue here</button>
          </div>
        </div>
      ) : null}
      {toast ? <div className="toast pdf-toast" role="status" data-testid="toast">{toast}</div> : null}
    </div>
  );
}

function GoToPage({ pages, current, onGo }: { pages: number; current: number; onGo: (page: number) => void }) {
  const [value, setValue] = useState("");
  return (
    <form className="pdf-goto" onSubmit={(event) => { event.preventDefault(); const n = Number(value); if (n >= 1 && n <= pages) onGo(n - 1); }}>
      <label>
        <span>Go to page</span>
        <input type="number" inputMode="numeric" min={1} max={pages} placeholder={String(current + 1)} value={value} onChange={(event) => setValue(event.target.value)} data-testid="pdf-goto" />
      </label>
      <button className="btn" type="submit" disabled={!value}>Go</button>
    </form>
  );
}
