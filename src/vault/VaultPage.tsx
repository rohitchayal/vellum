import { canIntegrateComment, inkInComment, voiceInComment } from "../../shared/commentIntegration";
import { DataSection } from "../sync/DataSection";
import { QuestionsBanner } from "../questions/QuestionsBanner";
import { PassageText } from "./PassageText";
import { SyncStatus } from "../sync/SyncStatus";
import { strToU8, zipSync } from "fflate";
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatClipTime, groupBySource, sourceMarkdown, updateAiClip, vaultMarkdownFiles, fileName, tagsOf, writing, isOneField, INBOX_ID, type Source } from "../../shared/vault";
import { ScanSheet } from "./ScanSheet";
import { fileUrl } from "./images";
import { useScrollLock } from "../shell/sheet";
import { NoteSheet } from "../shell/NoteSheet";
import { SavedNoteInk } from "../notes/NoteComposer";
import { DeleteHandwriting } from "./DeleteHandwriting";
import type { UndoableInk } from "../../shared/inkDeletion";
import { useCommentEditor } from "../notes/useCommentEditor";
import { COMMENT_CHANGED, combineVaultTranscripts, deleteVaultHandwriting, undoVaultHandwriting, saveComment, type CommentChange } from "../notes/comments";
import { appendNoteText } from "../../shared/noteInk";
import { VoicePlayer as NoteVoicePlayer } from "../voice/Voice";
import { isIPad } from "../device";
import { usePhoneLayout } from "../shell/Nav";
import { VoiceBlock } from "../voice/Voice";
import { transcribe } from "../voice/notes";
import { isHeic, shownImage, uploadPreview } from "./images";
import { inkBounds } from "../../shared/ink";
import { linkLabel } from "../../shared/inbox";
import { youtubeId } from "../../shared/video";
import { YouTubeIcon, VideoThumb } from "./VideoBlock";
import { InkSvg } from "../ink/Ink";
import { listPendingOcrHighlightIds } from "../margins/convert";
import { deleteHighlight, listAllBooks, listAllHighlights, mutateHighlight, patchBook, putHighlight, type BookRecord, type Highlight } from "../storage/db";
import { InboxComposer } from "./Inbox";
import { ArchiveBoxIcon, EllipsisCircleIcon, OpenBookIcon, PlayCircleIcon } from "../shell/icons";
import { createIndex, docOf, markParts, parseQuery, search, snippet, type Hit } from "./search";
import { useMeaning } from "./meaning";
import { cardTitle, commentParts, connections } from "../../shared/links";
import { linkWorldChanged, useLinkSuggest } from "./LinkSuggest";
import { Bin } from "./Bin";
import { openTagPage } from "./TagPage";
import { SuggestedTags } from "./SuggestedTags";
import { inboxOrder, inVault, isTodo, nextProgress, progressOf, STARTED } from "../../shared/todo";

type Kind = "comment" | "answer" | "ink" | "article" | "book" | "inbox";
const KINDS: { id: Kind; label: string }[] = [
  { id: "comment", label: "Comments" },
  { id: "answer", label: "AI answers" },
  { id: "ink", label: "Handwriting" },
  { id: "book", label: "Books" },
  { id: "article", label: "Articles" },
  { id: "inbox", label: "Notes" },
];
const PAGE = 80;
/** Fewer rows on the first paint of search results keeps typing smooth on slower iPads; more load on scroll. */
const FIRST_HITS = 30;

function youtubeBoilerplate(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  return t.startsWith("Auf YouTube findest du die angesagtesten Videos") || t.startsWith("Enjoy the videos and music you love, upload original content");
}

export function VaultPage({ books, onBack, onJump: openPassage, onSaveArticle, onOpenBook, onShortcut, onSettings, onOpenVideo, split = false, initialKind, focusSearch = false, scanId, onScanDone, skipMetaK = false, triple = false, todo = false }: {
  /** The Inbox: the to-do pile of shared links (pinned first, then newest), each with its progress. */
  todo?: boolean;
  /** Opens a shared video's watch page. */
  onOpenVideo?: (id: string) => void;
  onShortcut?: () => void;
  books: BookRecord[];
  /** Back to the Library (absent on iPad, where the sidebar does it). */
  onBack?: () => void;
  onJump: (item: Highlight) => void;
  onSaveArticle?: (url: string) => Promise<string>;
  onOpenBook?: (id: string) => void;
  /** iPad: Backup and the Shortcut also live on the Settings screen. */
  onSettings?: () => void;
  /** iPad: a list of passages beside a detail pane. */
  split?: boolean;
  /** Laptop ⌘K opens the command palette instead of focusing search. */
  skipMetaK?: boolean;
  /** Laptop: sources · list · detail. iPad stays a two-pane split. */
  triple?: boolean;
  initialKind?: Kind;
  focusSearch?: boolean;
  /** A photo just captured with "Read text": open the passage picker for it. */
  scanId?: string;
  onScanDone?: () => void;
}) {
  // Inbox cards have no book: a link opens its page (or its saved article), a quote or idea stays here.
  const onJump = (item: Highlight) => {
    if (item.bookId !== INBOX_ID) return openPassage(item);
    if (item.articleId && onOpenBook) return onOpenBook(item.articleId);
    if (item.url) window.open(item.url, "_blank", "noopener");
  };
  const [items, setItems] = useState<Highlight[] | null>(null);
  const [query, setQuery] = useState("");
  const [allBooks, setAllBooks] = useState(false);
  const [sourceFilter, setSourceFilter] = useState("");
  const [kinds, setKinds] = useState<Kind[]>(initialKind ? [initialKind] : []);
  // One feed, newest first (the per-book headings are gone).
  const [order] = useState<"source" | "recent">("recent");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [inboxSearchOpen, setInboxSearchOpen] = useState(focusSearch);
  const [dataOpen, setDataOpen] = useState(false);
  const [binOpen, setBinOpen] = useState(false);
  // The ⋯ menus: "vault" for the page menu, or a card id.
  const [menu, setMenu] = useState("");
  // A ⋯ menu open on a touch screen: the list behind stays put until it closes.
  useScrollLock(Boolean(menu) && window.matchMedia("(pointer: coarse)").matches);
  // iPad: the passage shown in the detail pane.
  const [selected, setSelected] = useState("");
  useEffect(() => {
    if (!menu) return;
    const away = (event: PointerEvent) => { if (!(event.target as HTMLElement).closest?.(".more-menu, .more-btn")) setMenu(""); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setMenu(""); };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", away, true); document.removeEventListener("keydown", key); };
  }, [menu]);
  const [editing, setEditing] = useState("");
  const [inlineEdit, setInlineEdit] = useState("");
  const [inlineDraft, setInlineDraft] = useState("");
  const inlineCancel = useRef(false);
  const [clipEdit, setClipEdit] = useState<{ itemId: string; clipId: string; field: "text" | "note" } | null>(null);
  const [clipDraft, setClipDraft] = useState("");
  const clipCancel = useRef(false);
  const [draft, setDraft] = useState("");
  const vaultDraft = useRef("");
  const inlineVaultDraft = useRef("");
  useLayoutEffect(() => { vaultDraft.current = draft; }, [draft]);
  useLayoutEffect(() => { inlineVaultDraft.current = inlineDraft; }, [inlineDraft]);
  const vaultEditor = useCommentEditor(editing || undefined, (_change, added) => {
    if (!added.length) return;
    vaultDraft.current = added.reduce((text, words) => appendNoteText(text, words), vaultDraft.current);
    setDraft(vaultDraft.current);
  }, (transform) => {
    vaultDraft.current = transform(vaultDraft.current);
    setDraft(vaultDraft.current);
  });
  const inlineEditor = useCommentEditor(inlineEdit || undefined, (_change, added) => {
    if (!added.length) return;
    inlineVaultDraft.current = added.reduce((text, words) => appendNoteText(text, words), inlineVaultDraft.current);
    setInlineDraft(inlineVaultDraft.current);
  }, (transform) => {
    inlineVaultDraft.current = transform(inlineVaultDraft.current);
    setInlineDraft(inlineVaultDraft.current);
  });
  useEffect(() => {
    const changed = (event: Event) => {
      const item = (event as CustomEvent<CommentChange>).detail.item;
      setItems((rows) => rows?.map((row) => (row.id === item.id ? item : row)) || rows);
    };
    window.addEventListener(COMMENT_CHANGED, changed);
    return () => window.removeEventListener(COMMENT_CHANGED, changed);
  }, []);
  const [pendingOcr, setPendingOcr] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    let alive = true;
    const load = () => void listPendingOcrHighlightIds().then((ids) => { if (alive) setPendingOcr(ids); }).catch(() => undefined);
    load();
    window.addEventListener("vellum:ocr-queue", load);
    window.addEventListener("vellum:synced", load);
    return () => { alive = false; window.removeEventListener("vellum:ocr-queue", load); window.removeEventListener("vellum:synced", load); };
  }, []);
  const [active, setActive] = useState(0);
  // The highlighted row only follows the arrow keys; a plain filter or search never leaves a row tinted.
  const [keyboard, setKeyboard] = useState(false);
  // How many rows are rendered, per view (query + filters); a new view starts small.
  const [paging, setPaging] = useState({ view: "", count: PAGE });
  const searchRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const suggestNote = useLinkSuggest({ value: draft, setValue: setDraft, field: noteRef, excludeId: editing });
  // iPhone (a narrow window that is not an iPad): edit or add a note on the Apple Books sheet.
  const phoneSheet = usePhoneLayout() || isIPad();
  // Which card's "Connected to" list is opened in full, and which card was just jumped to.
  const [moreLinks, setMoreLinks] = useState("");
  const [focused, setFocused] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const started = performance.now();
    listAllHighlights().then((rows) => {
      setItems(rows);
      requestAnimationFrame(() => {
        window.__vellumPerf = { ...(window.__vellumPerf || {}), vaultMs: Math.round(performance.now() - started) };
      });
    }).catch(() => setItems([]));
  }, []);

  // Older handwriting and recordings kept their transcriptions separately. Move them into the comment once.
  useEffect(() => {
    if (!items) return;
    for (const item of items) {
      if (item.deleted || item.purged) continue;
      const ink = Boolean(item.ink?.text?.trim() && !inkInComment(item));
      const voice = Boolean(canIntegrateComment(item) && item.voice?.transcript?.trim() && !voiceInComment(item));
      if (ink || voice) void combineVaultTranscripts(item.id).catch(() => undefined);
    }
  }, [items]);

  // Voice notes: a transcript arriving (or failing) re-reads the list. Notes left mid-transcription (the app was
  // closed) are picked up again, once, when the Vault opens.
  useEffect(() => {
    const reload = () => void listAllHighlights().then(setItems);
    window.addEventListener("vellum:voice", reload);
    void listAllHighlights().then((rows) => {
      for (const row of rows) if (row.voice?.state === "transcribing" && Date.now() - row.voice.at > 20_000 && navigator.onLine) void transcribe(row.id);
    });
    return () => window.removeEventListener("vellum:voice", reload);
  }, []);

  // A capture kept from the + sheet while the Vault is open.
  useEffect(() => {
    const onCaptured = (event: Event) => {
      const card = (event as CustomEvent<Highlight>).detail;
      if (card) setItems((rows) => [card, ...(rows || []).filter((row) => row.id !== card.id)]);
    };
    window.addEventListener("vellum:captured", onCaptured);
    return () => window.removeEventListener("vellum:captured", onCaptured);
  }, []);

  // / or an old /vault?search=1 link: focus the box, and drop the query so the URL is just the Vault.
  useEffect(() => {
    if (!focusSearch) return;
    searchRef.current?.focus({ preventScroll: true });
    const url = new URL(window.location.href);
    if (url.searchParams.has("search")) {
      url.searchParams.delete("search");
      const next = url.pathname + (url.searchParams.toString() ? `?${url.searchParams}` : "") + url.hash;
      window.history.replaceState(window.history.state, "", next);
    }
  }, [focusSearch]);

  // Entries from other devices arrive while the Vault is open.
  useEffect(() => {
    const onSynced = (event: Event) => {
      if ((event as CustomEvent).detail?.highlights) void listAllHighlights().then(setItems);
    };
    window.addEventListener("vellum:synced", onSynced);
    return () => window.removeEventListener("vellum:synced", onSynced);
  }, []);

  // Books taken out of the library: their passages stay here, marked as removed.
  const [removedIds, setRemovedIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    const load = () => void listAllBooks().then((rows) => setRemovedIds(new Set(rows.filter((row) => row.deleted).map((row) => row.id))));
    load();
    const onSynced = (event: Event) => { if ((event as CustomEvent).detail?.books) load(); };
    window.addEventListener("vellum:synced", onSynced);
    return () => window.removeEventListener("vellum:synced", onSynced);
  }, [books]);
  const wide = useWide();
  const three = triple && wide;
  // Sources and tags sit beside the list (laptop) or in the iPad detail pane, not in the Filter panel.
  const sideShown = wide || split;

  const titles = useMemo(() => new Map(books.map((book) => [book.id, { title: book.title, author: book.author, kind: book.kind || "book", url: book.url }] as const)), [books]);
  const byId = useMemo(() => new Map((items || []).map((item) => [item.id, item])), [items]);

  // The index is built once and patched per edit, so a comment change does not re-index 2,000 entries.
  const index = useRef(createIndex());
  const indexed = useRef<Map<string, Highlight>>(new Map());
  const [indexVersion, setIndexVersion] = useState(0);
  useEffect(() => {
    if (!items) return;
    const started = performance.now();
    const search = index.current;
    const seen = new Set<string>();
    for (const item of items) {
      seen.add(item.id);
      const before = indexed.current.get(item.id);
      if (before === item) continue;
      const known = titles.get(item.bookId);
      const doc = docOf(item, known?.title, known?.author);
      if (before) search.replace(doc);
      else search.add(doc);
      indexed.current.set(item.id, item);
    }
    for (const id of [...indexed.current.keys()]) {
      if (!seen.has(id)) {
        search.discard(id);
        indexed.current.delete(id);
      }
    }
    window.__vellumPerf = { ...(window.__vellumPerf || {}), indexMs: Math.round(performance.now() - started) };
    setIndexVersion((value) => value + 1);
  }, [items, titles]);

  // Typing stays immediate; results follow a beat later if the device is busy (React yields to the next keystroke).
  const deferredQuery = useDeferredValue(query);
  const parsed = useMemo(() => parseQuery(deferredQuery), [deferredQuery]);
  // Notes that say it in other words: fetched a beat after typing stops, ranked on this device, shown after the keyword hits.
  const meaning = useMeaning(parsed.text, byId);

  /** Videos started from this Inbox visit: kept on screen so the player is not pulled away at 5%. */
  const playing = useRef(new Set<string>());
  const results = useMemo(() => {
    if (!items) return { list: [] as Highlight[], hits: new Map<string, Hit>() };
    const started = performance.now();
    let list = items;
    const hits = new Map<string, Hit>();
    if (parsed.text) {
      const found = search(index.current, parsed.text);
      for (const hit of found) hits.set(hit.id, hit);
      list = found.map((hit) => byId.get(hit.id)).filter((item): item is Highlight => Boolean(item));
      // Keyword hits keep their order and come first; matches by meaning alone follow, marked.
      for (const match of meaning.matches) {
        const item = byId.get(match.id);
        if (!item || hits.has(match.id)) continue;
        hits.set(match.id, { id: match.id, score: match.score, terms: [], meaning: match.score });
        list.push(item);
      }
    } else if (order === "recent") {
      list = [...items].sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
    }
    if (parsed.tags.length) list = list.filter((item) => { const tags = tagsOf(...writing(item)); return parsed.tags.every((tag) => tags.some((have) => have.startsWith(tag))); });
    if (sourceFilter) list = list.filter((item) => item.bookId === sourceFilter);
    if (kinds.length) list = list.filter((item) => kinds.every((kind) => matchesKind(item, kind, titles.get(item.bookId)?.kind)));
    // The Inbox holds shared links until they are 95% read or watched; the Vault holds what was captured.
    if (todo) {
      list = list.filter((item) => isTodo(item, articleProgress(item), articleOpened(item), articleReturned(item)) || (playing.current.has(item.id) && !item.deleted));
      if (!parsed.text) list = inboxOrder(list);
    } else list = list.filter(inVault);
    window.__vellumPerf = { ...(window.__vellumPerf || {}), searchMs: Math.round((performance.now() - started) * 10) / 10, results: list.length };
    return { list, hits };
    // indexVersion: results follow index updates.
  }, [items, byId, parsed, sourceFilter, kinds, order, titles, indexVersion, meaning.matches, todo, books]);

  const flat = true;
  const view = `${deferredQuery}\u0000${sourceFilter}\u0000${kinds.join(",")}\u0000${order}`;
  const limit = paging.view === view ? paging.count : parsed.text ? FIRST_HITS : PAGE;
  const setLimit = (grow: (value: number) => number) => setPaging({ view, count: grow(limit) });
  const shown = results.list.slice(0, limit);
  const sources = useMemo(() => (flat ? [] : groupBySource(shown, titles)), [flat, shown, titles]);
  // Sources of what is captured; the Inbox (one pile of links) has no sources panel.
  const allSources = useMemo(() => (todo ? [] : groupBySource((items || []).filter(inVault), titles)), [items, titles, todo]);
  // Visual order of the items on screen, for arrow-key navigation.
  const ordered = flat ? shown : sources.flatMap((source) => source.items);
  // Cards connected by a [[link]] (either way), the same [[concept]], or a shared #tag.
  const linked = useMemo(() => connections(items || []), [items]);

  /** Show one card: clear the search and filters, render enough rows, scroll to it and flash it. */
  function focusCard(id: string) {
    setQuery("");
    setSourceFilter("");
    setKinds([]);
    setPaging({ view: `\u0000\u0000\u0000${order}`, count: Math.max(PAGE, (items || []).length) });
    setFocused(id);
    let tries = 0;
    const find = () => {
      const node = listRef.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`);
      if (node) { node.scrollIntoView({ block: "center", behavior: "smooth" }); return; }
      if (tries++ < 20) requestAnimationFrame(find);
    };
    requestAnimationFrame(find);
    window.setTimeout(() => setFocused((value) => (value === id ? "" : value)), 1800);
  }

  /** A [[link]] in a comment: its card if it names one, else search for the concept. */
  function followLink(name: string) {
    const lower = name.toLowerCase();
    const card = (items || []).find((item) => cardTitle(item.text).toLowerCase() === lower)
      || (lower.length >= 8 ? (items || []).find((item) => cardTitle(item.text).toLowerCase().startsWith(lower)) : undefined);
    if (card) focusCard(card.id);
    else openTagPage(name);
  }

  useEffect(() => { setActive(0); setKeyboard(false); }, [query, sourceFilter, kinds, order]);

  // Render more as the reader scrolls (2,000 entries stay smooth).
  useEffect(() => {
    const node = sentinel.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setLimit((value) => value + PAGE * 2);
    }, { root: listRef.current, rootMargin: "800px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [results.list.length, limit]);

  // Keyboard: / or ⌘K to search, ↑↓ to move, Enter to open, Esc to clear.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName);
      if ((event.key === "/" && !typing) || (!skipMetaK && event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey))) {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (typing && event.target !== searchRef.current) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (!ordered.length) return;
        event.preventDefault();
        setKeyboard(true);
        setActive((value) => {
          const next = Math.min(ordered.length - 1, Math.max(0, value + (event.key === "ArrowDown" ? 1 : -1)));
          listRef.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
          return next;
        });
      } else if (event.key === "Enter" && event.target === searchRef.current && ordered[active]) {
        event.preventDefault();
        onJump(ordered[active]);
      } else if (event.key === "Escape" && event.target === searchRef.current) {
        if (query) setQuery("");
        else searchRef.current?.blur();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** An article saved from a link reads on with its own progress (the reader keeps it on the book record). */
  function articleProgress(item: Highlight): number | undefined {
    if (!item.articleId) return undefined;
    return books.find((book) => book.id === item.articleId)?.progress;
  }
  /** The saved article was opened and loaded with readable text in Vellum: it lives in the Library now. */
  function articleReturned(item: Highlight): boolean {
    const book = item.articleId ? books.find((b) => b.id === item.articleId) : undefined;
    return Boolean(book?.returnedAt) && (book?.openedAt || 0) < (book?.returnedAt || 0);
  }
  function articleOpened(item: Highlight): boolean {
    return Boolean(item.articleId && books.find((book) => book.id === item.articleId)?.openedAt);
  }
  const itemsRef = useRef<Highlight[] | null>(null);
  itemsRef.current = items;
  /** The in-app player reports how far a video is; saved forward only, in small steps. At 95% it leaves the Inbox. */
  function saveProgress(id: string, seen: number) {
    const row = itemsRef.current?.find((value) => value.id === id);
    if (!row) return;
    const next = nextProgress(row.progress, seen);
    if (next === null) return;
    void patch(row, { progress: next });
    if (todo && next >= STARTED && (row.progress || 0) < STARTED) {
      // Started: it now belongs to Library > Watching. The card stays on screen while it plays (the next visit to the Inbox drops it).
      playing.current.add(id);
      setNotice("Started · now in Library > Watching");
      window.setTimeout(() => setNotice(""), 2600);
    }
  }
  async function patch(item: Highlight, change: Partial<Highlight>) {
    const next = await mutateHighlight(item.id, (current) => ({ ...current, ...change, updatedAt: Date.now() }));
    if (!next) return;
    linkWorldChanged();
    setItems((rows) => rows?.map((row) => (row.id === item.id ? next : row)) || rows);
  }

  /** Save what is being edited: the body of a one-field note, else the comment. An empty body keeps the old one. */
  async function saveDraft(item: Highlight, value = draft) {
    const editor = vaultEditor.current?.id === item.id ? vaultEditor.current : null;
    const next = await saveComment(editor, item.id, value, isOneField(item));
    if (!next) return;
    linkWorldChanged();
    setItems((rows) => rows?.map((row) => (row.id === item.id ? next : row)) || rows);
  }

  async function removeHandwriting(id: string, target: UndoableInk) {
    const { row: next, undo } = await deleteVaultHandwriting(id, target);
    linkWorldChanged();
    setItems((rows) => rows?.map((row) => (row.id === id ? next : row)) || rows);
    if (undo) {
      const detail = { voice: target.kind === "voice", undo: async () => {
        try {
          const restored = await undoVaultHandwriting(id, undo);
          linkWorldChanged();
          setItems((rows) => rows?.map((row) => (row.id === id ? restored : row)) || rows);
          window.dispatchEvent(new CustomEvent("vellum:synced", { detail: { highlights: true } }));
          if (undo.restore.voice && restored.voice?.audio === undo.restore.voice.audio && restored.voice.state === "transcribing") {
            void transcribe(id);
          }
        } catch {
          // Keep the snapshot available for another attempt.
          window.dispatchEvent(new CustomEvent("vellum:ink-deleted", { detail }));
        }
      } };
      window.dispatchEvent(new CustomEvent("vellum:ink-deleted", { detail }));
    }
  }
  function noteInkDelete(item: Highlight) {
    const count = item.noteInk?.length || 0;
    return (blockId: string, index: number) => (
      <DeleteHandwriting
        key={blockId}
        label={count > 1 ? "Delete handwriting " + (index + 1) : "Delete handwriting"}
        onDelete={() => removeHandwriting(item.id, { kind: "note", blockId })} />
    );
  }
  function legacyInkDelete(item: Highlight) {
    return <DeleteHandwriting label="Delete page handwriting" testId="delete-legacy-ink" onDelete={() => removeHandwriting(item.id, { kind: "legacy" })} />;
  }

  async function remove(item: Highlight) {
    await deleteHighlight(item.id);
    setItems((rows) => rows?.filter((row) => row.id !== item.id) || rows);
  }

  async function archiveTodo(item: Highlight) {
    await patch(item, { read: true });
    if (item.articleId) await patchBook(item.articleId, { read: true, returnedAt: 0 }).catch(() => undefined);
    setNotice("Marked as finished");
    window.setTimeout(() => setNotice(""), 2600);
  }

  function todoMeta(item: Highlight): { host: string; letter: string; isYt: boolean; date: string } {
    const isYt = Boolean(item.url && youtubeId(item.url));
    let host = item.siteName || "";
    if (!host && item.url) {
      try { host = new URL(item.url).hostname.replace(/^www\./, ""); } catch { /* ignore */ }
    }
    if (isYt && !host) host = "YouTube";
    if (!host) host = item.capturedFrom || "Saved";
    const letter = host.replace(/[^A-Za-z0-9]/g, "").slice(0, 1).toUpperCase() || "•";
    const d = new Date(item.createdAt);
    const today = new Date();
    const diffDays = Math.floor((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000);
    const date = diffDays === 0 ? "Today" : diffDays === 1 ? "Yesterday" : d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
    return { host, letter, isYt, date };
  }

  function exportAll() {
    const origin = window.location.origin;
    if (allSources.length === 1) {
      download(fileName(allSources[0].title), new Blob([sourceMarkdown(allSources[0], origin)], { type: "text/markdown" }));
      return;
    }
    const files = vaultMarkdownFiles(allSources, origin);
    const zip = zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [`pages/${name}`, strToU8(text)])));
    download("vellum-vault.zip", new Blob([zip.slice().buffer], { type: "application/zip" }));
  }

  function exportOne(source: Source) {
    download(fileName(source.title), new Blob([sourceMarkdown(source, window.location.origin)], { type: "text/markdown" }));
  }

  // The Vault counts what was captured (a shared link counts only once it has a note); the Inbox counts its to-dos.
  const total = useMemo(() => (items || []).filter((item) => (todo ? isTodo(item, articleProgress(item), articleOpened(item), articleReturned(item)) : inVault(item))).length, [items, todo, books]);
  // The Inbox view is the Vault already narrowed to the Inbox: that kind alone is not a filter to announce.
  const extraKinds = kinds.filter((kind) => kind !== initialKind).length;
  const filtering = Boolean(query.trim() || sourceFilter || extraKinds);
  const todoTotal = useMemo(() => (items || []).filter((item) => isTodo(item, articleProgress(item), articleOpened(item), articleReturned(item))).length, [items, books]);

  function renderItem(item: Highlight, position: number, withSource: boolean) {
    const terms = results.hits.get(item.id)?.terms || [];
    const mark = (text: string) => <Marked text={text} terms={terms} />;
    const source = titles.get(item.bookId);
    if (todo) {
      const meta = todoMeta(item);
      const saved = Boolean(item.articleId && books.some((book) => book.id === item.articleId));
      const openItem = () => {
        if (meta.isYt && onOpenVideo) onOpenVideo(item.id);
        else if (saved && onOpenBook && item.articleId) onOpenBook(item.articleId);
        else if (item.url) window.open(item.url, "_blank", "noopener,noreferrer");
      };
      return (
        <li key={item.id} data-testid="vault-item" data-index={position} data-card={item.id}
          className={["todo-card todo-row", position === active && filtering && keyboard ? "active" : "", focused === item.id ? "focused" : "", split && selected === item.id ? "selected" : "", menu === item.id ? "menu-open" : ""].filter(Boolean).join(" ")}
          aria-current={split && selected === item.id ? "true" : undefined}
          onContextMenu={(event) => { if ((event.target as HTMLElement).closest("a, input, textarea, select, .more-menu, audio") || window.getSelection()?.toString()) return; event.preventDefault(); setMenu(item.id); }}
          onClick={split ? (event) => { if (!(event.target as HTMLElement).closest("button, a, [role=button], input, textarea, select, summary, audio, label, form, .more-menu")) setSelected(item.id); } : undefined}>
          <div className="todo-main">
            <div className="todo-meta">
              {meta.isYt ? <span className="todo-yt" aria-hidden="true"><i /></span> : <span className="todo-fav" aria-hidden="true">{meta.letter}</span>}
              <span className="todo-src">{meta.host}</span>
              <span aria-hidden="true">·</span>
              <span>{meta.date}</span>
            </div>
            <button type="button" className="todo-title" data-testid="inbox-card-link" onClick={openItem}>{mark(linkLabel(item.text, item.url))}</button>
            {item.excerpt && !youtubeBoilerplate(item.excerpt) ? <p className="todo-snip">{mark(item.excerpt)}</p> : null}
            {item.note ? <p className="todo-saved-note" data-testid="item-comment">{renderComment(item.note, mark)}</p> : null}
            <SuggestedTags item={item} onOpen={openTagPage} />
            {!(item.articleId && books.some((book) => book.id === item.articleId)) ? renderProgress(item) : null}
          </div>
          <div className="todo-acts">
            <button type="button" className="todo-act" aria-label={meta.isYt ? "Watch" : "Read"} title={meta.isYt ? "Watch" : "Read"} onClick={openItem}>
              {meta.isYt ? <PlayCircleIcon /> : <OpenBookIcon />}
            </button>
            <button type="button" className="todo-act" data-testid="todo-archive" aria-label="Mark as finished" title="Mark as finished" onClick={() => void archiveTodo(item)}>
              <ArchiveBoxIcon />
            </button>
          </div>
          {menu === item.id ? (
            <span className="more-menu todo-ctx-menu">
              {split ? <button type="button" onClick={() => { setMenu(""); setSelected(item.id); }}>Show details</button> : null}
              <button type="button" onClick={() => { setMenu(""); void archiveTodo(item); }}>Mark as finished</button>
              <button type="button" onClick={() => { setMenu(""); setEditing(item.id); setDraft(item.note || ""); }}>{item.note ? "Edit comment" : "Add comment"}</button>
              {item.marginPage && !removedIds.has(item.bookId) ? <button type="button" onClick={() => { setMenu(""); onJump(item); }}>Open in book</button> : null}
              <button type="button" className="danger" onClick={() => { setMenu(""); if (selected === item.id) setSelected(""); void remove(item); }} aria-label="Remove from Vault">Delete</button>
            </span>
          ) : null}
        </li>
      );
    }
    return (
      <li key={item.id} data-testid="vault-item" data-index={position} data-card={item.id}
        className={[todo ? "todo-card" : "", item.bookId !== INBOX_ID && !todo ? "vault-pattern" : "", position === active && filtering && keyboard ? "active" : "", focused === item.id ? "focused" : "", split && selected === item.id ? "selected" : "", menu === item.id ? "menu-open" : ""].filter(Boolean).join(" ") || undefined}
        aria-current={split && selected === item.id ? "true" : undefined}
        onContextMenu={(event) => { if ((event.target as HTMLElement).closest("a, input, textarea, select, .more-menu, audio") || window.getSelection()?.toString()) return; event.preventDefault(); setMenu(item.id); }}
        onClick={split ? (event) => { if (!(event.target as HTMLElement).closest("button, a, [role=button], input, textarea, select, summary, audio, label, form, .more-menu")) setSelected(item.id); } : undefined}>
        {todo ? (
            <button type="button" className={[item.pinnedAt ? "pin-btn corner on" : "pin-btn corner"].filter(Boolean).join(" ")} data-testid="pin" aria-pressed={Boolean(item.pinnedAt)} aria-label={item.pinnedAt ? "Unpin" : "Pin to the top"} title={item.pinnedAt ? "Unpin" : "Pin to the top"} onClick={() => void patch(item, { pinnedAt: item.pinnedAt ? 0 : Date.now() })}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><g transform="rotate(45 12 12)"><path d="M9 2.5h6" /><path d="M10 2.5v6.2L7.5 12h9L14 8.7V2.5" /><path d="M12 12v9.5" /></g></svg>
            </button>
        ) : null}
        {item.bookId === INBOX_ID ? renderInboxBody(item, mark) : item.text?.trim() ? (
          <button className="quote" onClick={() => onJump(item)} disabled={removedIds.has(item.bookId)} title={removedIds.has(item.bookId) ? "This book was removed from your library" : "Open at this passage"}>
            <span><PassageText text={item.text} mark={mark} /></span>
          </button>
        ) : null}

        {todo && !(item.articleId && books.some((book) => book.id === item.articleId)) ? renderProgress(item) : null}
        <div className={item.bookId !== INBOX_ID && !todo ? "meta-line vault-card-head" : "meta-line"}>
          {results.hits.get(item.id)?.meaning !== undefined ? <span className="meaning-tag" data-testid="meaning-tag" title="This note says it in other words">Similar meaning</span> : null}
          {item.bookId !== INBOX_ID && !todo ? <>
            <span className="meta-text"><span className="meta-book" data-testid="card-source">{source?.title || item.sourceTitle || "Untitled"}</span>{item.chapterTitle ? " · " + item.chapterTitle : ""}{item.marginPage ? <span data-testid="margin-page">{" · Page " + item.marginPage.page}</span> : null}{removedIds.has(item.bookId) ? " · Removed from library" : ""}</span>
            <time className="meta-date" dateTime={new Date(item.createdAt).toISOString()}>{new Date(item.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</time>
          </> : <span className="meta-text">{item.bookId !== INBOX_ID ? <><b className="meta-book" data-testid="card-source">{source?.title || item.sourceTitle || "Untitled"}</b>{removedIds.has(item.bookId) ? " · Removed from library" : ""}{[todo && item.kind === "link" && item.url && youtubeId(item.url) ? "" : item.chapterTitle, new Date(item.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })].filter(Boolean).map((part) => " · " + part)}</> : [todo && item.kind === "link" && item.url && youtubeId(item.url) ? "" : item.chapterTitle, new Date(item.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })].filter(Boolean).join(" · ")}</span>}
          <span className="more-wrap card-more">
            <button type="button" className="more-btn" aria-label="More actions for this card" aria-expanded={menu === item.id} data-testid="card-more" onClick={() => setMenu((value) => (value === item.id ? "" : item.id))}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5.5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="18.5" cy="12" r="1.7" /></svg>
            </button>
            {menu === item.id ? (
              <span className="more-menu">
                {split ? <button type="button" onClick={() => { setMenu(""); setSelected(item.id); }}>Show details</button> : null}
                {editing === item.id ? null : isOneField(item)
                  ? <button type="button" onClick={() => { setMenu(""); setEditing(item.id); setDraft(item.text); }}>Edit note</button>
                  : <button type="button" onClick={() => { setMenu(""); setEditing(item.id); setDraft(item.note || ""); }}>{item.note ? "Edit comment" : "Add comment"}</button>}
                {item.marginPage && !removedIds.has(item.bookId) ? <button type="button" onClick={() => { setMenu(""); onJump(item); }}>Open in book</button> : null}
                <button type="button" className="danger" onClick={() => { setMenu(""); if (selected === item.id) setSelected(""); void remove(item); }} aria-label="Remove from Vault">Delete</button>
              </span>
            ) : null}
          </span>
        </div>
        {editing === item.id && !phoneSheet ? (
          <form className="note-edit" onSubmit={(event) => { event.preventDefault(); void saveDraft(item).then(() => setEditing("")); }}>
            <textarea ref={noteRef} autoFocus value={draft} aria-label={isOneField(item) ? "Note" : "Comment"} placeholder={isOneField(item) ? "Write — #tags and [[links]] anywhere" : "Your comment — #tags and [[links]] work"} autoCapitalize="sentences"
              onChange={(event) => { setDraft(event.target.value); suggestNote.refresh(event.target.value, event.target.selectionStart ?? undefined); growNote(event.currentTarget); }}
              onInput={(event) => growNote(event.currentTarget)}
              onFocus={(event) => growNote(event.currentTarget)}
              onSelect={() => suggestNote.refresh()}
              onBlur={() => suggestNote.close()}
              onKeyDown={(event) => { if (suggestNote.onKeyDown(event)) return; if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void saveDraft(item).then(() => setEditing("")); } if (event.key === "Escape") setEditing(""); }} />
            {suggestNote.list}
            <div><button type="submit" className="quiet strong">Save</button><button type="button" className="quiet" onClick={() => setEditing("")}>Cancel</button></div>
          </form>
        ) : item.bookId !== INBOX_ID && !todo ? (
          inlineEdit === item.id ? (
            <textarea
              className="item-note card-comment-edit"
              data-testid="card-comment-edit"
              autoFocus
              rows={1}
              value={inlineDraft}
              aria-label="Comment"
              placeholder="Add a note…"
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
              onChange={(event) => { inlineVaultDraft.current = event.target.value; setInlineDraft(event.target.value); event.currentTarget.style.height = "auto"; event.currentTarget.style.height = event.currentTarget.scrollHeight + "px"; }}
              onFocus={(event) => { event.currentTarget.style.height = "auto"; event.currentTarget.style.height = event.currentTarget.scrollHeight + "px"; }}
              onBlur={() => { if (inlineCancel.current) { inlineCancel.current = false; setInlineEdit(""); return; } const next = inlineVaultDraft.current.trim(); setInlineEdit(""); const editor = inlineEditor.current?.id === item.id ? inlineEditor.current : null; if (next !== (item.note || "").trim()) void saveComment(editor, item.id, next).then((row) => { if (row) { linkWorldChanged(); setItems((rows) => rows?.map((r) => r.id === row.id ? row : r) || rows); } }); }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); event.currentTarget.blur(); }
                if (event.key === "Escape") { event.preventDefault(); inlineCancel.current = true; setInlineDraft(item.note || ""); event.currentTarget.blur(); }
              }}
            />
          ) : item.note ? (
            <button type="button" className="item-note card-comment" data-testid="item-comment" onClick={(event) => { event.stopPropagation(); if (isIPad()) { setEditing(item.id); setDraft(item.note || ""); } else { setInlineEdit(item.id); setInlineDraft(item.note || ""); } }} onPointerDown={(event) => event.stopPropagation()}>
              {renderComment(item.note, mark)}
            </button>
          ) : pendingOcr.has(item.id) ? <p className="item-note ocr-pending" data-testid="ocr-pending">Reading handwriting…</p> : item.aiClips?.length ? null : (
            <button type="button" className="item-note card-comment is-empty" data-testid="card-add-note" onClick={(event) => { event.stopPropagation(); if (isIPad()) { setEditing(item.id); setDraft(""); } else { setInlineEdit(item.id); setInlineDraft(""); } }} onPointerDown={(event) => event.stopPropagation()}>Add a note…</button>
          )
        ) : item.note && !(item.kind === "link" && ((item.url && youtubeId(item.url)) || todo)) ? <p className="item-note" data-testid="item-comment">{renderComment(item.note, mark)}</p> : pendingOcr.has(item.id) ? <p className="item-note ocr-pending" data-testid="ocr-pending">Reading handwriting…</p> : null}
        {renderAiClips(item, mark)}
        {item.voice && item.kind !== "voice" ? <VoiceBlock playerOnly={canIntegrateComment(item) && voiceInComment(item)} deleteAction={<DeleteHandwriting label="Delete voice recording" testId="delete-voice" onDelete={() => removeHandwriting(item.id, { kind: "voice" })} />} cardId={item.id} voice={item.voice} inComment={voiceInComment(item)} excludeId={item.id} renderText={(text) => renderComment(text, mark)} /> : null}
        {item.noteInk?.length ? <div className="item-ink note-ink-container"><SavedNoteInk id={item.id} blocks={item.noteInk} renderDelete={noteInkDelete(item)} /></div> : null}
        {item.ink && inkBounds(item.ink) ? (
          <div className="item-ink vault-ink-block vault-ink-legacy" data-testid="item-ink">
            {item.marginPage ? (
                <button type="button" className="vault-ink-drawing margin-page-open" data-testid="margin-page-open" aria-label={"Open in book at page " + item.marginPage.page} disabled={removedIds.has(item.bookId)} onClick={() => onJump(item)}>
                  <InkSvg ink={item.ink} fit className="ink-thumb margin-page-ink" height={180} />
                </button>
              ) : <div className="vault-ink-drawing"><InkSvg ink={item.ink} fit className="ink-thumb" height={56} /></div>}
            {legacyInkDelete(item)}
          </div>
        ) : null}
        <SuggestedTags item={item} onOpen={openTagPage} />
        {renderConnected(item)}
        {item.answer?.text ? (
          <details className="item-answer" open={Boolean(terms.length && (hasTerm(item.answer.text, terms) || item.thread?.some((turn) => hasTerm(`${turn.q} ${turn.a}`, terms))))}>
            <summary>{item.answer.label}</summary>
            <p>{mark(terms.length ? snippet(item.answer.text, terms, 320) : item.answer.text)}</p>
            {(item.thread || []).map((turn, index) => (
              <div className="item-turn" key={index}>
                <p className="turn-q">{mark(turn.q)}</p>
                <p>{mark(turn.a)}</p>
              </div>
            ))}
          </details>
        ) : null}
      </li>
    );
  }

  function renderProgress(item: Highlight) {
    const value = progressOf(item, articleProgress(item));
    if (value <= 0) return null;
    const pct = Math.round(value * 100);
    return (
      <div className="todo-progress" data-testid="todo-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={pct + "% done"}>
        <span className="todo-track"><i style={{ width: pct + "%" }} /></span><span className="todo-pct">{pct}%</span>
      </div>
    );
  }

  /** The note on an Inbox card: a text-box-looking field ("Write a note"), or the written note; a tap edits it inline. */
  function renderNoteBox(item: Highlight, mark: (text: string) => ReactNode) {
    if (editing === item.id && !phoneSheet) return null;
    return (
      <button type="button" className={item.note ? "note-box has-note" : "note-box"} data-testid="note-box" onClick={() => { setEditing(item.id); setDraft(item.note || ""); }}>
        {item.note ? <span data-testid="item-comment">{renderComment(item.note, mark)}</span> : "Write a note"}
      </button>
    );
  }

  function renderInboxBody(item: Highlight, mark: (text: string) => ReactNode) {
    if (item.kind === "link" && item.url && youtubeId(item.url)) {
      // A YouTube link plays inside Vellum as a video block, with the note written right under it.
      return (
        <div className="inbox-card link video opens-watch" data-testid="inbox-card" data-kind="link" data-video="" role="button" tabIndex={0} aria-label={"Watch " + linkLabel(item.text, item.url)}
          onClick={() => onOpenVideo?.(item.id)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpenVideo?.(item.id); } }}>
          <VideoThumb url={item.url!} />
          <span className="inbox-card-title" data-testid="inbox-card-link"><YouTubeIcon />{mark(linkLabel(item.text, item.url))}</span>
          {item.note && editing !== item.id ? <p className={todo ? "todo-saved-note" : "item-note"} data-testid="item-comment">{renderComment(item.note, mark)}</p> : null}
        </div>
      );
    }
    if (item.kind === "link") {
      const saved = item.articleId && books.some((book) => book.id === item.articleId);
      return (
        <div className="inbox-card link" data-testid="inbox-card" data-kind="link">
          {saved && onOpenBook ? (
            // A saved article opens in Vellum; once it loads with readable text it moves to Library > Unread.
            <button type="button" className="inbox-card-title no-url" data-testid="inbox-card-link" onClick={() => onOpenBook(item.articleId!)}>{mark(linkLabel(item.text, item.url))}</button>
          ) : item.url ? (
            <a className="inbox-card-title" href={item.url} target="_blank" rel="noopener noreferrer" data-testid="inbox-card-link" title={item.url}>{youtubeId(item.url) ? <YouTubeIcon /> : null}{mark(linkLabel(item.text, item.url))}</a>
          ) : (
            // A newsletter by email has no web address: its title opens the saved article.
            <button type="button" className="inbox-card-title no-url" data-testid="inbox-card-link" disabled={!saved} onClick={() => onOpenBook?.(item.articleId!)}>{mark(linkLabel(item.text, item.url))}</button>
          )}
          {item.excerpt && !youtubeBoilerplate(item.excerpt) ? <p className="inbox-card-excerpt">{mark(item.excerpt)}</p> : null}
          {todo && item.note ? <p className="todo-saved-note" data-testid="item-comment">{renderComment(item.note, mark)}</p> : null}
          <div className="inbox-card-actions">
            {!saved && onSaveArticle && item.readable !== false ? <button type="button" className="quiet" data-testid="inbox-card-article" onClick={() => void saveLinkAsArticle(item)}>{articleBusy === item.id ? "Saving…" : "Save as article"}</button> : null}
            {articleError[item.id] ? <span className="inbox-error" role="alert">{articleError[item.id]}</span> : null}
          </div>
        </div>
      );
    }
    if (item.kind === "image" && item.image) {
      return (
        <figure className="inbox-card image" data-testid="inbox-card" data-kind="image">
          {renderPhoto(item, "inbox-image-link")}
          <figcaption className="inbox-image-cap">
            <button type="button" className="scan-read" data-testid="scan-read" onClick={() => setScanning(item)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M8 9h8M8 12h8M8 15h5" /></svg>
              {item.scan ? "Pick the passage" : "Read text"}
            </button>
            <span>{item.capturedFrom ? `Shared from ${item.capturedFrom}` : "Image"}</span>
          </figcaption>
        </figure>
      );
    }
    if (item.kind === "file" && item.file) {
      const kb = item.fileSize ? (item.fileSize >= 1024 * 1024 ? `${(item.fileSize / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(item.fileSize / 1024))} KB`) : "";
      const type = /pdf/i.test(item.fileMime || item.file) ? "PDF" : (item.file.split(".").pop() || "File").slice(0, 4).toUpperCase();
      return (
        <div className="inbox-card file" data-testid="inbox-card" data-kind="file">
          <a className="inbox-file" href={fileUrl(item.id, item.file)} target="_blank" rel="noopener noreferrer" data-testid="inbox-file-link">
            <span className="inbox-file-type" aria-hidden="true">{type}</span>
            <span className="inbox-file-text"><b>{mark(item.text)}</b><i>{[kb, item.capturedFrom ? `Shared from ${item.capturedFrom}` : ""].filter(Boolean).join(" · ")}</i></span>
          </a>
        </div>
      );
    }
    if (item.kind === "voice" && item.voice) {
      return (
        <div className="inbox-card voice-card" data-testid="inbox-card" data-kind="voice">
          <VoiceBlock deleteAction={<DeleteHandwriting label="Delete voice recording" testId="delete-voice" onDelete={() => removeHandwriting(item.id, { kind: "voice" })} />} cardId={item.id} voice={item.voice} excludeId={item.id} renderText={(text) => renderComment(text, mark)} />
        </div>
      );
    }
    if (item.kind === "idea") return (
      <div className="inbox-idea-row">
        <p className="inbox-card idea" data-testid="inbox-card" data-kind="idea">{renderComment(item.text, mark)}</p>
        {item.videoId && item.work ? <cite className="card-source" data-testid="card-source">— {mark(item.work)}</cite> : null}
      </div>
    );
    const source = [item.attribution, item.work].filter(Boolean) as string[];
    return (
      <div className={item.image ? "inbox-quote-row with-photo" : "inbox-quote-row"}>
        <blockquote className="inbox-card quote-card" data-testid="inbox-card" data-kind="quote">
          <span>{renderComment(item.text, mark)}</span>
          {item.image ? <button type="button" className="quiet scan-again" data-testid="scan-again" onClick={() => setScanning(item)}>Pick again</button> : null}
        </blockquote>
        {source.length ? <cite className="card-source" data-testid="quote-source">— {item.attribution ? mark(item.attribution) : null}{item.attribution && item.work ? " · " : null}{item.work ? mark(item.work) : null}</cite> : null}
        {item.image ? renderPhoto(item, "quote-photo") : null}
      </div>
    );
  }

  /** The kept image (a HEIC original shows on Apple devices; there it also leaves a JPEG copy for the others). */
  function renderPhoto(item: Highlight, className: string) {
    const src = shownImage(item);
    return (
      <a href={src} target="_blank" rel="noopener noreferrer" className={className} data-testid="card-photo">
        <img
          src={src}
          alt={item.kind === "quote" ? "The original photo" : item.note ? `Image: ${item.note}` : "Shared image"}
          loading="lazy"
          decoding="async"
          onLoad={(event) => { if (isHeic(item.imageMime) && !item.preview && !previewing.current.has(item.id)) { previewing.current.add(item.id); const img = event.currentTarget; void uploadPreview(item, img).then((name) => { if (name) void patch(item, { preview: name }); }); } }}
          onError={(event) => event.currentTarget.closest("a")?.classList.add("broken")}
        />
        <span className="photo-off">{isHeic(item.imageMime) ? (className === "quote-photo" ? "HEIC photo · shows on iPhone and iPad" : "HEIC photo · open Vellum on an iPhone or iPad once to show it here") : "Image not available offline"}</span>
      </a>
    );
  }

  const [scanning, setScanning] = useState<Highlight | null>(null);
  useEffect(() => {
    if (!scanId || !items) return;
    const card = items.find((row) => row.id === scanId);
    if (card) setScanning(card);
    onScanDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanId, items === null]);
  const [notice, setNotice] = useState("");
  const previewing = useRef(new Set<string>());
  const [articleBusy, setArticleBusy] = useState("");
  const [articleError, setArticleError] = useState<Record<string, string>>({});
  async function saveLinkAsArticle(item: Highlight) {
    if (!onSaveArticle || !item.url || articleBusy) return;
    setArticleBusy(item.id);
    setArticleError((now) => ({ ...now, [item.id]: "" }));
    try {
      const id = await onSaveArticle(item.url);
      await patch(item, { articleId: id });
    } catch (error) {
      setArticleError((now) => ({ ...now, [item.id]: error instanceof Error ? error.message : "That page could not be saved as an article." }));
    } finally {
      setArticleBusy("");
    }
  }

  function renderComment(note: string, mark: (text: string) => ReactNode) {
    return commentParts(note).map((part, index) => {
      if (part.kind === "tag") return <button key={index} type="button" className="inline-tag" data-testid="comment-tag" onClick={() => openTagPage(part.value)}>{mark(part.text)}</button>;
      // A span, not a button: a long [[link]] wraps with the sentence instead of becoming a centred box.
      if (part.kind === "link") return <span key={index} role="button" tabIndex={0} className="inline-link" data-testid="comment-link" onClick={() => followLink(part.value)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); followLink(part.value); } }}>{mark(part.value)}</span>;
      return <span key={index}>{withWebLinks(part.text, mark)}</span>;
    });
  }

  function renderConnected(item: Highlight) {
    // Related highlights live on hashtag pages. Only explicit [[links]] between notes remain on a card.
    const all = (linked.get(item.id) || []).filter((row) => byId.has(row.id) && row.via.includes("link"));
    if (!all.length) return null;
    const shown = moreLinks === item.id ? all : all.slice(0, 2);
    return (
      <div className="connected" data-testid="connected">
        <ul>
          {shown.map((row) => {
            const other = byId.get(row.id)!;
            const via = row.via.filter((how) => how !== "link").join(" · ");
            return (
              <li key={row.id}>
                <button type="button" className="connection" data-testid="connection" onClick={() => focusCard(row.id)}>
                  <svg className="connection-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M8.2 11.8a3.2 3.2 0 0 1 0-4.5l2.1-2.1a3.2 3.2 0 0 1 4.5 4.5l-1.2 1.2" /><path d="M11.8 8.2a3.2 3.2 0 0 1 0 4.5l-2.1 2.1a3.2 3.2 0 1 1-4.5-4.5l1.2-1.2" /></svg>
                  <span className="connection-title">{cardTitle(other.text)}</span>
                  {via ? <span className="connection-via">{via}</span> : null}
                </button>
              </li>
            );
          })}
        </ul>
        {all.length > 2 ? <button type="button" className="quiet connected-more" onClick={() => setMoreLinks((value) => (value === item.id ? "" : item.id))}>{moreLinks === item.id ? "Show fewer" : `+${all.length - 2} more`}</button> : null}
      </div>
    );
  }


  // Books and articles matching the query, listed above the notes. An empty box is just the Vault.
  const bookHits = useMemo(() => {
    const text = parsed.text.trim().toLowerCase();
    if (text.length < 2) return [];
    return books.filter((book) => `${book.title} ${book.author || ""}`.toLowerCase().includes(text));
  }, [parsed.text, books]);
  useEffect(() => { setAllBooks(false); }, [parsed.text]);
  const BOOK_CAP = 3;
  const shownBooks = allBooks ? bookHits : bookHits.slice(0, BOOK_CAP);
  function renderBookHits() {
    if (!bookHits.length) return null;
    return (
      <section className="search-books" data-testid="search-books">
        <h2 className="filter-label">Books and articles</h2>
        <ul className="side-sources">
          {shownBooks.map((book) => (
            <li key={book.id}>
              <button type="button" className="side-source search-book" data-testid="search-book" onClick={() => onOpenBook?.(book.id)}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H18v15H6.5A1.5 1.5 0 0 0 5 19.5zM5 19.5A1.5 1.5 0 0 0 6.5 21H18" /></svg>
                <span>{book.title}</span>
                <i>{book.author || (book.kind === "article" ? "Article" : "")}</i>
              </button>
            </li>
          ))}
        </ul>
        {bookHits.length > BOOK_CAP ? (
          <button type="button" className="search-books-more" data-testid="search-books-more" onClick={() => setAllBooks((on) => !on)}>
            {allBooks ? "Show less" : `Show all ${bookHits.length}`}
          </button>
        ) : null}
      </section>
    );
  }

  const selectedItem = split && selected ? byId.get(selected) : undefined;
  const sidePanel = (
    <div className="vault-side" data-testid="vault-side">
      {allSources.length ? (
        <div className="filter-group">
          <span className="filter-label">Sources</span>
          <ul className="side-sources">
            <li><button type="button" className={sourceFilter ? "side-source" : "side-source on"} aria-pressed={!sourceFilter} onClick={() => setSourceFilter("")}><span>All sources</span><i>{total}</i></button></li>
            {allSources.map((source) => (
              <li key={source.id}>
                <button type="button" className={sourceFilter === source.id ? "side-source on" : "side-source"} aria-pressed={sourceFilter === source.id} data-testid="side-source" onClick={() => setSourceFilter(sourceFilter === source.id ? "" : source.id)}>
                  <span>{source.title}{removedIds.has(source.id) ? <em> · removed</em> : null}</span><i>{source.items.length}</i>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {total ? <p className="detail-hint">Tap a card to see it here in full.</p> : null}
    </div>
  );

  /** iPad detail pane: the whole passage, its comment, handwriting and AI answer, with Open in book. */
  function renderAiClips(item: Highlight, markFn: (text: string) => ReactNode, inDetail = false) {
    const clips = item.aiClips;
    if (!clips?.length) return null;
    const showTime = clips.length >= 2;
    return (
      <div className={inDetail ? "vault-ai-clips in-detail" : "vault-ai-clips"} data-testid="vault-ai-clips">
        {clips.map((clip) => {
          const label = showTime ? `AI · ${formatClipTime(clip.createdAt)}` : "AI";
          const editingText = clipEdit?.itemId === item.id && clipEdit.clipId === clip.id && clipEdit.field === "text";
          const editingNote = clipEdit?.itemId === item.id && clipEdit.clipId === clip.id && clipEdit.field === "note";
          return (
            <div className="vault-ai-entry" key={clip.id} data-testid="vault-ai-entry">
              {editingText ? (
                <div className="ai-clip-box is-editing" onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                  <div className="ai-clip-head"><span className="ai-clip-label">{label}</span></div>
                  <textarea
                    className="ai-clip-edit"
                    data-testid="ai-clip-text-edit"
                    autoFocus
                    rows={2}
                    value={clipDraft}
                    aria-label="AI excerpt"
                    onChange={(event) => {
                      setClipDraft(event.target.value);
                      event.currentTarget.style.height = "auto";
                      event.currentTarget.style.height = `${event.currentTarget.scrollHeight}px`;
                    }}
                    onFocus={(event) => {
                      event.currentTarget.style.height = "auto";
                      event.currentTarget.style.height = `${event.currentTarget.scrollHeight}px`;
                    }}
                    onBlur={() => {
                      if (clipCancel.current) { clipCancel.current = false; setClipEdit(null); return; }
                      const next = clipDraft.trim();
                      setClipEdit(null);
                      if (next && next !== clip.text) {
                        const updated = updateAiClip(item, clip.id, { text: next });
                        void patch(item, { aiClips: updated.aiClips });
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); event.currentTarget.blur(); }
                      if (event.key === "Escape") { event.preventDefault(); clipCancel.current = true; setClipDraft(clip.text); event.currentTarget.blur(); }
                    }}
                  />
                </div>
              ) : (
                <div
                  className="ai-clip-box is-clickable"
                  role="button"
                  tabIndex={0}
                  data-testid="ai-clip-box"
                  onClick={(event) => {
                    event.stopPropagation();
                    setClipEdit({ itemId: item.id, clipId: clip.id, field: "text" });
                    setClipDraft(clip.text);
                  }}
                  onPointerDown={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      event.stopPropagation();
                      setClipEdit({ itemId: item.id, clipId: clip.id, field: "text" });
                      setClipDraft(clip.text);
                    }
                  }}
                >
                  <div className="ai-clip-head"><span className="ai-clip-label">{label}</span></div>
                  <div className="ai-clip-body"><PassageText text={clip.text} mark={markFn} /></div>
                </div>
              )}
              {editingNote ? (
                <textarea
                  className="item-note card-comment-edit ai-clip-note-edit"
                  data-testid="ai-clip-note-edit"
                  autoFocus
                  rows={1}
                  value={clipDraft}
                  aria-label="Comment on AI excerpt"
                  placeholder="Add a note…"
                  onClick={(event) => event.stopPropagation()}
                  onPointerDown={(event) => event.stopPropagation()}
                  onChange={(event) => {
                    setClipDraft(event.target.value);
                    event.currentTarget.style.height = "auto";
                    event.currentTarget.style.height = `${event.currentTarget.scrollHeight}px`;
                  }}
                  onFocus={(event) => {
                    event.currentTarget.style.height = "auto";
                    event.currentTarget.style.height = `${event.currentTarget.scrollHeight}px`;
                  }}
                  onBlur={() => {
                    if (clipCancel.current) { clipCancel.current = false; setClipEdit(null); return; }
                    const next = clipDraft.trim();
                    setClipEdit(null);
                    if (next !== (clip.note || "").trim()) {
                      const updated = updateAiClip(item, clip.id, { note: next });
                      void patch(item, { aiClips: updated.aiClips });
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); event.currentTarget.blur(); }
                    if (event.key === "Escape") { event.preventDefault(); clipCancel.current = true; setClipDraft(clip.note || ""); event.currentTarget.blur(); }
                  }}
                />
              ) : clip.note?.trim() ? (
                <button
                  type="button"
                  className="item-note card-comment ai-clip-note"
                  data-testid="ai-clip-note"
                  onClick={(event) => {
                    event.stopPropagation();
                    setClipEdit({ itemId: item.id, clipId: clip.id, field: "note" });
                    setClipDraft(clip.note || "");
                  }}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  {renderComment(clip.note, markFn)}
                </button>
              ) : (
                <button
                  type="button"
                  className="item-note card-comment ai-clip-note is-empty"
                  data-testid="ai-clip-add-note"
                  onClick={(event) => {
                    event.stopPropagation();
                    setClipEdit({ itemId: item.id, clipId: clip.id, field: "note" });
                    setClipDraft("");
                  }}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  Add a note…
                </button>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  function renderDetail(item: Highlight) {
    const source = titles.get(item.bookId);
    const inbox = item.bookId === INBOX_ID;
    const all = (linked.get(item.id) || []).filter((row) => byId.has(row.id) && row.via.includes("link"));
    return (
      <article className="detail-card" data-testid="detail-card">
        <div className="detail-top">
          <div className="kicker">{inbox ? "Inbox" : source?.kind === "article" ? "Article" : "Book"}</div>
          <button type="button" className="more-btn detail-close" aria-label="Close the passage" data-testid="detail-close" onClick={() => setSelected("")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
        <h2 className="detail-source">{inbox ? (item.kind === "link" ? item.siteName || hostOf(item.url || "") || "Link" : item.kind === "voice" ? "Voice note" : item.kind === "image" ? "Photo" : item.kind === "file" ? "File" : item.kind === "quote" ? "Quote" : "Idea") : source?.title || item.sourceTitle || "Untitled"}</h2>
        <p className="detail-meta">{[inbox ? "" : source?.author, item.chapterTitle, item.marginPage ? "Page " + item.marginPage.page : "", new Date(item.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })].filter(Boolean).join(" · ")}</p>
        {item.text ? <><blockquote className={isOneField(item) ? `detail-quote one ${item.kind}` : "detail-quote"}>{item.kind === "link" ? <>{item.url && youtubeId(item.url) ? <YouTubeIcon /> : null}{linkLabel(item.text, item.url)}</> : isOneField(item) ? renderComment(item.text, (text) => text) : <PassageText text={item.text} />}</blockquote>
        {item.attribution || item.work ? <cite className="card-source" data-testid="detail-source">— {[item.attribution, item.work].filter(Boolean).join(" · ")}</cite> : null}</> : null}
        {item.voice?.transcript && !voiceInComment(item) ? <p className="detail-text">{item.voice.transcript}</p> : null}
        {item.voice ? <div className={"voice-block voice-block-deletable" + (canIntegrateComment(item) && voiceInComment(item) ? " voice-block-player" : "")} data-testid="detail-voice"><NoteVoicePlayer cardId={item.id} voice={item.voice} /><DeleteHandwriting label="Delete voice recording" testId="delete-voice" onDelete={() => removeHandwriting(item.id, { kind: "voice" })} /></div> : null}
        {item.excerpt ? <p className="detail-text">{item.excerpt}</p> : null}
        {item.ink && inkBounds(item.ink) ? <div className="detail-ink vault-ink-block vault-ink-legacy"><div className="vault-ink-drawing"><InkSvg ink={item.ink} fit className="ink-thumb" height={120} /></div>{legacyInkDelete(item)}</div> : null}
        {isOneField(item) ? null : (
        <div className="detail-section detail-comment">
          <h3>Comment</h3>
          {editing === item.id && !phoneSheet ? (
            <form className="note-edit detail-note-edit" onSubmit={(event) => { event.preventDefault(); void saveDraft(item).then(() => setEditing("")); }}>
              <textarea ref={noteRef} autoFocus value={draft} aria-label="Comment" placeholder="Add a comment — #tags and [[links]] work" autoCapitalize="sentences"
                onChange={(event) => { setDraft(event.target.value); suggestNote.refresh(event.target.value, event.target.selectionStart ?? undefined); growNote(event.currentTarget); }}
                onKeyDown={(event) => { if (suggestNote.onKeyDown(event)) return; if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void saveDraft(item).then(() => setEditing("")); } if (event.key === "Escape") setEditing(""); }} />
              {suggestNote.list}
              <div><button type="submit" className="quiet strong">Save</button><button type="button" className="quiet" onClick={() => setEditing("")}>Cancel</button></div>
            </form>
          ) : (
            <button type="button" className="detail-comment-box" data-testid="detail-comment" onClick={() => { setEditing(item.id); setDraft(item.note || ""); }}>
              {item.note ? <span className="detail-text">{renderComment(item.note, (text) => text)}</span> : <span className="detail-empty">Add a comment</span>}
            </button>
          )}
          <SavedNoteInk id={item.id} blocks={item.noteInk} renderDelete={noteInkDelete(item)} />
        </div>
        )}
        {isOneField(item) ? <SavedNoteInk id={item.id} blocks={item.noteInk} renderDelete={noteInkDelete(item)} /> : null}
        <SuggestedTags item={item} onOpen={openTagPage} />
        {item.aiClips?.length ? (
          <div className="detail-section">
            <h3>Saved AI notes</h3>
            {renderAiClips(item, (text) => text, true)}
          </div>
        ) : null}
        {item.answer?.text ? (
          <div className="detail-section">
            <h3>{item.answer.label || "AI answer"}</h3>
            <p className="detail-text">{item.answer.text}</p>
            {(item.thread || []).map((turn, index) => (
              <div className="item-turn" key={index}><p className="turn-q">{turn.q}</p><p className="detail-text">{turn.a}</p></div>
            ))}
          </div>
        ) : null}
        {all.length ? (
          <div className="detail-section">
            <h3>Connected to</h3>
            <ul className="detail-links">
              {all.map((row) => {
                const other = byId.get(row.id)!;
                return <li key={row.id}><button type="button" className="detail-link" onClick={() => { setSelected(row.id); focusCard(row.id); }}>{cardTitle(other.text) || "Untitled"}<span>{row.via.map((how) => (how === "link" ? "linked" : how)).join(" · ")}</span></button></li>;
              })}
            </ul>
          </div>
        ) : null}
        <div className="detail-actions">
          {inbox ? ((item.url && !youtubeId(item.url)) || item.articleId ? <button type="button" className="detail-primary" onClick={() => onJump(item)}>{item.articleId ? "Read article" : "Open link"}</button> : null)
            : <button type="button" className="detail-primary" data-testid="detail-open" disabled={removedIds.has(item.bookId)} onClick={() => onJump(item)}>Open in book</button>}
          {isOneField(item) ? <button type="button" className="detail-secondary" onClick={() => { setEditing(item.id); setDraft(item.text); }}>{ "Edit the note" }</button> : null}
          <button type="button" className="detail-secondary" data-testid="detail-copy" onClick={() => { void navigator.clipboard?.writeText(item.note?.trim() || item.text || ""); }}>Copy</button>
          <button type="button" className="detail-secondary danger" data-testid="detail-delete" onClick={() => { setSelected(""); void remove(item); }}>Delete</button>
        </div>
      </article>
    );
  }

  const editingItem = editing && phoneSheet ? byId.get(editing) : undefined;

  let position = 0;
  return (

    <div className={todo ? "app vault inbox-view" : "app vault"} data-testid="vault">
      <header className="bar">
        <div>
          {onBack ? <button className="back" onClick={onBack}>‹ Library</button> : null}
          <h1 className="brand">{todo ? "Inbox" : "Vault"}</h1>
          <div className="count">{todo ? (todoTotal === 1 ? "1 to read or watch" : `${todoTotal} to read or watch`) : <>{total === 1 ? "1 passage" : `${total} passages`} · {allSources.length === 1 ? "1 source" : `${allSources.length} sources`}</>} <SyncStatus /></div>
        </div>
        <div className="tools more-wrap">
          <button type="button" className="add quiet-add" data-testid="vault-export" aria-label="Export Markdown" title="Export everything as Markdown" disabled={!total} onClick={() => { setMenu(""); exportAll(); }}>Export</button>
          <button type="button" className="more-btn more-circle" aria-label="Vault options" aria-haspopup="menu" aria-expanded={menu === "vault"} data-testid="vault-more" onClick={() => setMenu((value) => (value === "vault" ? "" : "vault"))}>
            <EllipsisCircleIcon />
          </button>
          {menu === "vault" ? (
            <div className="more-menu" data-testid="vault-menu">
              <button type="button" data-testid="vault-data" aria-expanded={dataOpen} onClick={() => { setMenu(""); setDataOpen((value) => !value); }}>{dataOpen ? "Hide backup and sync" : "Backup and sync"}</button>
              <button type="button" data-testid="vault-bin" onClick={() => { setMenu(""); setBinOpen(true); }}>Recently deleted</button>
              {onShortcut ? <button type="button" data-testid="vault-shortcut" onClick={() => { setMenu(""); onShortcut(); }}>iPhone Shortcut</button> : null}
              {onSettings ? <button type="button" onClick={() => { setMenu(""); onSettings(); }}>All settings</button> : null}
            </div>
          ) : null}
        </div>
      </header>
      {dataOpen ? <div className="vault-data"><DataSection /></div> : null}
      {binOpen ? <Bin onClose={() => setBinOpen(false)} /> : null}
      {scanning ? (
        <ScanSheet
          key={scanning.id}
          item={items?.find((row) => row.id === scanning.id) || scanning}
          onClose={() => { setScanning(null); void listAllHighlights().then((rows) => setItems(rows)); }}
          onSaved={(card, message) => {
            setScanning(null);
            linkWorldChanged();
            setItems((rows) => rows?.map((row) => (row.id === card.id ? card : row)) || rows);
            setNotice(message);
            window.setTimeout(() => setNotice(""), 2600);
          }}
        />
      ) : null}
      {notice ? <p className="vault-notice" role="status" data-testid="vault-notice">{notice}</p> : null}
      {editingItem ? (
        <NoteSheet
          key={editingItem.id}
          item={{
            id: editingItem.id,
            noteInk: editingItem.noteInk,
            ink: editingItem.ink,
            voice: editingItem.voice ? <div className="pop-voice" data-testid="pop-voice"><NoteVoicePlayer cardId={editingItem.id} voice={editingItem.voice} compact /></div> : null,
          }}
          quote={isOneField(editingItem) ? "" : editingItem.text}
          createdAt={editingItem.createdAt}
          value={draft}
          onChange={(value, caret) => { vaultDraft.current = value; setDraft(value); suggestNote.refresh(value, caret); }}
          onSave={() => void saveDraft(editingItem, vaultDraft.current)}
          onClose={() => setEditing("")}
          fieldRef={noteRef}
          suggest={suggestNote.list}
          onKeyDown={(event) => suggestNote.onKeyDown(event)}
          label={isOneField(editingItem) ? "Note" : "Comment"}
          multiline={isOneField(editingItem)}
          placeholder={isOneField(editingItem) ? "Write — #tags and [[links]] anywhere" : undefined}
        />
      ) : null}
      <div className="vault-body" data-query={deferredQuery}>
        <div className={three ? "vault-grid split triple" : split ? "vault-grid split" : wide ? "vault-grid wide" : "vault-grid"}>
        <div className="vault-main">
        {todo ? <QuestionsBanner /> : null}
        {todo ? (
          <div className="inbox-top-composer">
            <InboxComposer
              onAdded={(card) => setItems((rows) => [card, ...(rows || [])])}
              onSaveArticle={onSaveArticle || (async () => "")}
            />
          </div>
        ) : null}
        <div className="vault-search">
          <div className="search-row">
          {!todo || inboxSearchOpen || query ? (
          <span className="search-field">
          <svg className="search-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.6" cy="10.6" r="6.6" /><path d="m15.5 15.5 4.9 4.9" /></svg>
          <input ref={searchRef} type="search" value={query} placeholder="Search notes, books, #tags" aria-label="Search the Vault" enterKeyHint="search" autoComplete="off" autoCorrect="off" spellCheck={false} onChange={(event) => setQuery(event.target.value)} />
          </span>
          ) : null}
          {todo && !inboxSearchOpen && !query ? (
            <button type="button" className="filter-toggle inbox-search-btn" data-testid="inbox-search-toggle" onClick={() => { setInboxSearchOpen(true); window.setTimeout(() => searchRef.current?.focus(), 0); }}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.6" cy="10.6" r="6.6" /><path d="m15.5 15.5 4.9 4.9" /></svg>
              Search
            </button>
          ) : null}
            <button
              type="button"
              className={filtersOpen || extraKinds || sourceFilter ? "filter-toggle on" : "filter-toggle"}
              aria-expanded={filtersOpen}
              aria-controls="vault-filter-panel"
              data-testid="vault-filter"
              onClick={() => setFiltersOpen((value) => !value)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.8 6.6h16.4M6.6 12h10.8M9.4 17.4h5.2" /></svg>
              Filter{extraKinds || sourceFilter ? ` · ${extraKinds + (sourceFilter ? 1 : 0)}` : ""}
            </button>
            <button type="button" className="filter-toggle vault-pages" data-testid="vault-pages" onClick={() => { window.history.pushState({}, "", "/pages"); window.dispatchEvent(new PopStateEvent("popstate")); }}>Pages<span className="pages-chev" aria-hidden="true">›</span></button>
          </div>
          {filtering ? <div className="vault-toolbar"><span className="result-count" data-testid="result-count">{[bookHits.length ? (bookHits.length === 1 ? "1 book" : `${bookHits.length} books`) : "", results.list.length ? (results.list.length === 1 ? "1 match" : `${results.list.length} matches`) : !bookHits.length ? "0 matches" : ""].filter(Boolean).join(" · ")}</span>{parsed.text && meaning.state === "offline" ? <span className="meaning-hint" data-testid="meaning-hint" role="status">Meaning search needs a connection</span> : null}</div> : null}
        </div>
        {filtersOpen ? (
          <div className="filter-panel" id="vault-filter-panel" data-testid="filter-panel">

            <div className="filter-group">
              <span className="filter-label" id="vault-type-label">Type</span>
              <div className="filter-pills" role="group" aria-labelledby="vault-type-label">
                {KINDS.map((kind) => (
                  <button key={kind.id} type="button" className={kinds.includes(kind.id) ? "filter on" : "filter"} aria-pressed={kinds.includes(kind.id)} onClick={() => setKinds((list) => (list.includes(kind.id) ? list.filter((value) => value !== kind.id) : [...list, kind.id]))}>{kind.label}</button>
                ))}
              </div>
            </div>
            {!sideShown && allSources.length > 1 ? (
              <div className="filter-group">
                <label className="filter-label" htmlFor="vault-source">Source</label>
                <select id="vault-source" value={sourceFilter} aria-label="Source" onChange={(event) => setSourceFilter(event.target.value)}>
                  <option value="">All sources</option>
                  {allSources.map((source) => <option key={source.id} value={source.id}>{source.title}</option>)}
                </select>
              </div>
            ) : null}
          </div>
        ) : null}
        <div className="vault-list" ref={listRef}>
        {renderBookHits()}
        {items === null ? <p className="note">Opening the Vault…</p> : null}
        {todo && items && !results.list.length && !query.trim() && !kinds.length && !sourceFilter ? (
          <div className="empty vault-empty" data-testid="inbox-empty">
            <h1>Nothing to read or watch</h1>
            <p className="lede">Share an article, a newsletter or a YouTube video to Vellum and it waits here until you have read or watched it.</p>
          </div>
        ) : null}
        {!todo && items && !total && !query.trim() && !kinds.length && !sourceFilter ? (
          <div className="empty vault-empty">
            <h1>Nothing kept yet</h1>
            <p className="lede">Select a passage while you read and tap Save to Vault. It comes back here, linked to the exact line. Or tap + to keep a link, a quote or an idea.</p>
          </div>
        ) : null}
        {items && !results.list.length && !bookHits.length && (query.trim() || kinds.length || sourceFilter) ? <p className="note" data-testid="no-results">{filtering ? <>Nothing matches “{query || "these filters"}”.</> : "Your Inbox is empty. Tap + to keep a link, a quote or an idea."}</p> : null}
        <ol className="passages flat">{shown.map((item) => renderItem(item, position++, false))}</ol>
        {results.list.length > limit ? <div ref={sentinel} className="more" data-testid="more">Loading more…</div> : null}
        </div>
        </div>
        {three || (wide && !split) ? (
          <aside className="vault-side" data-testid="vault-side" aria-label="Sources and tags">
            {allSources.length ? (
              <div className="filter-group">
                <span className="filter-label">Sources</span>
                <ul className="side-sources">
                  <li><button type="button" className={sourceFilter ? "side-source" : "side-source on"} aria-pressed={!sourceFilter} onClick={() => setSourceFilter("")}><span>All sources</span><i>{total}</i></button></li>
                  {allSources.map((source) => (
                    <li key={source.id}>
                      <button type="button" className={sourceFilter === source.id ? "side-source on" : "side-source"} aria-pressed={sourceFilter === source.id} data-testid="side-source" onClick={() => setSourceFilter(sourceFilter === source.id ? "" : source.id)}>
                        <span>{source.title}{removedIds.has(source.id) ? <em> · removed</em> : null}</span><i>{source.items.length}</i>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </aside>
        ) : null}
        {split ? (
          <aside className="vault-detail" data-testid="vault-detail" aria-label={selectedItem ? "Passage" : "Passage details"}>
            {selectedItem ? renderDetail(selectedItem) : three ? <p className="detail-empty">Select a passage to read it here.</p> : sidePanel}
          </aside>
        ) : null}
        </div>
      </div>
    </div>
  );
}

/** A wide window shows the Sources and Tags sidebar next to the list. */
function useWide(): boolean {
  const query = "(min-width: 1000px)";
  const [wide, setWide] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const on = () => setWide(media.matches);
    media.addEventListener("change", on);
    return () => media.removeEventListener("change", on);
  }, []);
  return wide;
}

function matchesKind(item: Highlight, kind: Kind, sourceKind?: string): boolean {
  if (kind === "comment") return Boolean(item.note?.trim());
  if (kind === "answer") return Boolean(item.answer?.text);
  if (kind === "ink") return Boolean(item.ink?.strokes.length);
  if (kind === "inbox") return item.bookId === INBOX_ID;
  if (item.bookId === INBOX_ID) return false;
  return (sourceKind || item.sourceKind || "book") === kind;
}

function hasTerm(text: string, terms: string[]): boolean {
  const lower = text.toLowerCase();
  return terms.some((term) => lower.includes(term.toLowerCase()));
}

function Marked({ text, terms }: { text: string; terms: string[] }): ReactNode {
  if (!terms.length) return text;
  return markParts(text, terms).map((part, index) => (part.hit ? <mark key={index}>{part.text}</mark> : part.text));
}

/** Grow an inline Vault note so it is never shorter than about five lines, and never covers the page. */
function growNote(node: HTMLTextAreaElement) {
  node.style.height = "auto";
  const min = 5 * 1.5 * 16; // five lines at 16px / 1.5
  const max = Math.max(min, Math.round(window.innerHeight * 0.45));
  node.style.height = `${Math.min(max, Math.max(min, node.scrollHeight))}px`;
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Web addresses in a comment read as a short domain/path link; the full address opens on tap. */
function withWebLinks(text: string, mark: (text: string) => ReactNode): ReactNode {
  const parts = text.split(/(https?:\/\/[^\s<>"]+)/g);
  if (parts.length === 1) return mark(text);
  return parts.map((piece, index) => {
    if (index % 2 === 0) return piece ? <span key={index}>{mark(piece)}</span> : null;
    const url = piece.replace(/[.,;:!?)\]]+$/, "");
    const tail = piece.slice(url.length);
    return (
      <span key={index}>
        <a className="comment-url" href={url} target="_blank" rel="noopener noreferrer" title={url} data-testid="comment-url">{youtubeId(url) ? <YouTubeIcon /> : null}{linkLabel(url, url)}</a>
        {tail}
      </span>
    );
  });
}
