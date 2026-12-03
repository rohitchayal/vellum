import { useEffect, useMemo, useRef, useState } from "react";
import { applyChromeTheme, useSystemDark } from "./display";
import { readingPrefs } from "./reader/prefs";
import { LibraryPage } from "./library/LibraryPage";
import { ReaderPage } from "./reader/ReaderPage";
import { VaultPage } from "./vault/VaultPage";
import { AppFallback, Boundary } from "./Boundary";
import { startSync } from "./sync/engine";
import { startPersistence } from "./sync/persist";
import { useSyncInfo } from "./sync/SyncStatus";
import { getBook, getSettings, listBooks, putSettings, type BookRecord, type Settings } from "./storage/db";
import { importArticle } from "./library/importArticle";
import { ShortcutPage } from "./vault/ShortcutPage";

function pathOf() {
  return window.location.pathname + window.location.search;
}

export function App() {
  return (
    <Boundary name="app" fallback={<AppFallback />}>
      <Screens />
    </Boundary>
  );
}

function Screens() {
  const [path, setPath] = useState(pathOf);
  const [books, setBooks] = useState<BookRecord[] | null>(null);
  const [settings, setSettings] = useState<Settings>({ theme: "light", fontSize: 20, view: "grid" });
  const [error, setError] = useState("");

  useEffect(() => {
    const onPop = () => setPath(pathOf());
    window.addEventListener("popstate", onPop);
    const started = performance.now();
    Promise.all([listBooks(), getSettings()]).then(([rows, prefs]) => {
      setBooks(rows);
      setSettings(prefs);
      const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      window.__vellumPerf = { ...(window.__vellumPerf || {}), shellMs: Math.round(nav?.domContentLoadedEventEnd || performance.now() - started) };
    }).catch(() => setError("The library could not be opened."));
    startSync();
    startPersistence();
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Another device changed something: refresh what is on screen. Settings are applied outside the reader so a
  // change on one device never reflows the page you are reading on another.
  const pathRef = useRef(path);
  pathRef.current = path;
  const reading = useRef(false);
  useEffect(() => {
    const apply = async (what: { books?: boolean; settings?: boolean }) => {
      if (what.books) {
        const rows = await listBooks();
        setBooks((old) => (reading.current && old ? rows.map((row) => old.find((item) => item.id === row.id && pathRef.current.startsWith(`/read/${encodeURIComponent(row.id)}`)) || row) : rows));
      }
      if (what.settings && !reading.current && !saveTimer.current) setSettings(await getSettings());
    };
    const onSynced = (event: Event) => void apply((event as CustomEvent).detail || {});
    window.addEventListener("vellum:synced", onSynced);
    return () => window.removeEventListener("vellum:synced", onSynced);
  }, []);

  const go = (next: string) => {
    window.history.pushState({}, "", next);
    setPath(next);
  };

  // Settings apply at once; the write to IndexedDB is coalesced (a slider sends many changes).
  const saveTimer = useRef(0);
  const updateSettings = (next: Settings) => {
    setSettings(next);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { saveTimer.current = 0; void putSettings(next); }, 250);
  };
  const systemDark = useSystemDark();
  const prefs = useMemo(() => readingPrefs(settings, systemDark), [settings, systemDark]);
  useEffect(() => applyChromeTheme(prefs.theme), [prefs.theme]);

  const [pathname, search = ""] = path.split("?");
  const readMatch = pathname.match(/^\/read\/([^/]+)/);
  reading.current = Boolean(readMatch);
  const sync = useSyncInfo();
  // Back from the reader: pick up settings changed elsewhere meanwhile.
  useEffect(() => {
    if (!readMatch && !saveTimer.current) void getSettings().then(setSettings);
    // ...and the newest reading place of every book (another device may have read on while this one was open).
    if (!readMatch) {
      void listBooks().then((rows) => setBooks((old) => rows.map((row) => {
        const mine = old?.find((item) => item.id === row.id);
        return mine && (mine.locator?.at || 0) > (row.locator?.at || 0) ? mine : row;
      }))).catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(readMatch)]);
  const bookId = readMatch ? decodeURIComponent(readMatch[1]) : undefined;
  const jump = new URLSearchParams(search).get("hl") || undefined;

  if (books === null) return <div className="app"><p className="note" style={{ padding: 28 }}>Opening your library…</p></div>;

  if (bookId) {
    const book = books.find((item) => item.id === bookId);
    // Opened from a link before this device has pulled the library: wait for the first sync instead of saying it is missing.
    if (!book && sync.state !== "off" && sync.state !== "signin" && sync.lastSync === null) return <div className="app"><p className="note" style={{ padding: 28 }}>Opening your library…</p></div>;
    if (!book) return <Missing onBack={() => go("/")} />;
    return (
      <ReaderPage
        key={`${book.id}:${jump || ""}`}
        book={book}
        jump={jump}
        onVault={() => go("/vault")}
        settings={settings}
        prefs={prefs}
        onSettings={updateSettings}
        onBack={() => go("/")}
        onBook={(next) => setBooks((rows) => rows?.map((item) => (item.id === next.id ? next : item)) || rows)}
      />
    );
  }

  if (pathname === "/vault") {
    return (
      <VaultPage
        books={books}
        onBack={() => go("/")}
        onJump={(item) => go(`/read/${encodeURIComponent(item.bookId)}?hl=${encodeURIComponent(item.id)}`)}
        onSaveArticle={async (url) => {
          const article = await importArticle(url);
          setBooks((rows) => (rows?.some((row) => row.id === article.id) ? rows : [article, ...(rows || [])]));
          return article.id;
        }}
        onOpenBook={(id) => go(`/read/${encodeURIComponent(id)}`)}
        onShortcut={() => go("/shortcut")}
      />
    );
  }

  if (pathname === "/shortcut") return <ShortcutPage onBack={() => go("/vault")} />;

  return <LibraryPage onVault={() => go("/vault")} books={books} setBooks={setBooks} settings={settings} onSettings={updateSettings} onOpen={(id) => go(`/read/${id}`)} error={error} setError={setError} />;
}

function Missing({ onBack }: { onBack: () => void }) {
  return (
    <div className="app">
      <p className="note" style={{ padding: 28 }}>That book is not in this library. <button className="btn" onClick={onBack}>Back</button></p>
    </div>
  );
}

export async function refreshBook(id: string, setBooks: (value: BookRecord[] | ((rows: BookRecord[] | null) => BookRecord[] | null)) => void) {
  const next = await getBook(id);
  if (!next) return;
  setBooks((rows) => rows?.map((item) => (item.id === id ? next : item)) || rows);
}

declare global {
  interface Window {
    __vellumDeltas?: number[];
    __vellumErrors?: string[];
    __vellumPerf?: { shellMs?: number; openMs?: number; turnMs?: number; inpMs?: number; spriteMs?: number; vaultMs?: number; searchMs?: number; indexMs?: number; results?: number; readerOpenMs?: number; reflowMs?: number; reflowPages?: number };
  }
}
