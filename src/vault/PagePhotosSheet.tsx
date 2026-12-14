import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { highlightBody, normTag, tagsOfHighlight, withTag, withoutTag, type PhotoHighlight } from "../../shared/pagePhotos";
import { inboxCard } from "../../shared/inbox";
import { putHighlight, type Highlight } from "../storage/db";
import { keepImage, readMarks } from "./images";
import { useScrollLock } from "../shell/sheet";
import "./pagePhotos.css";

type Row = { key: string; file: File; url: string; state: "wait" | "keep" | "read" | "done" | "failed"; error?: string; card?: Highlight; found?: number };
type Entry = { key: string; row: string; h: PhotoHighlight; on: boolean };

const newId = () => "n-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const TAG = /((?<=^|\s)#[\p{L}\p{N}_-]+)/u;
const label: Record<Row["state"], string> = { wait: "Waiting", keep: "Keeping the photo…", read: "Reading…", done: "Done", failed: "Failed" };

/** The text with its #tags picked out (circled words appear as tags in place). */
function Tagged({ text }: { text: string }) {
  return <>{text.split(TAG).map((part, index) => (index % 2 ? <i key={index} className="pp-tag">{part}</i> : <span key={index}>{part}</span>))}</>;
}

/**
 * Photos of paper book pages: each photo is kept in the Inbox like any photo, read once (one call per photo, one after
 * another), and every underline comes back as its own highlight. Nothing is saved as a highlight until "Save all".
 * One photo failing leaves the others alone and can be tried again.
 */
export function PagePhotosSheet({ files, onClose, onSaved }: { files: File[]; onClose: () => void; onSaved: (cards: Highlight[], message: string) => void }) {
  useScrollLock(true);
  const [rows, setRows] = useState<Row[]>(() => files.map((file, index) => ({ key: "p" + index, file, url: URL.createObjectURL(file), state: "wait" as const })));
  const [entries, setEntries] = useState<Entry[]>([]);
  const [work, setWork] = useState("");
  const [author, setAuthor] = useState("");
  const [saving, setSaving] = useState(false);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const queue = useRef<Promise<void>>(Promise.resolve());
  const alive = useRef(true);
  const picker = useRef<HTMLInputElement>(null);
  const counter = useRef(files.length);

  const patch = (key: string, change: Partial<Row>) => setRows((all) => all.map((row) => (row.key === key ? { ...row, ...change } : row)));

  async function process(key: string) {
    const row = rowsRef.current.find((item) => item.key === key);
    if (!row || !alive.current) return;
    patch(key, { state: "keep", error: undefined });
    try {
      let card = row.card;
      if (!card) {
        const kept = await keepImage(row.file, "");
        card = { ...inboxCard({ kind: "image", text: "" }, kept.id), image: kept.image, imageMime: kept.mime } as Highlight;
        await putHighlight(card);
        window.dispatchEvent(new CustomEvent("vellum:captured", { detail: card }));
        patch(key, { card });
      }
      patch(key, { state: "read" });
      const result = await readMarks(card);
      if (!alive.current) return;
      setEntries((all) => [...all.filter((entry) => entry.row !== key), ...result.highlights.map((h, index) => ({ key: key + "-" + index, row: key, h, on: true }))]);
      if (result.title) setWork((now) => now || result.title);
      if (result.author) setAuthor((now) => now || result.author);
      patch(key, { state: "done", found: result.highlights.length });
    } catch (problem) {
      if (alive.current) patch(key, { state: "failed", error: problem instanceof Error ? problem.message : "This page could not be read." });
    }
  }
  const enqueue = (key: string) => { queue.current = queue.current.then(() => process(key)); };

  useEffect(() => {
    alive.current = true;
    rowsRef.current.forEach((row) => enqueue(row.key));
    return () => { alive.current = false; rowsRef.current.forEach((row) => URL.revokeObjectURL(row.url)); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function addFiles(more: File[]) {
    const added = more.filter((file) => /^image\//.test(file.type || "image/heic")).map((file) => ({ key: "p" + counter.current++, file, url: URL.createObjectURL(file), state: "wait" as const }));
    if (!added.length) return;
    rowsRef.current = [...rowsRef.current, ...added];
    setRows(rowsRef.current);
    added.forEach((row) => enqueue(row.key));
  }

  const change = (key: string, next: (h: PhotoHighlight) => PhotoHighlight) => setEntries((all) => all.map((entry) => (entry.key === key ? { ...entry, h: next(entry.h) } : entry)));
  const finished = rows.filter((row) => row.state === "done" || row.state === "failed").length;
  const running = finished < rows.length;
  const current = rows.findIndex((row) => row.state === "keep" || row.state === "read");
  const chosen = entries.filter((entry) => entry.on);

  async function save() {
    if (!chosen.length || saving || running) return;
    setSaving(true);
    const cards: Highlight[] = [];
    const now = Date.now();
    for (const [index, entry] of chosen.entries()) {
      const photo = rows.find((row) => row.key === entry.row)?.card;
      const card: Highlight = { ...inboxCard({ kind: "quote", text: highlightBody(entry.h), attribution: author.trim() || undefined }, newId(), now + index), chapterTitle: "Quote", work: work.trim() || undefined, photoId: photo?.id };
      await putHighlight(card);
      cards.push(card);
    }
    onSaved(cards, cards.length === 1 ? "1 highlight kept" : cards.length + " highlights kept");
  }

  return createPortal(
    <div className="scan-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="scan-sheet pp-sheet" data-sheet="" role="dialog" aria-modal="true" aria-label="Highlights from page photos" data-testid="pp-sheet">
        <header className="scan-head">
          <div className="scan-head-text">
            <p className="sc-kicker" data-testid="pp-progress" role="status">{running ? "Reading page " + (Math.max(current, finished) + 1) + " of " + rows.length : rows.length + (rows.length === 1 ? " page read" : " pages read")}</p>
            <h2 className="scan-title">Highlights from your pages</h2>
          </div>
          <button type="button" className="scan-close" aria-label="Close" onClick={onClose}>×</button>
        </header>

        <div className="scan-body">
          <ul className="pp-strip" data-testid="pp-strip">
            {rows.map((row, index) => (
              <li key={row.key} className={"pp-photo " + row.state} data-testid="pp-photo" data-state={row.state}>
                <img src={row.url} alt={"Page photo " + (index + 1)} onError={(event) => { event.currentTarget.style.visibility = "hidden"; }} />
                <span className="pp-state">
                  {row.state === "done" ? (row.found ? row.found + (row.found === 1 ? " underline" : " underlines") : "No underlines") : label[row.state]}
                </span>
                {row.state === "failed" ? <button type="button" className="quiet pp-retry" data-testid="pp-retry" title={row.error} onClick={() => enqueue(row.key)}>Try again</button> : null}
                {row.state === "read" || row.state === "keep" ? <span className="scan-dot pp-dot" aria-hidden="true" /> : null}
              </li>
            ))}
          </ul>
          {rows.some((row) => row.state === "failed") ? <p className="scan-error pp-error" role="alert" data-testid="pp-error">{rows.find((row) => row.state === "failed")?.error}</p> : null}

          {entries.length ? (
            <>
              <p className="scan-hint">One highlight for each underline. Circled words are tagged in place; tap a tag to remove it, or drop a highlight you do not want.</p>
              <ol className="pp-list" data-testid="pp-list">
                {entries.map((entry) => {
                  const row = rows.find((item) => item.key === entry.row);
                  return (
                    <li key={entry.key} className={entry.on ? "pp-item" : "pp-item off"} data-testid="pp-item">
                      {row ? <img className="pp-thumb" src={row.url} alt="" onError={(event) => { event.currentTarget.style.visibility = "hidden"; }} /> : null}
                      <div className="pp-main">
                        <p className="pp-text" data-testid="pp-text"><Tagged text={highlightBody(entry.h)} /></p>
                        <div className="pp-tags">
                          {tagsOfHighlight(entry.h).map((tag) => (
                            <button key={tag} type="button" className="pp-chip" data-testid="pp-chip" aria-label={"Remove #" + tag} onClick={() => change(entry.key, (h) => withoutTag(h, tag))}>#{tag}<span aria-hidden="true"> ×</span></button>
                          ))}
                          <input
                            className="pp-add"
                            data-testid="pp-add"
                            aria-label="Add a tag"
                            placeholder="+ tag"
                            enterKeyHint="done"
                            onKeyDown={(event) => {
                              if (event.key !== "Enter") return;
                              event.preventDefault();
                              const value = event.currentTarget.value;
                              if (normTag(value)) change(entry.key, (h) => withTag(h, value));
                              event.currentTarget.value = "";
                            }}
                          />
                        </div>
                      </div>
                      <button type="button" className="quiet pp-drop" data-testid="pp-drop" aria-pressed={!entry.on} onClick={() => setEntries((all) => all.map((item) => (item.key === entry.key ? { ...item, on: !item.on } : item)))}>{entry.on ? "Drop" : "Keep"}</button>
                    </li>
                  );
                })}
              </ol>
              <div className="scan-source">
                <label className="scan-field">
                  <span className="sc-label">Book or source</span>
                  <input className="inbox-by" data-testid="pp-work" value={work} placeholder="Title (optional)" onChange={(event) => setWork(event.target.value)} />
                </label>
                <label className="scan-field">
                  <span className="sc-label">Author</span>
                  <input className="inbox-by" data-testid="pp-author" value={author} placeholder="Author (optional)" onChange={(event) => setAuthor(event.target.value)} />
                </label>
              </div>
            </>
          ) : !running ? <p className="scan-empty" data-testid="pp-empty">No underlines found on {rows.length === 1 ? "this page" : "these pages"}. The photos are kept in your Inbox.</p> : null}
        </div>

        <footer className="scan-actions">
          <button type="button" className="quiet" data-testid="pp-more" onClick={() => picker.current?.click()}>Add photos</button>
          <input ref={picker} type="file" accept="image/*,.heic,.heif" multiple hidden onChange={(event) => { addFiles(Array.from(event.target.files || [])); event.target.value = ""; }} />
          <button type="button" className="inbox-primary" data-testid="pp-save" disabled={!chosen.length || saving || running} onClick={() => void save()}>{"Save all" + (chosen.length ? " (" + chosen.length + ")" : "")}</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
