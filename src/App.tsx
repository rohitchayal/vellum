import { useEffect, useState } from "react";
import { LibraryPage } from "./library/LibraryPage";
import { ReaderPage } from "./reader/ReaderPage";
import { getBook, getSettings, listBooks, putSettings, type BookRecord, type Settings } from "./storage/db";

function pathOf() {
  return window.location.pathname;
}

export function App() {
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

  const updateSettings = (next: Settings) => {
    setSettings(next);
    void putSettings(next);
  };

  const readMatch = path.match(/^\/read\/([^/]+)/);
  const bookId = readMatch?.[1];

  if (books === null) return <div className="app"><p className="note" style={{ padding: 28 }}>Opening your library…</p></div>;

  if (bookId) {
    const book = books.find((item) => item.id === bookId);
    if (!book) return <Missing onBack={() => go("/")} />;
    return (
      <ReaderPage
        book={book}
        settings={settings}
        onSettings={updateSettings}
        onBack={() => go("/")}
        onBook={(next) => setBooks((rows) => rows?.map((item) => (item.id === next.id ? next : item)) || rows)}
      />
    );
  }

  return <LibraryPage books={books} setBooks={setBooks} settings={settings} onSettings={updateSettings} onOpen={(id) => go(`/read/${id}`)} error={error} setError={setError} />;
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
    __vellumPerf?: { shellMs?: number; openMs?: number; turnMs?: number; inpMs?: number; spriteMs?: number };
  }
}
