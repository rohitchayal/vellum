import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { paragraphsOf, passageOf, selectedPart, tidyQuote } from "../../shared/scan";
import { putHighlight, type Highlight } from "../storage/db";
import { readImage, shownImage, type Scan } from "./images";
import { useScrollLock } from "../shell/sheet";

/**
 * Read the text on a page photo or a screenshot, pick the passage, and keep it as a quote card.
 * The AI is called once, on tap; the reading is kept on the card, so picking again is free.
 */
export function ScanSheet({ item, onClose, onSaved }: { item: Highlight; onClose: () => void; onSaved: (card: Highlight, message: string) => void }) {
  useScrollLock(true);
  const [scan, setScan] = useState<Scan | null>(item.scan || null);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [passage, setPassage] = useState("");
  const [edited, setEdited] = useState(false);
  const [work, setWork] = useState(item.work || "");
  const [author, setAuthor] = useState(item.attribution || "");
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const paragraphs = useMemo(() => paragraphsOf(scan?.text || ""), [scan]);

  async function read() {
    setError("");
    try {
      const result = await readImage(item);
      // Kept on the card at once: closing the sheet does not throw the reading away.
      await putHighlight({ ...item, scan: result, updatedAt: Date.now() });
      setScan(result);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The text could not be read.");
    }
  }
  useEffect(() => { if (!scan) void read(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  // A fresh reading: everything chosen, the source filled in if the page showed it.
  useEffect(() => {
    if (!scan) return;
    const all = new Set(paragraphs.map((_, index) => index));
    const start = item.kind === "quote" && item.text ? new Set(paragraphs.flatMap((text, index) => (item.text.includes(text.slice(0, 40)) ? [index] : []))) : all;
    setChosen(start.size ? start : all);
    setPassage(item.kind === "quote" && item.text ? item.text : passageOf(paragraphs, start.size ? start : all));
    setEdited(item.kind === "quote");
    if (!work && scan.title) setWork(scan.title);
    if (!author && scan.author) setAuthor(scan.author);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scan]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function toggle(index: number) {
    const next = new Set(chosen);
    if (next.has(index)) next.delete(index); else next.add(index);
    setChosen(next);
    setPassage(passageOf(paragraphs, next));
    setEdited(false);
  }

  async function save() {
    const field = box.current;
    const text = tidyQuote(selectedPart(passage, field?.selectionStart, field?.selectionEnd));
    if (!text || busy) return;
    setBusy(true);
    const card: Highlight = { ...item, kind: "quote", text, attribution: author.trim() || undefined, work: work.trim() || undefined, chapterTitle: "Quote", scan: scan || item.scan, updatedAt: Date.now() };
    await putHighlight(card);
    onSaved(card, item.kind === "quote" ? "Quote updated" : "Quote kept, with the photo");
  }

  const empty = scan && !paragraphs.length;
  return createPortal(
    <div className="scan-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="scan-sheet" data-sheet="" role="dialog" aria-modal="true" aria-label="Pick the passage" data-testid="scan-sheet">
        <header className="scan-head">
          <img className="scan-thumb" src={shownImage(item)} alt="" onError={(event) => { event.currentTarget.style.visibility = "hidden"; }} />
          <div className="scan-head-text">
            <p className="sc-kicker">{scan?.kind === "screenshot" ? "From a screenshot" : scan?.kind === "book" ? "From a book page" : "From an image"}</p>
            <h2 className="scan-title">Pick the passage</h2>
          </div>
          <button type="button" className="scan-close" aria-label="Close" onClick={onClose}>×</button>
        </header>

        <div className="scan-body">
          {!scan && !error ? (
            <div className="scan-reading" role="status" data-testid="scan-reading"><span className="scan-dot" /> Reading the text…</div>
          ) : null}
          {error ? (
            <div className="scan-error" role="alert" data-testid="scan-error">
              <p>{error}</p>
              <button type="button" className="inbox-secondary" onClick={() => void read()}>Try again</button>
            </div>
          ) : null}
          {empty ? <p className="scan-empty" data-testid="scan-empty">No text found in this image.</p> : null}

          {paragraphs.length ? (
            <>
              <p className="scan-hint">Tap paragraphs to leave them out, then trim the words below. Selecting part of the text keeps just that part.</p>
              <ol className="scan-paras" data-testid="scan-paras">
                {paragraphs.map((text, index) => (
                  <li key={index}>
                    <button type="button" className={chosen.has(index) ? "scan-para on" : "scan-para"} aria-pressed={chosen.has(index)} data-testid="scan-para" onClick={() => toggle(index)}>
                      <span className="scan-check" aria-hidden="true">{chosen.has(index) ? "✓" : ""}</span>
                      <span className="scan-para-text">{text}</span>
                    </button>
                  </li>
                ))}
              </ol>
              <label className="sc-label" htmlFor="scan-passage">Quote{edited ? " · edited" : ""}</label>
              <textarea id="scan-passage" ref={box} className="scan-passage" data-testid="scan-passage" rows={5} value={passage} onChange={(event) => { setPassage(event.target.value); setEdited(true); }} />
              <div className="scan-source">
                <label className="scan-field">
                  <span className="sc-label">Book or source</span>
                  <input className="inbox-by" data-testid="scan-work" value={work} placeholder="Title (optional)" onChange={(event) => setWork(event.target.value)} />
                </label>
                <label className="scan-field">
                  <span className="sc-label">Author</span>
                  <input className="inbox-by" data-testid="scan-author" value={author} placeholder="Author (optional)" onChange={(event) => setAuthor(event.target.value)} />
                </label>
              </div>
              {scan && (scan.title || scan.author) ? <p className="scan-hint" data-testid="scan-detected">Read off the page: {[scan.title, scan.author].filter(Boolean).join(" · ")}</p> : null}
            </>
          ) : null}
        </div>

        <footer className="scan-actions">
          <button type="button" className="quiet" onClick={onClose} data-testid="scan-cancel">{item.kind === "quote" ? "Cancel" : "Keep as image"}</button>
          <button type="button" className="inbox-primary" disabled={!passage.trim() || busy} onClick={() => void save()} data-testid="scan-save">{item.kind === "quote" ? "Update quote" : "Make quote card"}</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
