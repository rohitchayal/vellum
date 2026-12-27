import { SyncStatus } from "../sync/SyncStatus";
import { GearIcon, GridIcon, ListIcon, PlusIcon } from "../shell/icons";
import { useScrollLock } from "../shell/sheet";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type MouseEvent as ReactMouse, type TouchEvent as ReactTouch, type KeyboardEvent as ReactKey } from "react";
import { importArticle, mainFile } from "./importArticle";
import { attachEpub, importBook } from "./importBook";
import { hasLocalBytes, loadBytes } from "../storage/files";
import { useSyncInfo } from "../sync/SyncStatus";
import { deleteHighlight, listHighlights, onLocalWrite, patchBook, putHighlight, removeBook, type BookRecord, type Highlight, type Settings } from "../storage/db";
import { articleInLibrary, nextProgress, progressOf, videoStage } from "../../shared/todo";
import { youtubeId } from "../../shared/video";
import { YouTubeIcon } from "../vault/VideoBlock";
import { copyText } from "../copyText";
import { ensureArticleCard } from "../vault/todoCards";
import { removeLocalFiles } from "../storage/files";
import { bookStatus, STATUS_LABEL, type ReadStatus } from "./status";

export function LibraryPage({
  books,
  setBooks,
  settings,
  onSettings,
  onOpen,
  error,
  setError,
  onVault,
  onOpenSettings,
  onOpenVideo,
  capture,
}: {
  books: BookRecord[];
  setBooks: (value: BookRecord[] | ((rows: BookRecord[] | null) => BookRecord[] | null)) => void;
  settings: Settings;
  onSettings: (settings: Settings) => void;
  onOpen: (id: string) => void;
  error: string;
  setError: (value: string) => void;
  onVault?: () => void;
  /** iPhone: Settings sits behind a gear on Library (the tab bar has no Settings tab). */
  onOpenSettings?: () => void;
  /** A video opens its watch page. */
  onOpenVideo?: (id: string) => void;
  /** The quick-capture card (Paste or write, Voice, Photo) shown above the shelves. */
  capture?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [link, setLink] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState("");
  const [busy, setBusy] = useState(false);
  // Grid of covers or a plain list. Older settings said "piles"/"covers": both read as the grid.
  const view: "grid" | "list" = settings.view === "list" ? "list" : "grid";
  const [tab, setTab] = useState<Stage | null>(null);
  /** Shared YouTube videos, once started (from 5%): Watching, then Finished. Untouched ones are in the Inbox. */
  const [videos, setVideos] = useState<Highlight[]>([]);
  const [playing, setPlaying] = useState<Highlight | null>(null);
  useEffect(() => {
    let alive = true;
    let queued = 0;
    const load = () => { void listHighlights("inbox").then((rows) => { if (alive) setVideos(rows.filter((row) => videoStage(row) !== null)); }); };
    const soon = () => { window.clearTimeout(queued); queued = window.setTimeout(load, 250); };
    load();
    const off = onLocalWrite(soon);
    window.addEventListener("vellum:synced", soon);
    return () => { alive = false; window.clearTimeout(queued); off(); window.removeEventListener("vellum:synced", soon); };
  }, []);
  async function patchVideo(item: Highlight, change: Partial<Highlight>) {
    const next = { ...item, ...change, updatedAt: Date.now() };
    await putHighlight(next);
    setVideos((rows) => rows.map((row) => (row.id === item.id ? next : row)).filter((row) => videoStage(row) !== null));
    setPlaying((now) => (now && now.id === item.id ? next : now));
    return next;
  }
  async function markVideo(item: Highlight, finished: boolean) {
    setMenuId("");
    await patchVideo(item, { read: finished });
    setNotice(finished ? `Marked “${item.text}” as finished.` : `Marked “${item.text}” as unfinished.`);
  }
  async function removeVideo(item: Highlight) {
    setMenuId("");
    await deleteHighlight(item.id);
    setVideos((rows) => rows.filter((row) => row.id !== item.id));
    setNotice(`Removed “${item.text}”. It is in the Bin.`);
  }
  const playingRef = useRef<Highlight | null>(null);
  playingRef.current = playing;
  function videoProgress(seen: number) {
    const item = playingRef.current;
    if (!item) return;
    const next = nextProgress(item.progress, seen);
    if (next !== null) void patchVideo(item, { progress: next });
  }
  const [menuId, setMenuId] = useState("");
  const [renaming, setRenaming] = useState<BookRecord | null>(null);
  const [removing, setRemoving] = useState<BookRecord | null>(null);
  const [notice, setNotice] = useState("");
  const attachInput = useRef<HTMLInputElement>(null);
  const attachFor = useRef<BookRecord | null>(null);
  async function attach(file: File | undefined) {
    const book = attachFor.current;
    attachFor.current = null;
    if (!file || !book) return;
    setBusy(true);
    setError("");
    try {
      const next = await attachEpub(book, file);
      replace(next);
      setNotice(`Added the EPUB to “${next.title}”.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That file could not be added.");
    } finally {
      setBusy(false);
    }
  }

  const replace = (next: BookRecord) => setBooks((rows) => (rows || []).map((row) => (row.id === next.id ? next : row)));
  async function rename(book: BookRecord, title: string, author: string) {
    const next = await patchBook(book.id, { title: title.trim(), author: author.trim() });
    if (next) replace(next);
    setRenaming(null);
  }
  async function mark(book: BookRecord, read: boolean) {
    const next = await patchBook(book.id, { read });
    if (next) replace(next);
    setMenuId("");
    const word = book.kind === "article" ? (read ? "finished" : "unfinished") : read ? "read" : "unread";
    setNotice(`Marked “${book.title}” as ${word}.`);
  }
  /** Send back to the Inbox: out of the Library, card back in the Inbox; notes and progress are kept. */
  async function sendVideoBack(item: Highlight) {
    setMenuId("");
    await patchVideo(item, { returnedAt: Date.now(), watched: 0 });
    setNotice(`Sent “${item.text}” back to the Inbox.`);
  }
  async function sendArticleBack(book: BookRecord) {
    setMenuId("");
    const next = await patchBook(book.id, { returnedAt: Date.now() });
    if (next) replace(next);
    await ensureArticleCard({ ...(next || book), returnedAt: Date.now() });
    setNotice(`Sent “${book.title}” back to the Inbox.`);
  }
  async function remove(book: BookRecord) {
    setRemoving(null);
    setMenuId("");
    await removeBook(book.id);
    await removeLocalFiles(book.id);
    setBooks((rows) => (rows || []).filter((row) => row.id !== book.id));
    setNotice(`Removed “${book.title}”. Its passages stay in your Vault.`);
  }
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  // A tap or click anywhere else closes the book menu; Escape too.
  useEffect(() => {
    if (!addMenuOpen) return;
    const away = (event: Event) => { if (!(event.target as Element).closest?.("[data-add-menu]")) setAddMenuOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setAddMenuOpen(false); };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", away, true); document.removeEventListener("keydown", key); };
  }, [addMenuOpen]);
  useEffect(() => {
    if (!menuId) return;
    const away = (event: Event) => { if (!(event.target as Element).closest?.("[data-menu-root]")) setMenuId(""); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setMenuId(""); };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", away, true); document.removeEventListener("keydown", key); };
  }, [menuId]);

  // An article sits in the Inbox, not here, until it is 5% read (Rohit, 16 Dec). Unread is books only.
  const shelved = books.filter((book) => articleInLibrary(book));
  const byStage = (stage: Stage) => stage === "watching" ? [] : shelved.filter((book) => bookStatus(book) === stage);
  const videosIn = (stage: Stage) => stage === "watching" || stage === "finished" ? videos.filter((item) => videoStage(item) === stage).sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt)) : [];
  const counts = Object.fromEntries(STAGES.map((stage) => [stage, byStage(stage).length + videosIn(stage).length])) as Record<Stage, number>;
  const current: Stage = tab ?? (STAGES.find((stage) => counts[stage]) || "reading");
  const videoShelf = (items: Highlight[]) => (
    <div className={view === "grid" ? "video-grid" : "shelf-list"} role="list" data-testid="video-shelf">
      {items.map((item) => <VideoCard key={item.id} item={item} row={view !== "grid"} onOpen={() => onOpenVideo?.(item.id)} menu={menuId === item.id} onMenu={(on) => setMenuId(on ? item.id : "")} onMark={(finished) => void markVideo(item, finished)} onRemove={() => void removeVideo(item)} onCopy={() => void copyLink(item.url)} onSendBack={() => void sendVideoBack(item)} />)}
    </div>
  );
  const open = (book: BookRecord) => () => onOpen(book.id);
  async function copyLink(url: string | undefined) {
    setMenuId("");
    if (!url) return;
    setNotice((await copyText(url)) ? "Link copied" : "The link could not be copied.");
  }
  const shelf = (items: BookRecord[]) => view === "grid" ? (
    <div className="grid">
      {items.map((book) => <Cover key={book.id} book={book} cloud={cloud.has(book.id)} onOpen={open(book)} menu={menuId === book.id} onMenu={(on) => setMenuId(on ? book.id : "")} onRename={() => { setMenuId(""); setRenaming(book); }} onRemove={() => { setMenuId(""); setRemoving(book); }} onMark={(read) => void mark(book, read)} onCopy={() => void copyLink(book.url)} onSendBack={book.kind === "article" ? () => void sendArticleBack(book) : undefined} onAttach={() => { setMenuId(""); attachFor.current = book; attachInput.current?.click(); }} />)}
    </div>
  ) : (
    <div className="shelf-list" role="list">
      {items.map((book) => <Row key={book.id} book={book} cloud={cloud.has(book.id)} onOpen={open(book)} menu={menuId === book.id} onMenu={(on) => setMenuId(on ? book.id : "")} onRename={() => { setMenuId(""); setRenaming(book); }} onRemove={() => { setMenuId(""); setRemoving(book); }} onMark={(read) => void mark(book, read)} onCopy={() => void copyLink(book.url)} onSendBack={book.kind === "article" ? () => void sendArticleBack(book) : undefined} onAttach={() => { setMenuId(""); attachFor.current = book; attachInput.current?.click(); }} />)}
    </div>
  );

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
        const pdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
        if (!pdf && !file.name.toLowerCase().endsWith(".epub")) {
          setError("Vellum opens EPUB and PDF files.");
          continue;
        }
        // PDF code (and pdf.js) loads only when a PDF is added: nothing extra on the Library's first paint.
        const book = pdf ? await (await import("./importPdf")).importPdf(file) : await importBook(file);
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
      // Like a shared link, it waits in the Inbox until it is 5% read (then it is on the Library's Reading shelf).
      await ensureArticleCard(article).catch(() => null);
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
    void Promise.all(books.map(async (book) => (book.noFile ? null : (await hasLocalBytes(book.id, mainFile(book))) ? null : book.id))).then((ids) => {
      if (alive) setCloud(new Set(ids.filter((id): id is string => Boolean(id))));
    });
    return () => { alive = false; };
  }, [books, sync.state === "off"]);

  // PDFs: warm pdf.js in idle time (opening is then instant, and works offline), and give a PDF that came in
  // through the Share sheet its cover and page count. One at a time, after the shelf has painted.
  const hasPdf = books.some((book) => book.kind === "pdf");
  useEffect(() => {
    if (!hasPdf) return;
    void import("../pdf/pdfjs").then((mod) => mod.prefetchPdfJs());
  }, [hasPdf]);
  const completing = useRef(new Set<string>());
  useEffect(() => {
    const todo = books.filter((book) => book.kind === "pdf" && !book.deleted && (!book.coverMime || !book.pages || book.metaFrom === "server") && !completing.current.has(book.id)
      // A PDF only in the cloud is fetched for its cover when it is a reasonable size (it is then on this device to read).
      && (!cloud.has(book.id) || (book.fileSize || 0) <= 40 * 1024 * 1024));
    if (!todo.length) return;
    let gone = false;
    const timer = window.setTimeout(async () => {
      const { completePdf } = await import("./importPdf");
      for (const book of todo) {
        if (gone) return;
        completing.current.add(book.id);
        const next = await completePdf(book).catch(() => undefined);
        if (next && !gone) replace(next);
      }
    }, 2500);
    return () => { gone = true; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [books, cloud]);

  return (
    <div className="app" data-testid="library">
      <header className="bar">
        <div className="brand-block">
          <img className="app-mark" src="/icon-192.png" width="52" height="52" alt="" />
          <div>
            <h1 className="brand">Library</h1>
            <div className="count">{[shelved.length === 1 ? "1 book" : `${shelved.length} books`, videos.length ? (videos.length === 1 ? "1 video" : `${videos.length} videos`) : ""].filter(Boolean).join(" · ")} <SyncStatus /></div>
          </div>
        </div>
        <div className="tools">
          <div className="view-toggle" role="radiogroup" aria-label="Library view">
            <button role="radio" aria-checked={view === "grid"} className={view === "grid" ? "on" : ""} aria-label="Grid" title="Grid" data-testid="view-grid" onClick={() => onSettings({ ...settings, view: "grid" })}>
              <GridIcon />
            </button>
            <button role="radio" aria-checked={view === "list"} className={view === "list" ? "on" : ""} aria-label="List" title="List" data-testid="view-list" onClick={() => onSettings({ ...settings, view: "list" })}>
              <ListIcon />
            </button>
          </div>
          {onVault ? <button className="add quiet-add" onClick={onVault}>Vault</button> : null}
          <div className="lib-add-wrap" data-add-menu="">
            <button type="button" className="icon-pill add-pill" aria-label="Add book or link" title="Add book or link" aria-haspopup="menu" aria-expanded={addMenuOpen} data-testid="library-add" onClick={() => setAddMenuOpen((v) => !v)}>
              <PlusIcon strokeWidth={1.85} />
            </button>
            {addMenuOpen ? (
              <div className="more-menu lib-add-menu" role="menu" data-testid="library-add-menu">
                <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); input.current?.click(); }}>Upload book (EPUB / PDF)</button>
                <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); setLinkOpen(true); setLinkError(""); }}>Add article link</button>
              </div>
            ) : null}
          </div>
          {onOpenSettings ? (
            <button type="button" className="icon-pill gear-btn" aria-label="Settings" title="Settings" data-testid="open-settings" onClick={onOpenSettings}>
              <GearIcon />
            </button>
          ) : null}
          <input ref={input} hidden type="file" accept=".epub,application/epub+zip,.pdf,application/pdf" multiple onChange={(event) => event.target.files && void add(event.target.files)} />
          <input ref={attachInput} hidden type="file" accept=".epub,application/epub+zip" data-testid="attach-file" onChange={(event) => { void attach(event.target.files?.[0]); event.target.value = ""; }} />
        </div>
      </header>
      {capture !== undefined ? <section className="home-capture" aria-label="Quick capture" data-testid="home-capture">{capture}</section> : null}
      {linkOpen ? (
        <form className="link-form" data-testid="link-form" onSubmit={(event) => { event.preventDefault(); void addLink(); }}>
          <input autoFocus type="url" inputMode="url" value={link} placeholder="Paste a link to an article" aria-label="Article link" onChange={(event) => setLink(event.target.value)} disabled={linkBusy} />
          <button type="submit" className="btn" disabled={linkBusy || !link.trim()}>{linkBusy ? "Fetching…" : "Open"}</button>
          {linkError ? <p className="link-error" role="alert" data-testid="link-error">{linkError}</p> : null}
        </form>
      ) : null}
      {books.length || videos.length ? (
        <div className="shelf-tabs stages" role="tablist" aria-label="Show" data-testid="shelf-tabs">
          {STAGES.map((id) => (
            <button key={id} role="tab" aria-selected={current === id} className={current === id ? "on" : ""} data-testid={`tab-${id}`} onClick={() => setTab(id)}>
              <span className="stage-name">{STATUS_LABEL[id]}</span><span className="stage-count">{counts[id]}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className={`stage stage-${view}`} data-testid={view === "list" ? "list" : "covers"}>
        {books.length === 0 && videos.length === 0 ? (
          <div className="empty">
            <div className="kicker">Library</div>
            <h1>No books yet</h1>
            <p className="lede">Drop an EPUB or PDF here, or add a link to an article.</p>
            <button className="btn" onClick={() => input.current?.click()}>Choose files</button>
            <p className="hint">One file, or several at once.</p>
          </div>
        ) : counts[current] ? (
          <div className="shelves">
            {byStage(current).length && videosIn(current).length ? (<>
              <section className="shelf" data-testid="section-books"><h2 className="shelf-title">{current === "finished" ? "Read" : "Books and articles"} <span>{byStage(current).length}</span></h2>{shelf(byStage(current))}</section>
              <section className="shelf" data-testid="section-videos"><h2 className="shelf-title">{current === "finished" ? "Watched" : "Videos"} <span>{videosIn(current).length}</span></h2>{videoShelf(videosIn(current))}</section>
            </>) : (<>
              {byStage(current).length ? <section className="shelf" data-testid="section-books"><h2 className="shelf-title">{current === "finished" ? "Read" : "Books and articles"} <span>{byStage(current).length}</span></h2>{shelf(byStage(current))}</section> : null}
              {videosIn(current).length ? videoShelf(videosIn(current)) : null}
            </>)}
          </div>
        ) : (
          <p className="note shelf-empty" data-testid="shelf-empty">{EMPTY[current]}</p>
        )}
      </div>
      {busy ? <p className="busy" style={{ padding: "0 36px 12px" }}>Adding…</p> : null}
      {error ? <p className="note" style={{ padding: "0 36px 16px" }}>{error}</p> : null}
      {notice ? <p className="library-toast" role="status" data-testid="library-toast">{notice}</p> : null}
      {renaming ? <RenameDialog book={renaming} onSave={(title, author) => void rename(renaming, title, author)} onCancel={() => setRenaming(null)} /> : null}
      {removing ? <RemoveDialog book={removing} onConfirm={() => void remove(removing)} onCancel={() => setRemoving(null)} /> : null}
    </div>
  );
}

/** The book's cover image as an object URL, when it has one. */
export function useCoverUrl(book: BookRecord): string | null {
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


type CardProps = { book: BookRecord; cloud?: boolean; onOpen: () => void; menu: boolean; onMenu: (on: boolean) => void; onRename: () => void; onRemove: () => void; onMark: (read: boolean) => void; onAttach: () => void; onCopy?: () => void; onSendBack?: () => void };

/** "12%", "Done", or nothing. A book just begun reads 1%, never "New": it is in Reading, so it shows a place. */
function progressLabel(book: BookRecord, status: ReadStatus): string {
  if (book.noFile) return "";
  if (status === "finished") return "Done";
  return book.progress > 0 ? `${Math.max(1, Math.round(book.progress * 100))}%` : "";
}

/** The quiet second line: author, and what kind of thing it is when it is not a book. */
function byline(book: BookRecord): string {
  const kind = book.kind === "article" ? "Article" : book.kind === "pdf" ? `PDF${book.pages ? ` · ${book.pages} pages` : ""}` : "";
  return [book.author, kind].filter(Boolean).join(" · ");
}

/**
 * A right-click or a long press opens the book's menu (like Books). A small borderless "…" is the visible, keyboard-reachable way in:
 * hidden until hover or focus with a mouse, always faintly there on touch (a swipe or long press has no visible cue).
 */
function useMenuGestures(onMenu: (on: boolean) => void) {
  const timer = useRef(0);
  const fired = useRef(false);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const stop = () => { window.clearTimeout(timer.current); origin.current = null; };
  return {
    onContextMenu: (event: ReactMouse) => { event.preventDefault(); stop(); onMenu(true); },
    onTouchStart: (event: ReactTouch) => {
      if (event.touches.length !== 1) return stop();
      if ((event.target as Element).closest?.("[data-menu-root]")) return;
      fired.current = false;
      origin.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => { fired.current = true; origin.current = null; onMenu(true); }, 480);
    },
    onTouchMove: (event: ReactTouch) => {
      const from = origin.current;
      if (from && Math.hypot(event.touches[0].clientX - from.x, event.touches[0].clientY - from.y) > 8) stop();
    },
    onTouchEnd: stop,
    onTouchCancel: stop,
    // The tap that ends a long press must not also open the book.
    onClickCapture: (event: ReactMouse) => {
      if (!fired.current) return;
      fired.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

function BookMenu({ book, open, onMenu, onRename, onRemove, onMark, onAttach, onCopy, onSendBack, video }: Omit<CardProps, "cloud" | "onOpen" | "menu"> & { open: boolean; onCopy?: () => void; onSendBack?: () => void; /** A shared video: Mark as finished / unfinished and Remove only. */ video?: { finished: boolean } }) {
  const status = video ? (video.finished ? "finished" : "reading") : bookStatus(book);
  // Articles and videos finish (like a book is read): the same read mark, their own words.
  const finishWords = Boolean(video) || book.kind === "article";
  const root = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState<{ top: number; left: number } | null>(null);
  // The menu floats above the shelf (the shelf scrolls and would clip it): below the "…" when it fits, above it when the
  // screen ends first (the tab bar and the + button count as the end), and never off the sides.
  useLayoutEffect(() => {
    if (!open) { setSpot(null); return; }
    const menu = root.current?.querySelector<HTMLElement>("[data-testid=book-menu]");
    const anchor = root.current?.querySelector<HTMLElement>("[data-testid=book-more]");
    if (!menu || !anchor) return;
    const a = anchor.getBoundingClientRect();
    const bottomEdge = window.innerHeight - (document.querySelector(".has-tabs") ? 104 : 12);
    const below = a.bottom + 4;
    const top = below + menu.offsetHeight <= bottomEdge ? below : Math.max(12, a.top - 4 - menu.offsetHeight);
    const left = Math.min(Math.max(12, a.right + 8 - menu.offsetWidth), window.innerWidth - menu.offsetWidth - 12);
    setSpot({ top, left });
  }, [open]);
  // If the shelf scrolls (or the window changes) so the "…" moves away from the menu, close it, like a native menu.
  useEffect(() => {
    if (!open) return;
    const anchor = root.current?.querySelector<HTMLElement>("[data-testid=book-more]");
    if (!anchor) return;
    const start = anchor.getBoundingClientRect();
    const check = () => {
      const now = anchor.getBoundingClientRect();
      if (Math.abs(now.top - start.top) > 3 || Math.abs(now.left - start.left) > 3) onMenu(false);
    };
    window.addEventListener("scroll", check, true);
    window.addEventListener("resize", check);
    return () => { window.removeEventListener("scroll", check, true); window.removeEventListener("resize", check); };
  }, [open]);
  // A menu opened from the keyboard or a click on the "…" puts focus on its first action (once it is placed and visible);
  // one opened by a right-click or a long press leaves focus where it was. Escape hands focus back to the "…".
  useEffect(() => {
    if (!open || !spot) return;
    const first = root.current?.querySelector<HTMLElement>("[role=menuitem]");
    if (root.current?.contains(document.activeElement)) first?.focus();
  }, [open, spot]);
  const keys = (event: ReactKey) => {
    if (!open) return;
    const items = [...(root.current?.querySelectorAll<HTMLElement>("[role=menuitem]") || [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      onMenu(false);
      root.current?.querySelector<HTMLElement>("[data-testid=book-more]")?.focus();
    }
  };
  return (
    <div className="book-menu-root" data-menu-root ref={root} onKeyDown={keys}>
      <button type="button" className="book-more" aria-label="Options" aria-haspopup="menu" aria-expanded={open} data-testid="book-more" onClick={() => onMenu(!open)}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="4.5" cy="10" r="1.5" /><circle cx="10" cy="10" r="1.5" /><circle cx="15.5" cy="10" r="1.5" /></svg>
      </button>
      {open ? (
        <div className="book-menu" role="menu" data-testid="book-menu" style={spot ? { top: spot.top, left: spot.left } : { visibility: "hidden", top: 0, left: 0 }}>
          {book.noFile ? <button type="button" role="menuitem" data-testid="menu-attach" onClick={onAttach}>Add the EPUB…</button> : null}
          {video ? null : <button type="button" role="menuitem" data-testid="menu-rename" onClick={onRename}>Rename…</button>}
          {finishWords ? (
            status === "finished"
              ? <button type="button" role="menuitem" data-testid="menu-unfinished" onClick={() => onMark(false)}>Mark as unfinished</button>
              : <button type="button" role="menuitem" data-testid="menu-finished" onClick={() => onMark(true)}>Mark as finished</button>
          ) : (<>
            {book.noFile ? null : status !== "finished" ? <button type="button" role="menuitem" data-testid="menu-read" onClick={() => onMark(true)}>Mark as read</button> : null}
            {book.noFile ? null : status !== "unread" ? <button type="button" role="menuitem" data-testid="menu-unread" onClick={() => onMark(false)}>Mark as unread</button> : null}
          </>)}
          {onCopy && (video || book.kind === "article") ? <button type="button" role="menuitem" data-testid="menu-copy-link" onClick={onCopy}>Copy link</button> : null}
          {onSendBack && (video || book.kind === "article") ? <button type="button" role="menuitem" data-testid="menu-send-back" onClick={onSendBack}>Send back to Inbox</button> : null}
          <button type="button" role="menuitem" className="danger" data-testid="menu-delete" onClick={onRemove}>{video ? "Remove video…" : book.kind === "article" ? "Remove article…" : book.kind === "pdf" ? "Remove PDF…" : "Remove book…"}</button>
        </div>
      ) : null}
    </div>
  );
}

function Cover({ book, cloud, onOpen, menu, ...actions }: CardProps) {
  const url = useCoverUrl(book);
  const status = bookStatus(book);
  const label = progressLabel(book, status);
  const gestures = useMenuGestures(actions.onMenu);
  const article = book.kind === "article";
  return (
    <div className={`cover-card${menu ? " menu-open" : ""}`} data-testid="cover-card" data-status={status} data-kind={book.kind || "book"} {...gestures}>
      <button className="cover-open" onClick={onOpen} aria-label={book.title}>
        <div className={`${book.noFile ? "plate waiting" : "plate"}${url ? "" : " typeset"}`} style={{ ["--c" as string]: book.color, ["--ink" as string]: book.ink, backgroundImage: url ? `url(${url})` : undefined, color: url ? "#f4efe6" : book.ink }}>
          {url ? null : (<>{article ? <span className="plate-kind" aria-hidden="true">Article</span> : null}<strong>{book.title}</strong><span className="plate-rule" aria-hidden="true" /><em>{book.author}</em></>)}
          {book.noFile ? <span className="waiting-tag" data-testid="waiting-tag">No file yet</span> : null}
          {book.kind === "pdf" ? <span className="plate-tag" aria-hidden="true">PDF</span> : null}
        </div>
        <div className="meta"><b>{book.title}</b><span>{byline(book)}</span>{cloud ? <span className="cloud" data-testid="cloud-badge">In your cloud · tap to download</span> : null}</div>
      </button>
      <div className="under">{!book.noFile && (book.progress > 0 || status === "finished") ? <span className="cover-bar" aria-hidden="true"><i style={{ width: `${status === "finished" ? 100 : Math.max(2, Math.round(book.progress * 100))}%` }} /></span> : null}<span className="pct" data-done={status === "finished" ? "" : undefined}>{label}</span><BookMenu book={book} open={menu} {...actions} onCopy={book.kind === "article" && book.url ? actions.onCopy : undefined} /></div>
    </div>
  );
}

function Row({ book, cloud, onOpen, menu, ...actions }: CardProps) {
  const url = useCoverUrl(book);
  const status = bookStatus(book);
  const label = book.noFile ? "No file yet" : progressLabel(book, status);
  const gestures = useMenuGestures(actions.onMenu);
  return (
    <div className={`shelf-row${menu ? " menu-open" : ""}`} role="listitem" data-testid="list-row" data-status={status} data-kind={book.kind || "book"} {...gestures}>
      <button className="row-open" onClick={onOpen} aria-label={book.title}>
        <span className={`thumb${url ? "" : " typeset"}`} style={{ ["--c" as string]: book.color, ["--ink" as string]: book.ink, backgroundImage: url ? `url(${url})` : undefined }} aria-hidden="true">{url ? null : book.title.replace(/^[^\p{L}\p{N}]+/u, "").slice(0, 1)}</span>
        <span className="row-text">
          <b>{book.title}</b>
          <span className="row-by">{byline(book)}</span>
          {label ? <span className="row-pct" data-done={status === "finished" ? "" : undefined}>{label}</span> : null}
          {cloud ? <span className="cloud" data-testid="cloud-badge">In your cloud · tap to download</span> : null}
        </span>
      </button>
      <BookMenu book={book} open={menu} {...actions} onCopy={book.kind === "article" && book.url ? actions.onCopy : undefined} />
    </div>
  );
}

const STAGES = ["reading", "watching", "unread", "finished"] as const;
type Stage = (typeof STAGES)[number];
const EMPTY: Record<Stage, string> = {
  reading: "Nothing in progress. An article moves here from the Inbox once you are 5% in.",
  watching: "No videos in progress. A YouTube video moves here from the Inbox once you start watching.",
  unread: "No books waiting to be read.",
  finished: "Nothing finished yet.",
};

/** A started YouTube video on the shelf: its thumbnail with the red play icon, the title, and how far it is watched. */
function VideoCard({ item, row, onOpen, menu, onMenu, onMark, onRemove, onCopy, onSendBack }: { item: Highlight; row: boolean; onOpen: () => void; menu: boolean; onMenu: (on: boolean) => void; onMark: (finished: boolean) => void; onRemove: () => void; onSendBack: () => void; onCopy: () => void }) {
  const id = item.url ? youtubeId(item.url) : null;
  const stage = videoStage(item);
  const finished = stage === "finished";
  const pct = Math.round(progressOf(item) * 100);
  const label = finished ? "Watched" : pct ? `${pct}%` : "";
  const gestures = useMenuGestures(onMenu);
  const asBook = { id: item.id, title: item.text, author: "", progress: progressOf(item) } as unknown as BookRecord;
  const thumb = id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : undefined;
  const site = item.siteName || "YouTube";
  return (
    <div className={`video-card${row ? " as-row" : ""}${menu ? " menu-open" : ""}`} role="listitem" data-testid="video-card" data-status={stage || ""} {...gestures}>
      <button type="button" className="video-open" onClick={onOpen} aria-label={item.text}>
        <span className="video-thumb" style={thumb ? { backgroundImage: `url(${thumb})` } : undefined}>
          <span className="video-play"><YouTubeIcon /></span>
          {!finished && pct ? <span className="video-track" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span> : null}
        </span>
        <span className="video-meta"><b>{item.text}</b><span>{site}</span></span>
      </button>
      <div className="under"><span className="pct" data-done={finished ? "" : undefined}>{label}</span><BookMenu book={asBook} open={menu} onMenu={onMenu} onRename={() => undefined} onRemove={onRemove} onMark={onMark} onAttach={() => undefined} onCopy={item.url ? onCopy : undefined} onSendBack={onSendBack} video={{ finished }} /></div>
    </div>
  );
}

function Dialog({ title, children, onCancel, label }: { title: string; children: React.ReactNode; onCancel: () => void; label: string }) {
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); onCancel(); } };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [onCancel]);
  useScrollLock(true);
  return (
    <div className="dialog-backdrop" data-testid="dialog-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
      <div className="dialog" data-sheet="" role="dialog" aria-modal="true" aria-label={label} data-testid="dialog">
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

function RenameDialog({ book, onSave, onCancel }: { book: BookRecord; onSave: (title: string, author: string) => void; onCancel: () => void }) {
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author);
  const ok = Boolean(title.trim());
  return (
    <Dialog title={book.kind === "article" ? "Rename article" : "Rename book"} label="Rename" onCancel={onCancel}>
      <form onSubmit={(event) => { event.preventDefault(); if (ok) onSave(title, author); }}>
        <label>Title<input autoFocus value={title} aria-label="Title" data-testid="rename-title" onChange={(event) => setTitle(event.target.value)} /></label>
        <label>Author <i>(optional)</i><input value={author} aria-label="Author" data-testid="rename-author" onChange={(event) => setAuthor(event.target.value)} /></label>
        <div className="dialog-actions">
          <button type="button" className="add" onClick={onCancel}>Cancel</button>
          <button type="submit" className="btn" disabled={!ok} data-testid="rename-save">Save</button>
        </div>
      </form>
    </Dialog>
  );
}

function RemoveDialog({ book, onConfirm, onCancel }: { book: BookRecord; onConfirm: () => void; onCancel: () => void }) {
  return (
    <Dialog title={`Remove “${book.title}”?`} label="Remove" onCancel={onCancel}>
      <p>{book.noFile ? "This book has no file yet, so only its entry is removed, on every device." : null}{book.noFile ? null : book.kind === "article" ? "The saved article" : "The book file"}{book.noFile ? null : " is deleted from this device and from your cloud copy, on every device."} Passages you kept from it stay in your Vault, marked as removed.</p>
      <div className="dialog-actions">
        <button type="button" className="add" autoFocus onClick={onCancel} data-testid="remove-cancel">Cancel</button>
        <button type="button" className="btn danger-btn" onClick={onConfirm} data-testid="remove-confirm">Remove</button>
      </div>
    </Dialog>
  );
}
