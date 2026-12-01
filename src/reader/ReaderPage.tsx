import { useEffect, useRef, useState } from "react";
import { chipsFor, isLocalIntent, type Intent } from "../../shared/chips";
import { bookFraction } from "../../shared/pages";
import { lookup, synonymsFor } from "../dict/lookup";
import { assetHrefs, chapterPlain, extractBody, resolveAsset, rewriteHrefs, sanitize, splitHtml } from "../formats/epub/html";
import { openBuffer, readBytes, readText } from "../session";
import { listHighlights, putBook, putHighlight, type BookRecord, type Highlight, type Settings } from "../storage/db";
import { loadBytes } from "../storage/files";
import { layoutFrame, offsetFromPage, offsetsOf, pageFromOffset, paintHighlights, rangeFromOffsets, readerDocument, showPage, surrounding, COLUMN_GAP } from "./engine";

type Selection = { text: string; start: number; end: number; x: number; y: number; bottom: number };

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
  onSettings,
  onBack,
  onBook,
}: {
  book: BookRecord;
  settings: Settings;
  onSettings: (settings: Settings) => void;
  onBack: () => void;
  onBook: (book: BookRecord) => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [spineIndex, setSpineIndex] = useState(book.locator?.spineIndex || 0);
  const [page, setPage] = useState(0);
  const [pages, setPages] = useState(1);
  const [chapterTitle, setChapterTitle] = useState(book.locator?.chapterTitle || book.spine[0]?.title || "");
  const [ready, setReady] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [intent, setIntent] = useState<Intent | null>(null);
  const [answer, setAnswer] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [panel, setPanel] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [notice, setNotice] = useState("");
  const [aiReady, setAiReady] = useState<boolean | null>(null);
  const narrow = useNarrow();
  const layout = useRef({ column: 1, gap: COLUMN_GAP, chars: 1 });
  const cache = useRef(new Map<number, string>());
  const pageRef = useRef(page);
  pageRef.current = page;

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !ready) return;
    const observer = new ResizeObserver(() => {
      if (!frame.contentDocument?.getElementById("flow")) return;
      const measured = layoutFrame(frame);
      if (Math.abs(measured.column - layout.current.column) < 2) return;
      layout.current = { ...layout.current, column: measured.column, gap: measured.gap };
      const next = Math.min(pageRef.current, Math.max(0, measured.pages - 1));
      showPage(frame, next, measured.column, measured.gap);
      setPages(measured.pages);
      setPage(next);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [ready]);

  useEffect(() => {
    listHighlights(book.id).then(setHighlights).catch(() => setHighlights([]));
  }, [book.id]);

  useEffect(() => {
    fetch("/api/health").then((response) => response.json()).then((body: { companion?: boolean }) => setAiReady(Boolean(body.companion))).catch(() => setAiReady(false));
  }, []);

  useEffect(() => {
    let cancel = false;
    const started = performance.now();
    setReady(false);
    (async () => {
      const bytes = await loadBytes(book.id, "book.epub");
      if (!bytes || cancel) return;
      await openBuffer(book.id, bytes);
      if (cancel) return;
      await showChapter(spineIndex, book.locator?.spineIndex === spineIndex ? book.locator.charOffset : 0, started);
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
      } else if (event.key === "Escape") onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  async function chapterHtml(index: number): Promise<string> {
    const cached = cache.current.get(index);
    if (cached) return cached;
    const item = book.spine[index];
    if (!item) return "";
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
      readText(book.id, book.spine[index + 1].href).then((next) => cache.current.set(index + 1, sanitize(extractBody(next)))).catch(() => undefined);
    }
    return html;
  }

  async function showChapter(index: number, offset: number, started = performance.now(), prefs = settings) {
    const frame = frameRef.current;
    if (!frame) return;
    const html = await chapterHtml(index);
    const plain = chapterPlain(html);
    const chunks = splitHtml(html);
    const ratio = plain.length ? offset / plain.length : 0;
    const chunk = chunks[Math.min(chunks.length - 1, Math.floor(ratio * chunks.length))] || chunks[0];
    const title = book.spine[index]?.title || `Chapter ${index + 1}`;
    setChapterTitle(title);
    setSpineIndex(index);
    frame.srcdoc = readerDocument(chunk.html, prefs.theme, prefs.fontSize);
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
          const nextPage = pageFromOffset(offset, plain.length, localPages);
          showPage(frame, nextPage, measured.column, measured.gap);
          setPages(localPages);
          setPage(nextPage);
          apply(frame);
          setReady(true);
          window.__vellumPerf = { ...(window.__vellumPerf || {}), openMs: Math.round(performance.now() - started) };
          void remember(index, offset, title, plain.length);
          resolve();
        };
        place();
      };
    });
  }

  function apply(frame: HTMLIFrameElement) {
    const root = frame.contentDocument?.getElementById("flow");
    if (!root) return;
    const ranges = highlights.filter((item) => item.spineIndex === spineIndex).map((item) => rangeFromOffsets(root, item.start, item.end)).filter((range): range is Range => Boolean(range));
    paintHighlights(frame, ranges);
    const doc = frame.contentDocument;
    if (!doc) return;
    const report = () => {
      const sel = doc.getSelection();
      const text = sel?.toString().trim() || "";
      if (!text || !sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      const box = frame.getBoundingClientRect();
      const offsets = offsetsOf(root, range);
      const next = { text, ...offsets, x: box.left + rect.left, y: box.top + rect.top, bottom: box.top + rect.bottom };
      setSelection(next);
      setPanel(true);
      const chips = chipsFor(text);
      if (chips[0].id === "meaning") {
        setIntent("meaning");
        void answerLocal("meaning", text);
      } else {
        setIntent(null);
        setAnswer("");
      }
    };
    doc.addEventListener("mouseup", report);
    doc.addEventListener("touchend", () => window.setTimeout(report, 30));
    doc.addEventListener("click", (event) => {
      const target = event.target as HTMLElement;
      if (doc.getSelection()?.toString().trim()) return;
      const x = event.clientX;
      const width = doc.documentElement.clientWidth;
      if (x < width * 0.28) void turn(-1);
      else if (x > width * 0.72) void turn(1);
      else target;
    });
  }

  async function turn(delta: number) {
    const frame = frameRef.current;
    if (!frame || !ready) return;
    const started = performance.now();
    let next = page + delta;
    if (next < 0) {
      if (spineIndex === 0) return;
      await showChapter(spineIndex - 1, Number.MAX_SAFE_INTEGER);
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
    const offset = offsetFromPage(next, layout.current.chars, pages);
    void remember(spineIndex, offset, chapterTitle, layout.current.chars);
    window.__vellumPerf = { ...(window.__vellumPerf || {}), turnMs: Math.round(performance.now() - started) };
  }

  async function remember(index: number, offset: number, title: string, chars: number) {
    const before = book.spine.slice(0, index).reduce((sum, item) => sum + item.chars, 0);
    const total = book.spine.reduce((sum, item) => sum + item.chars, 0) || 1;
    const progress = bookFraction(before, chars, offset, total);
    const next = { ...book, progress, locator: { spineIndex: index, charOffset: offset, chapterTitle: title } };
    onBook(next);
    await putBook(next);
  }

  async function answerLocal(kind: Intent, text: string) {
    const word = text.trim();
    if (kind === "synonyms") {
      const list = synonymsFor(word);
      setAnswer(list.length ? list.join(", ") : "No synonyms are stored for this word.");
      setStreaming(false);
      return;
    }
    const entry = await lookup(word);
    if (!entry) {
      setAnswer("This word is not in the offline dictionary.");
      return;
    }
    if (kind === "sentence") setAnswer(entry.e || `“${word}” appears here in the sense of ${entry.d}`);
    else setAnswer(entry.d);
    setStreaming(false);
  }

  async function ask(kind: Intent, text: string, freeform?: string) {
    setIntent(kind);
    setPanel(true);
    if (isLocalIntent(kind)) {
      await answerLocal(kind, text);
      return;
    }
    if (aiReady === false) {
      setAnswer("AI not configured.");
      setStreaming(false);
      setNotice("");
      return;
    }
    setAnswer("");
    setStreaming(true);
    setNotice("");
    const root = frameRef.current?.contentDocument?.getElementById("flow");
    const around = root && selection ? surrounding(root, selection.start, selection.end) : root?.innerText.slice(0, 1200) || "";
    try {
      await streamAnswer({
        intent: kind,
        bookTitle: book.title,
        bookAuthor: book.author,
        chapterTitle,
        selectedText: text,
        surroundingText: around,
        question: freeform,
      }, (delta) => setAnswer((current) => current + delta));
    } catch (error) {
      const message = error instanceof Error ? error.message : "The companion could not answer.";
      if (message === "AI not configured.") setAnswer(message);
      else setNotice(message);
    } finally {
      setStreaming(false);
    }
  }

  async function saveHighlight() {
    if (!selection) return;
    const highlight: Highlight = {
      id: crypto.randomUUID(),
      bookId: book.id,
      spineIndex,
      start: selection.start,
      end: selection.end,
      text: selection.text,
      chapterTitle,
      createdAt: Date.now(),
    };
    await putHighlight(highlight);
    const next = [...highlights, highlight];
    setHighlights(next);
    const frame = frameRef.current;
    const root = frame?.contentDocument?.getElementById("flow");
    if (frame && root) {
      const ranges = next.filter((item) => item.spineIndex === spineIndex).map((item) => rangeFromOffsets(root, item.start, item.end)).filter((range): range is Range => Boolean(range));
      paintHighlights(frame, ranges);
    }
  }

  const chips = selection ? chipsFor(selection.text) : [];
  const shown = answer || (aiReady === false && chips[0] && !isLocalIntent(chips[0].id) ? "AI not configured." : "");
  const popoverTop = selection ? Math.max(8, selection.y - 132) : 0;

  return (
    <div className="reader" data-theme={settings.theme} data-testid="reader">
      <header className="reader-bar">
        <button onClick={onBack}>‹ Library</button>
        <div className="chapter">{chapterTitle}</div>
        <div className="reader-actions">
          <button onClick={() => { setTocOpen((value) => !value); setSettingsOpen(false); }}>Contents</button>
          <button className={settingsOpen ? "on" : ""} onClick={() => { setSettingsOpen((value) => !value); setTocOpen(false); }}>Aa</button>
          <button className={panel ? "on" : ""} onClick={() => setPanel((value) => !value)}>Companion</button>
          <button onClick={() => setHighlightsOpen(true)}>Highlights</button>
        </div>
      </header>
      <div className={`reader-body${panel ? " with-panel" : ""}`}>
        <div className="frame-wrap">
          <iframe ref={frameRef} title={book.title} data-testid="page" />
        </div>
        {panel && !narrow ? (
          <aside className="panel" data-testid="companion">
            <div className="kicker">Companion</div>
            <h2>{book.title}</h2>
            <p className="where">{book.author} · {chapterTitle}</p>
            {selection ? <div className="chips">{chips.map((chip) => <button key={chip.id} className={intent === chip.id ? "chip on" : "chip"} onClick={() => void ask(chip.id, selection.text)}>{chip.label}</button>)}</div> : null}
            <div className="answer" data-testid="answer">{shown}{streaming ? <span className="caret" /> : null}</div>
            {aiReady === false ? <p className="ai-state">AI not configured</p> : null}
            {selection ? <button className="save" onClick={() => void saveHighlight()}>Save highlight</button> : null}
            {notice ? <p className="note">{notice}</p> : null}
            <form className="composer" onSubmit={(event) => { event.preventDefault(); void ask("freeform", selection?.text || "", question); setQuestion(""); }}>
              <textarea value={question} placeholder="Ask about this page" aria-label="Ask about this page" onChange={(event) => setQuestion(event.target.value)} />
              <button type="submit">Send</button>
            </form>
          </aside>
        ) : null}
      </div>
      <footer className="reader-foot">
        <div className="meter" data-testid="progress"><i style={{ width: `${Math.max(2, Math.round(((page + 1) / pages) * 100))}%` }} /></div>
        <div className="page-label" data-testid="page-label">{ready ? `Page ${page + 1}` : "Opening"}</div>
      </footer>
      {!narrow && selection && chips.length ? (
        <div className="popover" style={{ left: Math.min(Math.max(12, selection.x), window.innerWidth - 292), top: popoverTop }} data-testid="chips">
          <div className="chips">{chips.map((chip) => <button key={chip.id} className={intent === chip.id ? "chip on" : "chip"} onClick={() => void ask(chip.id, selection.text)}>{chip.label}</button>)}</div>
          <button className="save" onClick={() => void saveHighlight()}>Save highlight</button>
        </div>
      ) : null}
      {tocOpen ? (
        <nav className="drawer" data-testid="toc">
          <div className="kicker">Contents</div>
          {(book.toc.length ? book.toc : book.spine.map((item, index) => ({ title: item.title, href: item.href, spineIndex: index }))).map((item) => (
            <button key={`${item.spineIndex}-${item.title}`} className={item.spineIndex === spineIndex ? "on" : ""} onClick={() => { setTocOpen(false); void showChapter(item.spineIndex, 0); }}>{item.title}</button>
          ))}
        </nav>
      ) : null}
      {settingsOpen ? (
        <div className="settings" data-testid="settings">
          <div className="kicker">Appearance</div>
          <p>Size {settings.fontSize}</p>
          <input type="range" min={16} max={26} value={settings.fontSize} aria-label="Type size" onChange={(event) => { const next = { ...settings, fontSize: Number(event.target.value) }; onSettings(next); void showChapter(spineIndex, offsetFromPage(page, layout.current.chars, pages), performance.now(), next); }} />
          <p>Paper</p>
          <div className="swatches">
            {(["light", "sepia", "dark"] as const).map((theme) => (
              <button key={theme} className={settings.theme === theme ? "swatch on" : "swatch"} aria-label={theme} style={{ background: theme === "light" ? "#f7f5f0" : theme === "sepia" ? "#e4c48a" : "#1a1917" }} onClick={() => { const next = { ...settings, theme }; onSettings(next); void showChapter(spineIndex, offsetFromPage(page, layout.current.chars, pages), performance.now(), next); }} />
            ))}
          </div>
        </div>
      ) : null}
      {highlightsOpen ? (
        <div className="app" data-testid="highlights" style={{ position: "absolute", inset: 0, zIndex: 20 }}>
          <header className="bar">
            <button onClick={() => setHighlightsOpen(false)}>‹ {book.title}</button>
          </header>
          <main className="empty" style={{ width: "min(680px, 100%)", margin: "0 auto" }}>
            <div className="kicker">This book</div>
            <h1>Highlights</h1>
            <p className="lede">{highlights.length ? `${highlights.length} passages kept from the pages.` : "Nothing kept yet. Select a line in the book."}</p>
            <div className="hl-list">
              {highlights.map((item) => (
                <button key={item.id} onClick={() => { setHighlightsOpen(false); void showChapter(item.spineIndex, item.start); }}>
                  <b>{item.text}</b>
                  <span className="note">{item.chapterTitle}</span>
                </button>
              ))}
            </div>
          </main>
        </div>
      ) : null}
      {panel && narrow ? (
        <div className="sheet" data-testid="sheet">
          <div className="kicker">Companion</div>
          <p className="where">{book.title} · {chapterTitle}</p>
          <div className="answer" data-testid="answer">{shown}{streaming ? <span className="caret" /> : null}</div>
          {selection ? (
            <div data-testid="chips">
              <div className="chips">{chips.map((chip) => <button key={chip.id} className={intent === chip.id ? "chip on" : "chip"} onClick={() => void ask(chip.id, selection.text)}>{chip.label}</button>)}</div>
              <button className="save" onClick={() => void saveHighlight()}>Save highlight</button>
            </div>
          ) : null}
          {aiReady === false ? <p className="ai-state">AI not configured</p> : null}
          {notice ? <p className="note">{notice}</p> : null}
          <form className="composer" onSubmit={(event) => { event.preventDefault(); void ask("freeform", selection?.text || "", question); setQuestion(""); }}>
            <textarea value={question} placeholder="Ask about this page" aria-label="Ask about this page" onChange={(event) => setQuestion(event.target.value)} />
            <button type="submit">Send</button>
          </form>
        </div>
      ) : null}
    </div>
  );
}

async function streamAnswer(body: unknown, onDelta: (delta: string) => void) {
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
      const data = JSON.parse(line.slice(5).trim()) as { delta?: string; error?: string };
      if (data.error) throw new Error(data.error);
      if (data.delta) onDelta(data.delta);
    }
  }
}
