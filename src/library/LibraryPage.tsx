import { SyncStatus } from "../sync/SyncStatus";
import { useEffect, useRef, useState } from "react";
import { importArticle } from "./importArticle";
import { importBook } from "./importBook";
import { hasLocalBytes, loadBytes } from "../storage/files";
import { useSyncInfo } from "../sync/SyncStatus";
import type { BookRecord, Settings } from "../storage/db";

export function LibraryPage({
  books,
  setBooks,
  settings,
  onSettings,
  onOpen,
  error,
  setError,
  onVault,
}: {
  books: BookRecord[];
  setBooks: (value: BookRecord[] | ((rows: BookRecord[] | null) => BookRecord[] | null)) => void;
  settings: Settings;
  onSettings: (settings: Settings) => void;
  onOpen: (id: string) => void;
  error: string;
  setError: (value: string) => void;
  onVault?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [link, setLink] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState("");
  const [busy, setBusy] = useState(false);
  // Grid of covers or a plain list. Older settings said "piles"/"covers": both read as the grid.
  const view: "grid" | "list" = settings.view === "list" ? "list" : "grid";

  useEffect(() => {
    const over = (event: DragEvent) => {
      event.preventDefault();
    };
    const drop = (event: DragEvent) => {
      event.preventDefault();
      if (event.dataTransfer?.files?.length) void add(event.dataTransfer.files);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  async function add(list: FileList) {
    setBusy(true);
    setError("");
    try {
      for (const file of list) {
        if (!file.name.toLowerCase().endsWith(".epub")) {
          setError("Vellum opens EPUB files.");
          continue;
        }
        const book = await importBook(file);
        setBooks((rows) => {
          const current = rows || [];
          return current.some((item) => item.id === book.id) ? current : [book, ...current];
        });
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That book could not be added.");
    } finally {
      setBusy(false);
    }
  }

  async function addLink() {
    if (linkBusy) return;
    setLinkBusy(true);
    setLinkError("");
    try {
      const article = await importArticle(link);
      setBooks((rows) => {
        const current = rows || [];
        return current.some((item) => item.id === article.id) ? current : [article, ...current];
      });
      setLink("");
      setLinkOpen(false);
      onOpen(article.id);
    } catch (reason) {
      setLinkError(reason instanceof Error ? reason.message : "That page could not be added.");
    } finally {
      setLinkBusy(false);
    }
  }

  // Books another device added: known here, file still in the cloud until opened.
  const sync = useSyncInfo();
  const [cloud, setCloud] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (sync.state === "off") return;
    let alive = true;
    void Promise.all(books.map(async (book) => ((await hasLocalBytes(book.id, book.kind === "article" ? "article.html" : "book.epub")) ? null : book.id))).then((ids) => {
      if (alive) setCloud(new Set(ids.filter((id): id is string => Boolean(id))));
    });
    return () => { alive = false; };
  }, [books, sync.state === "off"]);

  return (
    <div className="app" data-testid="library">
      <header className="bar">
        <div className="brand-block">
          <img className="app-mark" src="/icon-192.png" width="52" height="52" alt="" />
          <div>
            <h1 className="brand">Library</h1>
            <div className="count">{books.length === 1 ? "1 book" : `${books.length} books`} <SyncStatus /></div>
          </div>
        </div>
        <div className="tools">
          <div className="view-toggle" role="radiogroup" aria-label="Library view">
            <button role="radio" aria-checked={view === "grid"} className={view === "grid" ? "on" : ""} aria-label="Grid" title="Grid" data-testid="view-grid" onClick={() => onSettings({ ...settings, view: "grid" })}>
              <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="3" width="6" height="6" rx="1.2" /><rect x="11" y="3" width="6" height="6" rx="1.2" /><rect x="3" y="11" width="6" height="6" rx="1.2" /><rect x="11" y="11" width="6" height="6" rx="1.2" /></svg>
            </button>
            <button role="radio" aria-checked={view === "list"} className={view === "list" ? "on" : ""} aria-label="List" title="List" data-testid="view-list" onClick={() => onSettings({ ...settings, view: "list" })}>
              <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4" width="14" height="2" rx="1" /><rect x="3" y="9" width="14" height="2" rx="1" /><rect x="3" y="14" width="14" height="2" rx="1" /></svg>
            </button>
          </div>
          {onVault ? <button className="add quiet-add" onClick={onVault}>Vault</button> : null}
          <button className="add quiet-add" onClick={() => { setLinkOpen((value) => !value); setLinkError(""); }} aria-expanded={linkOpen}>Add link</button>
          <button className="add" onClick={() => input.current?.click()}>Add</button>
          <input ref={input} hidden type="file" accept=".epub,application/epub+zip" multiple onChange={(event) => event.target.files && void add(event.target.files)} />
        </div>
      </header>
      {linkOpen ? (
        <form className="link-form" data-testid="link-form" onSubmit={(event) => { event.preventDefault(); void addLink(); }}>
          <input autoFocus type="url" inputMode="url" value={link} placeholder="Paste a link to an article" aria-label="Article link" onChange={(event) => setLink(event.target.value)} disabled={linkBusy} />
          <button type="submit" className="btn" disabled={linkBusy || !link.trim()}>{linkBusy ? "Fetching…" : "Open"}</button>
          {linkError ? <p className="link-error" role="alert" data-testid="link-error">{linkError}</p> : null}
        </form>
      ) : null}
      <div className={`stage stage-${view}`} data-testid={view === "list" ? "list" : "covers"}>
        {books.length === 0 ? (
          <div className="empty">
            <div className="kicker">Library</div>
            <h1>No books yet</h1>
            <p className="lede">Drop an EPUB here, or add a link to an article.</p>
            <button className="btn" onClick={() => input.current?.click()}>Choose files</button>
            <p className="hint">One file, or several at once.</p>
          </div>
        ) : view === "grid" ? (
          <div className="grid">
            {books.map((book) => <Cover key={book.id} book={book} cloud={cloud.has(book.id)} onOpen={() => onOpen(book.id)} />)}
          </div>
        ) : (
          <div className="shelf-list" role="list">
            {books.map((book) => <Row key={book.id} book={book} cloud={cloud.has(book.id)} onOpen={() => onOpen(book.id)} />)}
          </div>
        )}
      </div>
      {busy ? <p className="busy" style={{ padding: "0 36px 12px" }}>Adding…</p> : null}
      {error ? <p className="note" style={{ padding: "0 36px 16px" }}>{error}</p> : null}
    </div>
  );
}

/** The book's cover image as an object URL, when it has one. */
function useCoverUrl(book: BookRecord): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let revoke = "";
    if (!book.coverMime) return;
    loadBytes(book.id, "cover").then((bytes) => {
      if (!bytes) return;
      revoke = URL.createObjectURL(new Blob([bytes], { type: book.coverMime }));
      setUrl(revoke);
    });
    return () => { if (revoke) URL.revokeObjectURL(revoke); };
  }, [book.id, book.coverMime]);
  return url;
}

function Cover({ book, cloud, onOpen }: { book: BookRecord; cloud?: boolean; onOpen: () => void }) {
  const url = useCoverUrl(book);
  const percent = Math.round(book.progress * 100);
  return (
    <button className="cover-card" onClick={onOpen} aria-label={book.title}>
      <div className="plate" style={{ ["--c" as string]: book.color, ["--ink" as string]: book.ink, backgroundImage: url ? `url(${url})` : undefined, color: url ? "#f4efe6" : book.ink }}>
        {url ? null : (<><strong>{book.title}</strong><em>{book.author}</em></>)}
      </div>
      <div className="meta"><b>{book.title}</b><span>{book.author}</span>{cloud ? <span className="cloud" data-testid="cloud-badge">In your cloud · tap to download</span> : null}</div>
      <div className="under"><div className="track"><i style={{ width: `${percent}%` }} /></div><span className="pct">{percent ? `${percent}%` : ""}</span></div>
    </button>
  );
}

function Row({ book, cloud, onOpen }: { book: BookRecord; cloud?: boolean; onOpen: () => void }) {
  const url = useCoverUrl(book);
  const percent = Math.round(book.progress * 100);
  return (
    <button className="shelf-row" role="listitem" onClick={onOpen} aria-label={book.title} data-testid="list-row">
      <span className="thumb" style={{ ["--c" as string]: book.color, ["--ink" as string]: book.ink, backgroundImage: url ? `url(${url})` : undefined }} aria-hidden="true">{url ? null : book.title.slice(0, 1)}</span>
      <span className="row-text">
        <b>{book.title}</b>
        <span>{book.author}{book.kind === "article" ? " · Article" : ""}</span>
        {cloud ? <span className="cloud" data-testid="cloud-badge">In your cloud · tap to download</span> : null}
      </span>
      <span className="row-pct">{percent ? `${percent}%` : book.kind === "article" ? "" : "New"}</span>
    </button>
  );
}
