import { useRef, useState } from "react";
import type { BookRecord } from "../storage/db";
import { attachEpub } from "./importBook";
import { useCoverUrl } from "./LibraryPage";

/**
 * A book that is only a title, author and cover so far. Apple Books shares nothing more than that, so this says so
 * plainly and offers the one thing that makes it readable: choosing the EPUB (from Files or iCloud Drive).
 */
export function WaitingBook({ book, onBack, onAttached }: { book: BookRecord; onBack: () => void; onAttached: (book: BookRecord) => void }) {
  const url = useCoverUrl(book);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function pick(file: File | undefined) {
    if (!file || busy) return;
    setBusy(true);
    setError("");
    try {
      onAttached(await attachEpub(book, file));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That file could not be added.");
      setBusy(false);
    }
  }
  return (
    <div className="app waiting-page" data-testid="waiting-book">
      <header className="bar">
        <div>
          <button className="back" onClick={onBack} data-testid="waiting-back">‹ Library</button>
        </div>
      </header>
      <main className="waiting-body">
        <div className="waiting-cover-box">
        <div className="waiting-cover plate" style={{ ["--c" as string]: book.color, ["--ink" as string]: book.ink, backgroundImage: url ? `url(${url})` : undefined, color: url ? "#f4efe6" : book.ink }}>
          {url ? null : (<><strong>{book.title}</strong><em>{book.author}</em></>)}
          <span className="waiting-tag">No file yet</span>
        </div>
        </div>
        <div className="waiting-text">
          <p className="waiting-kicker">On your shelf</p>
          <h1 data-testid="waiting-title">{book.title}</h1>
          {book.author ? <p className="waiting-author">{book.author}</p> : null}
          <p className="waiting-lede">Apple Books only shares a book’s title and author, not the book itself. To read it here, add its EPUB.</p>
          <button type="button" className="btn waiting-add" data-testid="waiting-add" disabled={busy} onClick={() => input.current?.click()}>{busy ? "Adding…" : "Add the EPUB"}</button>
          <input ref={input} hidden type="file" accept=".epub,application/epub+zip" data-testid="waiting-file" onChange={(event) => { void pick(event.target.files?.[0]); event.target.value = ""; }} />
          {error ? <p className="waiting-error" role="alert" data-testid="waiting-error">{error}</p> : null}
          <p className="waiting-hint">Choose the file from Files: on your iPhone it is usually in <b>iCloud Drive › Books</b>. Or share the EPUB from Files with <b>Send to Vellum</b>, and it fills this book in by itself.</p>
        </div>
      </main>
    </div>
  );
}
