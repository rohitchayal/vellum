import { useEffect, useMemo, useRef, useState } from "react";
import { applyChromeTheme, Dimmer, useSystemDark } from "./display";
import { readingPrefs } from "./reader/prefs";
import { LibraryPage } from "./library/LibraryPage";
import { ReaderPage } from "./reader/ReaderPage";
import { VaultPage } from "./vault/VaultPage";
import { getBook, getSettings, listBooks, putSettings, type BookRecord, type Settings } from "./storage/db";

function pathOf() {
  return window.location.pathname + window.location.search;
}

export function App() {
  return (
    <>
      <Screens />
      <Dimmer />
    </>
  );
}

function Screens() {
  const [path, setPath] = useState(pathOf);
  const [books, setBooks] = useState<BookRecord[] | null>(null);
  const [settings, setSettings] = useState<Settings>({ theme: "light", fontSize: 20, view: "piles" });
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
    return () => window.removeEventListener("popstate", onPop);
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
    saveTimer.current = window.setTimeout(() => void putSettings(next), 250);
  };
  const systemDark = useSystemDark();
  const prefs = useMemo(() => readingPrefs(settings, systemDark), [settings, systemDark]);
  useEffect(() => applyChromeTheme(prefs.theme), [prefs.theme]);

  const [pathname, search = ""] = path.split("?");
  const readMatch = pathname.match(/^\/read\/([^/]+)/);
  const bookId = readMatch ? decodeURIComponent(readMatch[1]) : undefined;
  const jump = new URLSearchParams(search).get("hl") || undefined;

  if (books === null) return <div className="app"><p className="note" style={{ padding: 28 }}>Opening your library…</p></div>;

  if (bookId) {
    const book = books.find((item) => item.id === bookId);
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
    return <VaultPage books={books} onBack={() => go("/")} onJump={(item) => go(`/read/${encodeURIComponent(item.bookId)}?hl=${encodeURIComponent(item.id)}`)} />;
  }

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
    __vellumPerf?: { shellMs?: number; openMs?: number; turnMs?: number; inpMs?: number; spriteMs?: number; vaultMs?: number; searchMs?: number; indexMs?: number; results?: number; readerOpenMs?: number; reflowMs?: number; reflowPages?: number };
  }
}
