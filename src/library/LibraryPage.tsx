import { SyncStatus } from "../sync/SyncStatus";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { importArticle } from "./importArticle";
import { importBook } from "./importBook";
import { bookGeometry, chunkPiles, pileGeometry } from "../spine/layout";
import { dressPile, knownPose, knownType } from "../spine/palette";
import { loadSpineFonts, paintInto, paintTightLoupe, PAD, sprite, spriteSize, titleBoxes, type BookSpec } from "../spine/render";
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
  const [active, setActive] = useState<string | null>(null);
  const [loupe, setLoupe] = useState<Loupe | null>(null);
  const [stageWidth, setStageWidth] = useState(0);
  const [fontsReady, setFontsReady] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const loupeCanvas = useRef<HTMLCanvasElement>(null);
  const specsRef = useRef(new Map<string, BookLayout>());
  const moved = useRef(false);
  const dragging = useRef(false);
  const activeId = useRef<string | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const booksRef = useRef(books);
  booksRef.current = books;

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

  useEffect(() => {
    let live = true;
    void loadSpineFonts().then(() => { if (live) setFontsReady(true); });
    return () => { live = false; };
  }, []);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => {
      const style = getComputedStyle(stage);
      const width = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      setStageWidth((old) => (Math.abs(old - width) > 2 ? Math.round(width) : old));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [settings.view, books.length === 0]);

  const piles = useMemo(() => chunkPiles(books), [books]);
  const geometry = pileGeometry(stageWidth || 360, piles.length);
  const layouts = useMemo(() => {
    const map = new Map<string, BookLayout>();
    let previous = new Set<number>();
    piles.forEach((pile, pileIndex) => {
      // Neighbouring piles lean on different colours, so the library reads as many books.
      const dress = dressPile(pile, previous);
      previous = new Set(dress.map((item) => item.swatch));
      pile.forEach((book, index) => {
        const g = bookGeometry(book.id, book.wordCount, index, geometry.pw);
        const pose = knownPose(book.title);
        if (pose) {
          const ratio = g.h / g.w;
          g.w = Math.round((geometry.pw - geometry.pw * 0.05) * pose.len);
          g.h = Math.max(12, Math.round(g.w * ratio));
          g.shift = Math.round(geometry.pw * pose.shift);
          g.tilt = pose.tilt;
        }
        const type = knownType(book.title);
        const font = type?.font ?? g.font;
        const finish = type?.finish ?? g.finish;
        const deco = type?.deco ?? g.deco;
        const spec: BookSpec = {
          key: `${book.id}:${dress[index].swatch}:${dress[index].material}:${font}:${finish}:${deco}`,
          title: book.title,
          author: book.author,
          color: dress[index].color,
          ink: dress[index].ink,
          material: dress[index].material,
          finish,
          deco,
          font,
          w: g.w,
          h: g.h,
          ex: g.ex,
          ey: g.ey,
        };
        map.set(book.id, { spec, shift: g.shift, tilt: g.tilt, pile: pileIndex, index });
      });
    });
    return map;
  }, [piles, geometry.pw]);
  specsRef.current = layouts;

  // Warm the magnified sprites while the reader is still looking, so the first press is instant.
  useEffect(() => {
    if (!fontsReady || settings.view !== "piles") return;
    const queue = [...layouts.values()];
    let handle = 0;
    const step = () => {
      const started = performance.now();
      while (queue.length && performance.now() - started < 6) {
        const spec = queue.shift()!.spec;
        const phone = window.innerWidth < 600;
        sprite(spec, loupeScale(magFor(spec, phone ? PHONE_LENS : DESK_LENS, phone ? PHONE_LENS : DESK_LENS_H, phone)));
      }
      if (queue.length) handle = window.setTimeout(step, 16);
    };
    handle = window.setTimeout(step, 250);
    return () => window.clearTimeout(handle);
  }, [layouts, fontsReady, settings.view]);

  // Draw the loupe: a real magnification of the pile under the finger.
  useLayoutEffect(() => {
    const canvas = loupeCanvas.current;
    if (!loupe || !canvas) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const size = loupe.size;
    const tall = loupe.height;
    if (canvas.width !== Math.round(size * dpr) || canvas.height !== Math.round(tall * dpr)) { canvas.width = Math.round(size * dpr); canvas.height = Math.round(tall * dpr); }
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#efe4de";
    ctx.fillRect(0, 0, size, tall);
    ctx.translate(size / 2, tall / 2);
    ctx.scale(loupe.mag, loupe.mag);
    ctx.translate(-loupe.cx, -loupe.cy);
    const scale = loupeScale(loupe.mag);
    const layout = specsRef.current.get(loupe.id);
    const tight = loupe.tight && layout;
    if (tight) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintTightLoupe(ctx, layout.spec, size, layout.tilt, loupe.mag);
    } else {
      const nodes = [...document.querySelectorAll<HTMLElement>(`[data-pile="${loupe.pile}"] [data-testid=book]`)].reverse();
      for (const node of nodes) {
        const item = specsRef.current.get(node.dataset.id || "");
        const art = node.querySelector("canvas");
        if (!item || !art) continue;
        const rect = art.getBoundingClientRect();
        const { width, height } = spriteSize(item.spec);
        const tilt = node.classList.contains("out") ? 0 : item.tilt;
        ctx.save();
        ctx.translate(rect.left + rect.width / 2, rect.top + rect.height / 2);
        ctx.rotate((tilt * Math.PI) / 180);
        ctx.drawImage(sprite(item.spec, scale), -width / 2, -height / 2, width, height);
        ctx.restore();
      }
    }
  }, [loupe]);

  function clearLoupe() {
    dragging.current = false;
    activeId.current = null;
    setActive(null);
    setLoupe(null);
  }

  function focus(element: HTMLElement, fingerX: number) {
    const id = element.dataset.id || "";
    const layout = specsRef.current.get(id);
    if (!layout) return;
    const rect = element.getBoundingClientRect();
    const phone = window.innerWidth < 600;
    // A round lens on the phone, as in the mockup; a wider capsule on desktop where spines are long.
    const size = phone ? PHONE_LENS : DESK_LENS;
    const height = phone ? PHONE_LENS : DESK_LENS_H;
    const tight = phone;
    const mag = magFor(layout.spec, size, height, tight);
    const box = titleBoxes.get(layout.spec.key);
    const art = element.querySelector("canvas")?.getBoundingClientRect();
    const titleX = box && art ? art.left + box.cx : rect.left + rect.width / 2;
    const titleWidth = box?.width || layout.spec.w * 0.6;
    const visible = size / mag;
    const cx = tight
      ? titleX
      : titleWidth * 1.04 <= visible
        ? titleX + Math.max(-1, Math.min(1, (fingerX - titleX) / (rect.width / 2))) * rect.width * 0.05
        : Math.min(Math.max(fingerX, titleX - titleWidth / 2 + visible / 2 - 10), titleX + titleWidth / 2 - visible / 2 + 10);
    const cy = rect.top + rect.height / 2;
    const left = Math.min(Math.max(8, cx - size / 2), window.innerWidth - size - 8);
    // Above the whole pile, like the mockup, so the lens never hides another spine.
    const pileTop = element.closest(".pile")?.querySelector("[data-testid=book]")?.getBoundingClientRect().top ?? rect.top;
    const top = Math.max(8, Math.min(rect.top, pileTop) - height - (phone ? 22 : 18) - Math.round(layout.spec.ey));
    if (activeId.current !== id) {
      activeId.current = id;
      navigator.vibrate?.(10);
    }
    setActive(id);
    setLoupe({ id, pile: layout.pile, cx, cy, left, top, size, height, mag, tight });
  }

  function bookFromPoint(x: number, y: number): HTMLElement | null {
    const buttons = [...document.querySelectorAll<HTMLElement>("[data-testid=book]")];
    let best: HTMLElement | null = null;
    let bestDist = Infinity;
    for (const button of buttons) {
      const rect = button.getBoundingClientRect();
      if (x < rect.left - 28 || x > rect.right + 36) continue;
      const dist = Math.abs(y - (rect.top + rect.height / 2));
      if (dist < bestDist) {
        bestDist = dist;
        best = button;
      }
    }
    return bestDist < 96 ? best : null;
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

  const dpr = typeof window === "undefined" ? 1 : Math.min(3, window.devicePixelRatio || 1);

  return (
    <div className="app" data-testid="library">
      <header className="bar">
        <div>
          <h1 className="brand">Library</h1>
          <div className="count">{books.length === 1 ? "1 book" : `${books.length} books`} <SyncStatus /></div>
        </div>
        <div className="tools">
          <div className="view-switch">
            <div className="view-toggle">
              <button className={settings.view === "piles" ? "on" : ""} onClick={() => onSettings({ ...settings, view: "piles" })}>Piles</button>
              <span>|</span>
              <button className={settings.view === "covers" ? "on" : ""} onClick={() => onSettings({ ...settings, view: "covers" })}>Covers</button>
            </div>
            <button
              className={`switch${settings.view === "covers" ? " right" : ""}`}
              role="switch"
              aria-checked={settings.view === "covers"}
              aria-label="Show covers"
              onClick={() => onSettings({ ...settings, view: settings.view === "covers" ? "piles" : "covers" })}
            ><i /></button>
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
      <div ref={stageRef} className={`stage${settings.view === "piles" && books.length ? " stage-piles" : ""}`} data-testid={settings.view === "piles" ? "piles" : "covers"}>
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
            {books.map((book) => <Cover key={book.id} book={book} cloud={cloud.has(book.id)} onOpen={() => onOpen(book.id)} />)}
          </div>
        ) : (
          <div className="piles" style={{ gap: `0 ${geometry.gap}px` }} onPointerLeave={() => { if (!dragging.current) clearLoupe(); }}>
            {piles.map((pile, pileIndex) => (
              <div className="pile" key={pile[0]?.id || pileIndex} data-testid="pile" data-pile={pileIndex} style={{ width: geometry.pw, paddingTop: PAD + Math.round(geometry.pw * 0.05) }}>
                {pile.map((book, index) => {
                  const layout = layouts.get(book.id)!;
                  const out = active === book.id;
                  const room = Math.max(0, (stageWidth - geometry.pw * geometry.cols - geometry.gap * (geometry.cols - 1)) / 2 + 6);
                  const pull = out ? Math.min(Math.round(layout.spec.w * 0.06), Math.max(0, (geometry.pw - layout.spec.w) / 2 - layout.shift + room)) : 0;
                  return (
                    <button
                      key={book.id}
                      className={`book${out ? " out" : ""}`}
                      data-id={book.id}
                      style={{
                        width: layout.spec.w,
                        height: layout.spec.h,
                        zIndex: out ? 50 : pile.length - index + 1,
                        transform: `translate3d(${layout.shift + pull}px, 0, 0) rotate(${out ? 0 : layout.tilt}deg)`,
                      }}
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
                      <BookArt spec={layout.spec} scale={dpr} ready={fontsReady} />
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
      {loupe ? (
        <div className={`loupe${loupe.height < loupe.size ? " capsule" : ""}`} data-testid="loupe" style={{ left: loupe.left, top: loupe.top, width: loupe.size, height: loupe.height }}>
          <canvas ref={loupeCanvas} style={{ width: loupe.size, height: loupe.height }} />
          <span className="loupe-shine" />
          <span className="loupe-title">{books.find((book) => book.id === loupe.id)?.title}</span>
        </div>
      ) : null}
      {busy ? <p className="busy" style={{ padding: "0 36px 12px" }}>Adding…</p> : null}
      {error ? <p className="note" style={{ padding: "0 36px 16px" }}>{error}</p> : null}
    </div>
  );
}

const PHONE_LENS = 160;
const DESK_LENS = 360;
const DESK_LENS_H = 124;

/** Enough magnification to make the spine plainly bigger, but the whole title still fits the lens. */
function magFor(spec: BookSpec, size: number, height = size, tight = false) {
  const titleW = titleBoxes.get(spec.key)?.width || spec.w * 0.6;
  if (tight) {
    // Magnify the real hardcover. The title must sit fully in the lens; the spine
    // plus its top board fill as much of the circle as that allows.
    const fill = (height * 0.84) / Math.max(8, spec.h + spec.ey * 0.55);
    const fit = (size * 0.86) / Math.max(24, titleW);
    return Math.max(1.35, Math.min(2.8, Math.round(Math.min(fill, fit) * 20) / 20));
  }
  const floor = size > PHONE_LENS ? 1.3 : 1.2;
  return Math.max(floor, Math.min(2.2, Math.round(((size * 0.8) / titleW) * 20) / 20));
}

function loupeScale(mag: number) {
  // Cap at 4x so prewarm stays cheap; the lens is only 160 CSS pixels wide.
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  return dpr * Math.min(2, Math.ceil(mag * 2) / 2);
}

type BookLayout = { spec: BookSpec; shift: number; tilt: number; pile: number; index: number };

type Loupe = {
  id: string;
  pile: number;
  cx: number;
  cy: number;
  left: number;
  top: number;
  size: number;
  height: number;
  mag: number;
  tight: boolean;
};

const BookArt = memo(function BookArt({ spec, scale, ready }: { spec: BookSpec; scale: number; ready: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (!ready || !ref.current) return;
    const started = performance.now();
    paintInto(ref.current, spec, scale);
    ref.current.dataset.painted = "1";
    const perf = window.__vellumPerf || {};
    window.__vellumPerf = { ...perf, spriteMs: Math.round(((perf as { spriteMs?: number }).spriteMs || 0) + performance.now() - started) };
  }, [spec.key, spec.w, spec.h, scale, ready]);
  const { width, height } = spriteSize(spec);
  return (
    <>
      <canvas ref={ref} className="art" aria-hidden="true" style={{ width, height, left: -(PAD + spec.ex), top: -(PAD + spec.ey) }} />
      <span className="title-text">{spec.title}</span>
    </>
  );
});

function Cover({ book, cloud, onOpen }: { book: BookRecord; cloud?: boolean; onOpen: () => void }) {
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
      <div className="meta"><b>{book.title}</b><span>{book.author}</span>{cloud ? <span className="cloud" data-testid="cloud-badge">In your cloud · tap to download</span> : null}</div>
      <div className="under"><div className="track"><i style={{ width: `${percent}%` }} /></div><span className="pct">{percent ? `${percent}%` : ""}</span></div>
    </button>
  );
}
