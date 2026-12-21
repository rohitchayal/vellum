import { DEMO, demoRoute } from "./demo/demo";
import { DemoBar } from "./demo/DemoBar";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { applyChromeTheme, useSystemDark } from "./display";
import { readingPrefs } from "./reader/prefs";
import { LibraryPage } from "./library/LibraryPage";
import { ReaderPage } from "./reader/ReaderPage";
import { VaultPage } from "./vault/VaultPage";
import { WatchPage } from "./vault/WatchPage";
import { AppFallback, Boundary } from "./Boundary";
import { startSync } from "./sync/engine";
import { startPersistence } from "./sync/persist";
import { useSyncInfo } from "./sync/SyncStatus";
import { migrateQuestionHighlights } from "./storage/db";
import { processQueue, startQuestionQueue } from "./questions/queue";
import { startMarginOcrQueue } from "./margins/convert";
import { getBook, getSettings, listBooks, migrateOneField, migrateTagsField, putSettings, type BookRecord, type Settings } from "./storage/db";
import { importArticle } from "./library/importArticle";
import { WaitingBook } from "./library/WaitingBook";
const AddPage = lazy(() => import("./library/AddPage").then((mod) => ({ default: mod.AddPage })));
import { InboxComposer } from "./vault/Inbox";
import { PageJobsNotice } from "./vault/PageJobsNotice";
import { uploadPagePhotos } from "./vault/pageJobs";
import { ShortcutPage } from "./vault/ShortcutPage";
import { PagesList, TagPage } from "./vault/TagPage";
import { CaptureSheet, CommandPalette, LAPTOP_ITEMS, SideNav, TabBar, useHideFab, useLaptopShortcuts, usePadNav, usePhoneLayout, type NavPlace } from "./shell/Nav";
import { SettingsPage } from "./settings/SettingsPage";
import type { Highlight } from "./storage/db";
import { UndoHost } from "./shell/UndoToast";

// PDFs open in their own reader, loaded (with pdf.js) only when a PDF is opened: no cost to the Library's first paint.
const PdfReaderPage = lazy(() => import("./pdf/PdfReaderPage").then((mod) => ({ default: mod.PdfReaderPage })));

function pathOf() {
  if (DEMO) { const route = demoRoute(); return route.pathname + route.search; }
  return window.location.pathname + window.location.search;
}

export function App() {
  return (
    <Boundary name="app" fallback={<AppFallback />}>
      <Screens />
      <UndoHost />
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
    startQuestionQueue();
    startMarginOcrQueue();
    startPersistence();
    // One-field notes: merge old separate comments into the body, now and whenever sync brings cards in.
    let migrating = false;
    const migrate = () => {
      if (migrating) return;
      migrating = true;
      const run = () => migrateOneField().then((n) => migrateTagsField().then((m) => n + m)).then((n) => migrateQuestionHighlights().then((q) => { if (q) void processQueue().catch(() => undefined); return n + q; }))
        .then((n) => { if (n) window.dispatchEvent(new CustomEvent("vellum:synced", { detail: { highlights: true } })); })
        .catch(() => undefined)
        .finally(() => { migrating = false; });
      ("requestIdleCallback" in window ? window.requestIdleCallback : (fn: () => void) => window.setTimeout(fn, 400))(() => void run());
    };
    const onCards = (event: Event) => { if ((event as CustomEvent).detail?.highlights) migrate(); };
    migrate();
    window.addEventListener("vellum:synced", onCards);
    return () => { window.removeEventListener("popstate", onPop); window.removeEventListener("vellum:synced", onCards); };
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
  const openWatch = (id: string) => {
    const next = `/watch/${encodeURIComponent(id)}`;
    window.history.pushState({ watch: true }, "", next);
    setPath(next);
  };
  const replace = (next: string) => {
    window.history.replaceState({}, "", next);
    setPath(next);
  };

  // One capture sheet for every screen (the + button, or + Capture in the iPad sidebar).
  const pad = usePadNav();
  const phone = usePhoneLayout() && !pad;
  const laptop = !pad && !phone;
  const [capturing, setCapturing] = useState(false);
  const [palette, setPalette] = useState(false);
  const hideFab = useHideFab();
  useLaptopShortcuts({ enabled: laptop && !capturing && !palette, go, onCapture: () => setCapturing(true), onPalette: () => setPalette(true) });
  const [toast, setToast] = useState("");
  const toastTimer = useRef(0);
  const saveArticle = async (url: string) => {
    const article = await importArticle(url);
    setBooks((rows) => (rows?.some((row) => row.id === article.id) ? rows : [article, ...(rows || [])]));
    return article.id;
  };
  const captured = (card: Highlight) => window.dispatchEvent(new CustomEvent("vellum:captured", { detail: card }));
  const say = (message: string, ms = 2600) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), ms);
  };
  const kept = (_card: Highlight, message: string) => say(message);
  // "Read text" on a new photo: the Vault opens with the passage picker for it.
  // Photos of paper pages: upload them, and the server reads them in the background (Rohit, 14 Dec).
  const sendPages = async (files: File[]) => {
    const n = files.length;
    const pages = (k: number) => k + (k === 1 ? " page" : " pages");
    say("Uploading " + pages(n) + "\u2026", 60000);
    const sent = await uploadPagePhotos(files);
    say(sent ? (sent === n ? "Uploading " + pages(n) + "\u2026 done, reading in the background" : "Uploaded " + sent + " of " + pages(n) + ", reading in the background") : "The pages could not be uploaded. Try again when you are online.", sent ? 4000 : 5000);
    window.dispatchEvent(new CustomEvent("vellum:pages-sent"));
  };
  const readPhoto = (card: Highlight) => go(`/vault?scan=${encodeURIComponent(card.id)}`);

  // Settings apply at once; the write to IndexedDB is coalesced (a slider sends many changes).
  const saveTimer = useRef(0);
  const updateSettings = (next: Settings) => {
    setSettings(next);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { saveTimer.current = 0; void putSettings(next); }, 250);
  };
  const systemDark = useSystemDark();
  const prefs = useMemo(() => readingPrefs(settings, systemDark), [settings, systemDark]);
  useEffect(() => applyChromeTheme(prefs.theme, Boolean(prefs.grain)), [prefs.theme, prefs.grain]);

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
  const searchParams = new URLSearchParams(search);
  const jump = searchParams.get("hl") || undefined;
  const demoAction = DEMO ? (searchParams.get("demo") as "margin" | "ask" | null) || undefined : undefined;
  const demoToken = DEMO ? searchParams.get("t") || undefined : undefined;

  if (pathname === "/add") {
    if (books === null) return <div className="app"><p className="add-status" role="status" data-testid="add-status">Adding to your Library…</p></div>;
    return (
      <Suspense fallback={<div className="app"><p className="add-status" role="status" data-testid="add-status">Adding to your Library…</p></div>}>
        <AddPage onDone={replace} onReady={setBooks} />
      </Suspense>
    );
  }

  if (books === null) return <div className="app"><p className="note" style={{ padding: 28 }}>Opening your library…</p></div>;

  if (bookId) {
    const book = books.find((item) => item.id === bookId);
    // Opened from a link before this device has pulled the library: wait for the first sync instead of saying it is missing.
    if (!book && sync.state !== "off" && sync.state !== "signin" && sync.lastSync === null) return <div className="app"><p className="note" style={{ padding: 28 }}>Opening your library…</p></div>;
    if (!book) return <Missing onBack={() => go("/")} />;
    // A book that is only a title, author and cover so far: say so, and offer to add the EPUB (no reader to open).
    if (book.noFile) return <WaitingBook book={book} onBack={() => go("/")} onAttached={(next) => setBooks((rows) => rows?.map((item) => (item.id === next.id ? next : item)) || rows)} />;
    if (book.kind === "pdf") {
      return (
        <Suspense fallback={<div className="reader" data-theme={prefs.theme} data-testid="reader" data-kind="pdf"><div className="opening-status" data-testid="content-loading" role="status">Opening</div></div>}>
          <Boundary name="pdf" fallback={<div className="app"><p className="note" style={{ padding: 28 }}>This PDF could not be shown. <button className="btn" onClick={() => go("/")}>Back</button></p></div>}>
            <PdfReaderPage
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
          </Boundary>
        </Suspense>
      );
    }
    return (
      <>
        <ReaderPage
          key={`${book.id}:${jump || ""}`}
          book={book}
          jump={jump}
          demoAction={demoAction}
          demoToken={demoToken}
          onVault={() => go("/vault")}
          settings={settings}
          prefs={prefs}
          onSettings={updateSettings}
          onBack={() => go("/")}
          onBook={(next) => setBooks((rows) => rows?.map((item) => (item.id === next.id ? next : item)) || rows)}
        />
        {DEMO ? <DemoBar pathname={pathname} hasTabs={false} go={go} /> : null}
      </>
    );
  }

  const params = new URLSearchParams(search);
  const frame = (place: NavPlace, screen: React.ReactNode) => (
    <div className={pad ? `app-shell nav-${pad}` : laptop ? "app-shell nav-sidebar nav-laptop" : phone ? "app-shell has-tabs" : "app-shell"}>
      {DEMO ? <DemoBar pathname={pathname} hasTabs={Boolean(phone && !capturing && !hideFab)} go={go} /> : null}
      {pad ? <SideNav mode={pad} active={place} go={go} onCapture={() => setCapturing(true)} /> : null}
      {laptop ? <SideNav mode="sidebar" items={LAPTOP_ITEMS} active={place} go={go} onCapture={() => setCapturing(true)} /> : null}
      <div className="shell-main">{screen}</div>
      {phone && !capturing && !hideFab ? <TabBar active={place} go={go} onCapture={() => setCapturing(true)} /> : null}
      {capturing ? <CaptureSheet onClose={() => setCapturing(false)} onAdded={captured} onKept={kept} onRead={readPhoto} onPages={sendPages} onSaveArticle={saveArticle} /> : null}
      <PageJobsNotice onSaved={(message) => say(message)} />
      {palette ? <CommandPalette open onClose={() => setPalette(false)} go={(path) => { setPalette(false); go(path); }} onCapture={() => { setPalette(false); setCapturing(true); }} /> : null}
      {toast ? <p className="capture-toast" role="status" data-testid="capture-toast">{toast}</p> : null}
    </div>
  );

  const watchMatch = pathname.match(/^\/watch\/([^/]+)/);
  if (watchMatch) {
    // A shared video's watch page: its own screen on iPhone/iPad (slide in, back arrow); on laptop it replaces the content in the same tab.
    let videoId = watchMatch[1];
    try { videoId = decodeURIComponent(videoId); } catch { /* keep as typed */ }
    const back = () => (window.history.state?.watch ? window.history.back() : go("/inbox"));
    const page = <WatchPage key={videoId} id={videoId} slide={Boolean(phone || pad)} onBack={back} />;
    if (phone) return <div className="app-shell"><div className="shell-main">{page}</div></div>;
    return frame("library", page);
  }

  if (pathname === "/vault" || pathname === "/inbox") {
    // The Inbox is its own page now (Library · Inbox · Vault): the to-do pile of shared links. Old /vault?kind=inbox links land there.
    const todo = pathname === "/inbox" || params.get("kind") === "inbox";
    const kind = undefined;
    // ?search=1 is an old Search-tab link: open the Vault and focus the box.
    const searching = Boolean(params.get("search"));
    return frame(todo ? "inbox" : "vault",
      <VaultPage
        key={todo ? "inbox" : "vault"}
        todo={todo}
        books={books}
        split={Boolean(pad || laptop)}
        initialKind={kind}
        focusSearch={searching}
        skipMetaK={laptop}
        triple={laptop}
        scanId={params.get("scan") || undefined}
        onScanDone={() => replace(todo ? "/inbox" : "/vault")}
        onBack={pad || phone || laptop ? undefined : () => go("/")}
        onSettings={pad || phone || laptop ? () => go("/settings") : undefined}
        onJump={(item) => go(`/read/${encodeURIComponent(item.bookId)}?hl=${encodeURIComponent(item.id)}`)}
        onSaveArticle={saveArticle}
        onOpenBook={(id) => go(`/read/${encodeURIComponent(id)}`)}
        onOpenVideo={(id) => openWatch(id)}
        onShortcut={() => go("/shortcut")}
      />,
    );
  }

  const pageMatch = pathname.match(/^\/page\/([^/]+)/);
  if (pageMatch) {
    let name = pageMatch[1];
    try { name = decodeURIComponent(name); } catch { /* keep as typed */ }
    return frame("vault", <TagPage key={name.toLowerCase()} name={name} books={books} onOpenVideo={(id) => openWatch(id)} onBack={() => (window.history.length > 1 ? window.history.back() : go("/pages"))} />);
  }
  if (pathname === "/pages") return frame("vault", <PagesList onBack={() => go("/vault")} onOpen={(name) => go("/page/" + encodeURIComponent(name))} />);

  if (pathname === "/shortcut") {
    const fromSettings = params.get("from") === "settings";
    return frame("other", <ShortcutPage backLabel={fromSettings ? "Settings" : "Vault"} onBack={() => go(fromSettings ? "/settings" : "/vault")} />);
  }

  if (pathname === "/settings") return frame("settings", <SettingsPage books={books} onShortcut={() => go("/shortcut?from=settings")} />);

  return frame("library",
    <LibraryPage
      onVault={pad || phone || laptop ? undefined : () => go("/vault")}
      onOpenSettings={phone ? () => go("/settings") : undefined}
      // On a phone the floating + is enough (Rohit, 4 Dec); iPad and laptop keep the capture card on Home.
      capture={phone ? undefined : capturing ? null : <InboxComposer variant="big" onAdded={captured} onRead={readPhoto} onPages={sendPages} onSaveArticle={saveArticle} />}
      onOpenVideo={(id) => openWatch(id)} books={books} setBooks={setBooks} settings={settings} onSettings={updateSettings} onOpen={(id) => go(`/read/${id}`)} error={error} setError={setError}
    />,
  );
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
