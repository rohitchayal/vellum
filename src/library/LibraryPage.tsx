import { useEffect, useRef, useState, type PointerEvent } from "react";
import { importBook } from "./importBook";
import { chunkPiles, placement } from "../spine/layout";
import { loadBytes } from "../storage/files";
import type { BookRecord, Settings } from "../storage/db";

export function LibraryPage({
  books,
  setBooks,
  settings,
  onSettings,
  onOpen,
  error,
  setError,
}: {
  books: BookRecord[];
  setBooks: (value: BookRecord[] | ((rows: BookRecord[] | null) => BookRecord[] | null)) => void;
  settings: Settings;
  onSettings: (settings: Settings) => void;
  onOpen: (id: string) => void;
  error: string;
  setError: (value: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [loupe, setLoupe] = useState<Loupe | null>(null);
  const moved = useRef(false);
  const dragging = useRef(false);
  const activeId = useRef<string | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const booksRef = useRef(books);
  booksRef.current = books;

  useEffect(() => {
    if (!loupe) return;
    const node = document.querySelector<HTMLElement>(".book.out");
    const stage = node?.closest<HTMLElement>(".stage");
    if (!node || !stage) return;
    const limit = stage.getBoundingClientRect().bottom - 12;
    const current = node.getBoundingClientRect();
    if (current.bottom > limit) stage.scrollTop += current.bottom - limit;
    const y = node.getBoundingClientRect().top - loupe.height - 16;
    if (Math.abs(y - loupe.y) > 3) setLoupe({ ...loupe, y: Math.max(6, y) });
  }, [loupe]);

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

  function clearLoupe() {
    dragging.current = false;
    activeId.current = null;
    setActive(null);
    setLoupe(null);
  }

  function focus(element: HTMLElement, fingerX: number) {
    const id = element.dataset.id || "";
    const book = booksRef.current.find((item) => item.id === id);
    if (!book) return;
    const face = element.querySelector(".face")?.getBoundingClientRect();
    let rect = element.getBoundingClientRect();
    const thick = face?.height || parseFloat(element.style.getPropertyValue("--h")) || Math.max(36, rect.height - 12);
    const scale = 1.75;
    const width = Math.min(window.innerWidth - 24, Math.max(220, Math.round(rect.width * 0.9)));
    const height = Math.round(thick * scale);
    const parked = element.classList.contains("out");
    const stage = element.closest(".stage");
    if (!parked && stage) {
      const limit = stage.getBoundingClientRect().bottom - 8;
      const futureBottom = rect.bottom + height + 28;
      if (futureBottom > limit) stage.scrollTop += futureBottom - limit;
      rect = element.getBoundingClientRect();
    }
    const bookTop = parked ? rect.top : rect.top + height + 28;
    const top = bookTop - height - 14;
    const minLeft = Math.max(8, rect.left);
    const maxLeft = Math.min(window.innerWidth - width - 8, rect.right - width);
    const left = Math.min(Math.max(minLeft, maxLeft), Math.max(minLeft, fingerX - width * 0.38));
    const local = Math.min(Math.max(fingerX - rect.left, 0), rect.width);
    const magnified = rect.width * scale;
    const shiftX = Math.min(0, Math.max(width - magnified, width * 0.58 - local * scale));
    if (activeId.current !== id) {
      activeId.current = id;
      navigator.vibrate?.(10);
    }
    setActive(id);
    setLoupe({ id, x: left, y: Math.max(6, top), width, height, slide: 18, shiftX, bookWidth: rect.width, thick, scale });
  }

  function bookFromPoint(x: number, y: number): HTMLElement | null {
    const buttons = [...document.querySelectorAll<HTMLElement>("[data-testid=book]")];
    let best: HTMLElement | null = null;
    let bestDist = Infinity;
    for (const button of buttons) {
      const rect = button.getBoundingClientRect();
      const face = button.querySelector(".face")?.getBoundingClientRect() || rect;
      const center = face.top + face.height / 2;
      if (x < rect.left - 28 || x > rect.right + 36) continue;
      const dist = Math.abs(y - center);
      if (dist < bestDist) {
        bestDist = dist;
        best = button;
      }
    }
    return bestDist < 96 ? best : null;
  }

  const piles = chunkPiles(books);
  const activeBook = books.find((book) => book.id === loupe?.id);

  return (
    <div className="app" data-testid="library">
      <header className="bar">
        <div>
          <h1 className="brand">Library</h1>
          <div className="count">{books.length === 1 ? "1 book" : `${books.length} books`}</div>
        </div>
        <div className="tools">
          <div className="view-toggle">
            <button className={settings.view === "piles" ? "on" : ""} onClick={() => onSettings({ ...settings, view: "piles" })}>Piles</button>
            <span>|</span>
            <button className={settings.view === "covers" ? "on" : ""} onClick={() => onSettings({ ...settings, view: "covers" })}>Covers</button>
          </div>
          <button className="add" onClick={() => input.current?.click()}>Add</button>
          <input ref={input} hidden type="file" accept=".epub,application/epub+zip" multiple onChange={(event) => event.target.files && void add(event.target.files)} />
        </div>
      </header>
      <div className="stage" data-testid={settings.view === "piles" ? "piles" : "covers"}>
        {books.length === 0 ? (
          <div className="empty">
            <div className="kicker">Library</div>
            <h1>No books yet</h1>
            <p className="lede">Drop an EPUB here.<br />It stays on this device.</p>
            <button className="btn" onClick={() => input.current?.click()}>Choose files</button>
            <p className="hint">One file, or several at once.</p>
          </div>
        ) : settings.view === "covers" ? (
          <div className="grid">
            {books.map((book) => <Cover key={book.id} book={book} onOpen={() => onOpen(book.id)} />)}
          </div>
        ) : (
          <div className="piles" onPointerLeave={() => { if (!dragging.current) clearLoupe(); }}>
            {piles.map((pile, index) => (
              <div className="pile" key={pile[0]?.id || index} data-testid="pile">
                {pile.map((book, bookIndex) => {
                  const place = placement(book.id, book.wordCount, bookIndex);
                  const light = book.ink === "#241c16";
                  return (
                    <button
                      key={book.id}
                      className={`book${light ? " light" : ""}${active === book.id ? " out" : ""}`}
                      data-finish={place.finish}
                      data-id={book.id}
                      style={{ ["--h" as string]: `${place.thick}px`, ["--c" as string]: book.color, ["--ink" as string]: book.ink, ["--tilt" as string]: `${place.tilt}deg`, ["--tilt-n" as string]: String(place.tilt), ["--shift" as string]: `${place.shift}px`, ["--w" as string]: `${place.width}%`, ["--out" as string]: loupe?.id === book.id ? `${loupe.slide}px` : "0px", ["--gap" as string]: loupe?.id === book.id ? `${loupe.height + 28}px` : "0px" }}
                      aria-label={book.title}
                      data-testid="book"
                      onPointerEnter={(event) => { if (event.pointerType === "mouse" && !dragging.current) focus(event.currentTarget, event.clientX); }}
                      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
                        if (event.pointerType === "mouse" && event.button !== 0) return;
                        dragging.current = true;
                        origin.current = { x: event.clientX, y: event.clientY };
                        moved.current = false;
                        focus(event.currentTarget, event.clientX || event.currentTarget.getBoundingClientRect().left + 48);
                        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* a synthetic press has no pointer to capture */ }
                      }}
                      onPointerMove={(event) => {
                        if (dragging.current) {
                          if (Math.hypot(event.clientX - origin.current.x, event.clientY - origin.current.y) > 8) moved.current = true;
                          const hit = bookFromPoint(event.clientX, event.clientY) || event.currentTarget;
                          focus(hit, event.clientX);
                          return;
                        }
                        if (event.pointerType === "mouse") focus(event.currentTarget, event.clientX);
                      }}
                      onPointerUp={() => {
                        dragging.current = false;
                        if (moved.current) clearLoupe();
                      }}
                      onClick={() => {
                        if (moved.current) {
                          moved.current = false;
                          return;
                        }
                        onOpen(book.id);
                      }}
                    >
                      <Volume book={book} />
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
      {loupe && activeBook ? (
        <div
          className={`loupe${activeBook.ink === "#241c16" ? " light" : ""}`}
          data-testid="loupe"
          data-finish={finishOf(piles, activeBook)}
          style={{ left: loupe.x, top: loupe.y, width: loupe.width, height: loupe.height, ["--c" as string]: activeBook.color, ["--ink" as string]: activeBook.ink }}
        >
          <span className="loupe-mag" style={{ width: loupe.bookWidth, height: loupe.thick, ["--h" as string]: `${loupe.thick}px`, transform: `translateX(${loupe.shiftX}px) scale(${loupe.scale})`, transformOrigin: "0 0" }}>
            <Volume book={activeBook} bare />
          </span>
          <span className="loupe-shine" />
        </div>
      ) : null}
      {busy ? <p className="busy" style={{ padding: "0 36px 12px" }}>Adding…</p> : null}
      {error ? <p className="note" style={{ padding: "0 36px 16px" }}>{error}</p> : null}
    </div>
  );
}

function finishOf(piles: BookRecord[][], book: BookRecord) {
  for (const pile of piles) {
    const index = pile.findIndex((item) => item.id === book.id);
    if (index >= 0) return placement(book.id, book.wordCount, index).finish;
  }
  return "ink" as const;
}

type Loupe = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  slide: number;
  shiftX: number;
  bookWidth: number;
  thick: number;
  scale: number;
};

function Volume({ book, bare = false }: { book: BookRecord; bare?: boolean }) {
  const long = book.title.length > 26;
  return (
    <>
      {bare ? null : <span className="cap"><span className="gather" /></span>}
      <span className="face">
        <span className="spine">
          <span className={long ? "spine-title long" : "spine-title"}>{book.title}</span>
          <span className="spine-author">{surname(book.author)}</span>
        </span>
        <span className="fore" />
      </span>
    </>
  );
}

function surname(author: string): string {
  const parts = author.trim().split(/\s+/).filter(Boolean);
  return (parts[parts.length - 1] || "BOOK").toUpperCase();
}

function Cover({ book, onOpen }: { book: BookRecord; onOpen: () => void }) {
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
  const percent = Math.round(book.progress * 100);
  return (
    <button className="cover-card" onClick={onOpen} aria-label={book.title}>
      <div className="plate" style={{ ["--c" as string]: book.color, ["--ink" as string]: book.ink, backgroundImage: url ? `url(${url})` : undefined, color: url ? "#f4efe6" : book.ink }}>
        {url ? null : (<><strong>{book.title}</strong><em>{book.author}</em></>)}
      </div>
      <div className="meta"><b>{book.title}</b><span>{book.author}</span></div>
      <div className="under"><div className="track"><i style={{ width: `${percent}%` }} /></div><span className="pct">{percent ? `${percent}%` : ""}</span></div>
    </button>
  );
}
