import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { youtubeId, youtubeUrlIn } from "../../shared/video";
import { YouTubeIcon, VideoThumb } from "./VideoBlock";
import { getPage, listAllHighlights, listPages, putHighlight, putPage, renameTagPage, resolveTagSuggestion, updateHighlightTags, type BookRecord, type Highlight } from "../storage/db";
import { commentParts } from "../../shared/links";
import { isOneField, INBOX_ID } from "../../shared/vault";
import { dismiss, hiddenIds, pruneDismissed, undismiss, allPages, blockId, keywordMentions, layout, linkInto, linkedIds, mergeBack, newPage, pageId, pageKey, splitBlock, unlinkFrom, appendPageTagPreservingText, removePageTag, tagPageFileName, tagPageMarkdown, type PageEntry, type PageRecord } from "../../shared/tagPages";
import { saveFile } from "./exportVault";
import { SuggestionEditor } from "./SuggestedTags";
import { establishedTags, isSuggestedPage, pendingTags } from "../../shared/tagSuggestions";
import { linkWorldChanged, useLinkSuggest } from "./LinkSuggest";
import { SyncStatus } from "../sync/SyncStatus";

/**
 * Tag pages: #tag and [[page]] open the same page. Writing blocks on top, linked note cards placed among them,
 * and an Unlinked section below (plain-word mentions, then notes the AI finds are about the page). Same on every device.
 */

/** Open a page from anywhere in the app (a tapped #tag or [[link]]). */
export function openTagPage(name: string) {
  const next = "/page/" + encodeURIComponent(name.replace(/^#/, ""));
  window.history.pushState({}, "", next);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

const SAVE_MS = 600;

export function TagPage({ name, books, onBack, onOpenVideo }: { name: string; books: BookRecord[] | null; onBack: () => void; onOpenVideo?: (id: string) => void }) {
  const key = pageKey(name);
  const [items, setItems] = useState<Highlight[] | null>(null);
  const [page, setPage] = useState<PageRecord | null>(null);
  const [pages, setPages] = useState<PageRecord[]>([]);
  const [suggestionEdit, setSuggestionEdit] = useState<{ id: string; tag: string } | null>(null);
  const [focus, setFocus] = useState<{ id: string; caret: number } | null>(null);
  const [editing, setEditing] = useState("");
  const [draft, setDraft] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportToast, setExportToast] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameToast, setRenameToast] = useState("");
  const renameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (renaming) { renameRef.current?.focus(); renameRef.current?.select(); } }, [renaming]);
  useEffect(() => { setRenaming(false); setSuggestionEdit(null); }, [key]);
  useEffect(() => {
    if (!renameToast) return;
    const t = window.setTimeout(() => setRenameToast(""), 3200);
    return () => window.clearTimeout(t);
  }, [renameToast]);

  /** Rename this page (and every #tag / [[link]] to it). Empty or unchanged names are ignored. */
  async function confirmRename() {
    const nextName = renameDraft.trim().replace(/^#+/, "").trim();
    const nextKey = pageKey(nextName);
    if (!nextKey || (nextKey === key && nextName === title)) { setRenaming(false); return; }
    flush();
    const oldTitle = title;
    const result = await renameTagPage(key, nextName);
    linkWorldChanged();
    setRenaming(false);
    try { sessionStorage.setItem("vellum:rename-toast", result.merged ? `Merged #${oldTitle} into #${nextName}` : `Renamed #${oldTitle} → #${nextName} (${result.notes} ${result.notes === 1 ? "note" : "notes"} updated)`); } catch { /* private mode */ }
    if (result.key === key) { await load(); setRenameToast(sessionStorage.getItem("vellum:rename-toast") || ""); try { sessionStorage.removeItem("vellum:rename-toast"); } catch { /* ignore */ } return; }
    window.history.replaceState({}, "", "/page/" + encodeURIComponent(result.key));
    window.dispatchEvent(new PopStateEvent("popstate"));
  }
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const dirty = useRef<PageRecord | null>(null);
  const timer = useRef(0);

  const load = async () => {
    const [rows, stored, allStored] = await Promise.all([listAllHighlights(), getPage(pageId(key)), listPages()]);
    setItems(rows);
    setPages(allStored);
    if (!dirty.current) setPage(stored && !stored.deleted ? stored : newPage(name));
  };
  useEffect(() => {
    dirty.current = null;
    setPage(null);
    void load();
    try { const msg = sessionStorage.getItem("vellum:rename-toast"); if (msg) { sessionStorage.removeItem("vellum:rename-toast"); setRenameToast(msg); } } catch { /* private mode */ }
    const onSynced = () => { if (!dirty.current) void load(); };
    window.addEventListener("vellum:synced", onSynced);
    return () => window.removeEventListener("vellum:synced", onSynced);
  }, [key]);

  // Writing is saved a beat after the last keystroke, and at once when leaving the page or the app.
  const flush = () => {
    window.clearTimeout(timer.current);
    const next = dirty.current;
    dirty.current = null;
    if (next) void putPage(next);
  };
  useEffect(() => {
    const hide = () => flush();
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", hide);
    return () => { flush(); window.removeEventListener("pagehide", hide); document.removeEventListener("visibilitychange", hide); };
  }, [key]);

  const byId = useMemo(() => new Map((items || []).map((item) => [item.id, item])), [items]);
  const titles = useMemo(() => new Map((books || []).map((book) => [book.id, book.title])), [books]);
  const linked = useMemo(() => (page && items ? linkedIds(items, page) : new Set<string>()), [items, page?.hidden, key]);
  const entries = useMemo(() => (page ? layout(page, linked) : []), [page, linked]);
  // A page with no writing yet still opens on an empty first block (stored only once something is typed).
  const firstId = useRef(blockId()).current;
  const shown: PageEntry[] = useMemo(() => (entries.some((entry) => entry.t === "b") ? entries : [{ t: "b" as const, id: firstId, text: "" }, ...entries]), [entries]);
  useEffect(() => {
    if (!exportOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!exportMenuRef.current?.contains(event.target as Node)) setExportOpen(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setExportOpen(false); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [exportOpen]);
  useEffect(() => {
    if (!exportToast) return;
    const t = window.setTimeout(() => setExportToast(""), 2400);
    return () => window.clearTimeout(t);
  }, [exportToast]);

  // An explicit link wins: a dismissed note that got tagged or chain-linked drops out of dismissed.
  useEffect(() => {
    if (!page || !items || !page.dismissed?.length) return;
    const pruned = pruneDismissed(page, linked);
    if (JSON.stringify(pruned ?? null) !== JSON.stringify(page.dismissed ?? null)) change(page.body, page.hidden, true, pruned || []);
  }, [page, items, linked]);

  const mentions = useMemo(() => (items ? keywordMentions(items.filter((item) => !item.purged), page?.name || name, linked) : []), [items, linked, page?.name]);
  const suggested = useMemo(() => (items || []).filter((item) => !linked.has(item.id) && pendingTags(item).some((row) => row.tag === key)), [items, linked, key]);
  const suggestedIds = useMemo(() => new Set(suggested.map((item) => item.id)), [suggested]);
  const existingTags = useMemo(() => {
    const values = establishedTags(items || [], page ? [...pages.filter((p) => p.key !== key), page] : pages);
    return [...values].map(([k, n]) => ({ key: k, name: n })).sort((a, b) => Number(b.key === key) - Number(a.key === key) || a.key.localeCompare(b.key));
  }, [items, pages, page, key]);
  const suggestedTitle = isSuggestedPage(key, items || [], page ? [page] : []);

  /** Change the page: shown at once, stored after a short pause (the order on screen is what gets kept). */
  function change(next: PageEntry[], hidden = page?.hidden, now = true, dismissed = page?.dismissed) {
    if (!page) return;
    const updated: PageRecord = { ...page, body: next, hidden, dismissed: dismissed?.length ? dismissed : undefined, updatedAt: Date.now() };
    setPage(updated);
    dirty.current = updated;
    window.clearTimeout(timer.current);
    if (now) flush();
    else timer.current = window.setTimeout(flush, SAVE_MS);
  }

  async function patchNote(item: Highlight, patch: Partial<Highlight>) {
    const next = { ...item, ...patch, updatedAt: Date.now() };
    await putHighlight(next);
    linkWorldChanged();
    setItems((rows) => rows?.map((row) => (row.id === item.id ? next : row)) || rows);
    return next;
  }

  function rememberNote(note: Highlight) {
    linkWorldChanged();
    setItems((rows) => rows?.map((row) => (row.id === note.id ? note : row)) || rows);
  }

  async function resolve(item: Highlight, original: string, action: "confirm" | "remove", chosen = original): Promise<boolean> {
    flush();
    const note = await resolveTagSuggestion(item.id, original, action, chosen);
    if (!note || pendingTags(note).some((row) => row.tag === original)) return false;
    rememberNote(note);
    setSuggestionEdit(null);
    await load();
    return true;
  }

  async function link(item: Highlight) {
    if (!page) return;
    if (pendingTags(item).some((row) => row.tag === key)) {
      await resolve(item, key, "confirm");
      return;
    }
    const after = linkInto({ ...page, body: entries }, item.id);
    const note = await updateHighlightTags(item.id, (current) => {
      const next = appendPageTagPreservingText(current, key);
      return { note: next.note, text: next.text, tags: next.tags };
    }, key);
    if (!note) return;
    rememberNote(note);
    change(after.body, after.hidden);
  }

  async function unlink(item: Highlight) {
    if (!page) return;
    // Take the hashtag out of his words; only if it survives elsewhere (a book passage) fall back to hiding the card.
    let stillCarried = false;
    const note = await updateHighlightTags(item.id, (current) => {
      const removed = removePageTag(current, key);
      stillCarried = removed.stillCarried;
      return removed.patch;
    }, key);
    if (!note) return;
    const after = unlinkFrom({ ...page, body: entries }, item.id, stillCarried);
    rememberNote(note);
    change(after.body, after.hidden, true, after.dismissed);
  }

  /** "Not for this page": stored on this page record only (the record is written even if the page was never saved). */
  function dismissCard(item: Highlight) {
    if (!page) return;
    change(entries, page.hidden, true, dismiss(page, item.id).dismissed);
  }

  function showAgain(item: Highlight) {
    if (!page) return;
    change(page.body, page.hidden, true, undismiss(page, item.id).dismissed || []);
  }

  async function saveComment(item: Highlight) {
    const value = draft.trim();
    setEditing("");
    if (isOneField(item)) { if (value && value !== item.text) await patchNote(item, { text: value }); }
    else if (value !== (item.note || "")) await patchNote(item, { note: value || undefined });
  }

  function onBlockKey(event: React.KeyboardEvent<HTMLTextAreaElement>, entry: Extract<PageEntry, { t: "b" }>) {
    const field = event.currentTarget;
    if (event.key === "Enter" && !event.shiftKey && !(event.nativeEvent as KeyboardEvent).isComposing) {
      event.preventDefault();
      const id = blockId();
      const caret = field.selectionStart ?? entry.text.length;
      const base = shown.map((row) => (row.t === "b" && row.id === entry.id ? { ...row, text: field.value } : row));
      const next = splitBlock(base, entry.id, caret, id);
      change(next, page?.hidden);
      setFocus({ id, caret: 0 });
    } else if (event.key === "Backspace" && field.selectionStart === 0 && field.selectionEnd === 0) {
      const merged = mergeBack(shown, entry.id);
      if (merged.body === shown) return;
      event.preventDefault();
      change(merged.body, page?.hidden);
      if (merged.focus) setFocus({ id: merged.focus, caret: merged.caret || 0 });
    }
  }

  function addBlockAtEnd() {
    const id = blockId();
    change([...entries, { t: "b", id, text: "" }], page?.hidden);
    setFocus({ id, caret: 0 });
  }

  const sourceOf = (item: Highlight) => (item.bookId === INBOX_ID ? item.capturedFrom ? "Inbox · " + item.capturedFrom : "Inbox" : titles.get(item.bookId) || item.sourceTitle || "Untitled");
  const parts = (text: string): ReactNode => commentParts(text).map((part, i) => part.kind === "text" ? <span key={i}>{part.text}</span>
    // A span, not a button: a tag wraps with the sentence instead of becoming a centred box.
    : <span key={i} role="button" tabIndex={0} className={(part.kind === "tag" ? "inline-tag" : "inline-link") + " tp-ref"} data-testid="page-ref" onClick={(event) => { event.stopPropagation(); flush(); openTagPage(part.value); }} onKeyDown={(event) => { if (event.key === "Enter") { event.stopPropagation(); flush(); openTagPage(part.value); } }}>{part.kind === "tag" ? part.text : part.value}</span>);

  function card(item: Highlight, mode: "linked" | "mention" | "ai" | "dismissed") {
    const oneField = isOneField(item);
    const body = item.kind === "voice" ? item.voice?.transcript || item.text : item.text;
    const comment = oneField ? "" : item.note || "";
    return (
      <article key={item.id} className={"tp-card " + mode} data-testid={mode === "linked" ? "page-card" : mode === "dismissed" ? "hidden-card" : mode === "ai" ? "suggested-card" : "unlinked-card"} data-card={item.id}>
        <div className="tp-card-head">
          <span className="tp-head-text">
            <span className="tp-source">{sourceOf(item)}</span>
          </span>
          {mode === "dismissed" ? (
            <button type="button" className="tp-show" data-testid="show-again" aria-label="Show again in Unlinked" onClick={() => showAgain(item)}>Show again</button>
          ) : mode === "linked" ? null : (
            <button type="button" className="tp-dismiss" data-testid="dismiss" aria-label="Not for this page" title="Not for this page"
              onClick={() => { if (mode === "ai") void resolve(item, key, "remove"); else dismissCard(item); }}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18" /><path d="M10.6 5.2A9.6 9.6 0 0 1 12 5c5 0 9 4.5 9.8 6.2a1.8 1.8 0 0 1 0 1.6 15 15 0 0 1-2.6 3.3" /><path d="M6.6 6.7A14.6 14.6 0 0 0 2.2 11.2a1.8 1.8 0 0 0 0 1.6C3 14.5 7 19 12 19a9.4 9.4 0 0 0 5.4-1.7" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>
            </button>
          )}
          {mode === "dismissed" ? null : <button type="button" className={mode === "linked" ? "tp-chain on" : "tp-chain"} data-testid={mode === "linked" ? "unlink" : "link"}
            aria-label={mode === "linked" ? "Unlink from this page" : "Link to this page"} title={mode === "linked" ? "Unlink (the note stays in your Vault)" : "Link to this page"}
            onClick={() => void (mode === "linked" ? unlink(item) : link(item))}>
<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />{mode === "linked" ? <path d="m3 3 18 18" /> : null}</svg>
          </button>}
        </div>
        {/* A YouTube link plays here as a video block, with the note under it, as in the Inbox. */}
        {item.kind === "link" && item.url && youtubeId(item.url) ? <button type="button" className="tp-video-open" data-testid="tag-video" aria-label="Watch the video" onClick={() => onOpenVideo?.(item.id)}><VideoThumb url={item.url!} /></button> : null}
        {oneField ? null : <p className={item.bookId === INBOX_ID ? "tp-text" : "tp-text tp-quote"}>{item.kind === "link" && item.url && youtubeId(item.url) ? <YouTubeIcon /> : null}{body}</p>}
        {editing === item.id ? (
          <form className="tp-edit" onSubmit={(event) => { event.preventDefault(); void saveComment(item); }}>
            <CommentField value={draft} label={oneField ? "Note" : "Comment"} onChange={setDraft}
              onCancel={() => setEditing("")} onSave={() => void saveComment(item)} onBlur={() => void saveComment(item)} />
          </form>
        ) : (
          <div className={oneField ? "tp-comment tp-body" : comment ? "tp-comment" : "tp-comment empty"} role="button" tabIndex={0} data-testid="card-comment"
            onClick={(event) => { if ((event.target as HTMLElement).closest(".tp-ref")) return; setEditing(item.id); setDraft(oneField ? item.text : comment); }}
            onKeyDown={(event) => { if (event.key === "Enter") { setEditing(item.id); setDraft(oneField ? item.text : comment); } }}>
            {oneField ? parts(item.text) : comment ? parts(comment) : "Add a comment"}
          </div>
        )}
        {pendingTags(item).length ? (
          <div className="hs-tags hs-page-tags">
            {pendingTags(item).map((suggestion) => (
              <Fragment key={suggestion.tag}>
                {suggestionEdit?.id === item.id && suggestionEdit.tag === suggestion.tag ? null : (
                  <button type="button" className="hs-suggested" data-testid="suggested-tag"
                    aria-label={"Review suggested hashtag #" + suggestion.tag}
                    onClick={() => setSuggestionEdit({ id: item.id, tag: suggestion.tag })}>#{suggestion.tag}</button>
                )}
                {suggestionEdit?.id === item.id && suggestionEdit.tag === suggestion.tag ? (
                  <SuggestionEditor original={suggestion.tag} existing={existingTags}
                    onConfirm={(chosen) => resolve(item, suggestion.tag, "confirm", chosen)}
                    onRemove={() => resolve(item, suggestion.tag, "remove")}
                    onCancel={() => setSuggestionEdit(null)} />
                ) : null}
              </Fragment>
            ))}
          </div>
        ) : null}
      </article>
    );
  }

  const title = page?.name || name;
  const hidden = page && items ? hiddenIds(items, page, linked) : [];
  const gone = new Set(hidden);
  // Each highlight appears once: Linked, then Suggested, then plain-word matches in Unlinked.
  const unlinkedRows = mentions.filter((id) => !gone.has(id) && !suggestedIds.has(id)).map((id) => ({ id, mode: "mention" as const }));
  const buildExport = () => tagPageMarkdown({
    name: title,
    entries: shown,
    unlinkedIds: unlinkedRows.map((row) => row.id),
    byId,
    titles,
  });

  const copyExport = async () => {
    const md = buildExport();
    setExportOpen(false);
    try {
      await navigator.clipboard.writeText(md);
    } catch {
      const area = document.createElement("textarea");
      area.value = md;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    setExportToast("Copied #" + title);
  };

  const shareOrDownloadExport = async () => {
    const md = buildExport();
    const fname = tagPageFileName(title);
    setExportOpen(false);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    try {
      const file = new File([blob], fname, { type: "text/markdown" });
      if (typeof navigator.share === "function" && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
        await navigator.share({ title: "#" + title, files: [file] });
        return;
      }
    } catch (error) {
      if ((error as { name?: string })?.name === "AbortError") return;
    }
    saveFile(fname, blob);
    setExportToast("Exported " + fname);
  };

  const linkedHeading = <h2 className="hs-heading" data-testid="linked-heading">Linked <span className="tp-count">{linked.size}</span></h2>;

  return (
    <div className="app tag-page" data-testid="tag-page">
      <header className="bar tp-head">
        <div className="tp-nav-row">
          <button className="back" onClick={() => { flush(); onBack(); }}>‹ Back</button>
          <div className="tools tp-tools" ref={exportMenuRef}>
            <button type="button" className="tool-link tp-export-btn" data-testid="tag-export" aria-haspopup="menu" aria-expanded={exportOpen} onClick={() => setExportOpen((v) => !v)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4" /><path d="m8 8 4-4 4 4" /><path d="M5 13v5.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V13" /></svg>
              Export
            </button>
            {exportOpen ? (
              <div className="tp-export-menu" role="menu" data-testid="tag-export-menu">
                <button type="button" role="menuitem" data-testid="tag-export-copy" onClick={() => void copyExport()}>Copy Markdown</button>
                <button type="button" role="menuitem" data-testid="tag-export-download" onClick={() => void shareOrDownloadExport()}>Share / Download .md</button>
              </div>
            ) : null}
          </div>
        </div>
        <div className="tp-head-title">
          {renaming ? (
            <form className="tp-rename" onSubmit={(event) => { event.preventDefault(); void confirmRename(); }}>
              <span className="tp-hash" aria-hidden="true">#</span>
              <input ref={renameRef} className="tp-rename-input" data-testid="tag-rename-input" value={renameDraft} aria-label="Page name" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                onChange={(event) => setRenameDraft(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setRenaming(false); } }} />
              <button type="submit" className="tp-rename-save" data-testid="tag-rename-save">Save</button>
              <button type="button" className="tp-rename-cancel" data-testid="tag-rename-cancel" onClick={() => setRenaming(false)}>Cancel</button>
            </form>
          ) : (
            <h1 className={"brand tp-title" + (suggestedTitle ? " hs-suggested-title" : "")}><button type="button" className="tp-title-btn" data-testid="tag-title" title="Rename this page" aria-label={"#" + title + ", rename"} onClick={() => { setRenameDraft(title); setRenaming(true); }}><span className="tp-hash" aria-hidden="true">#</span>{title}</button></h1>
          )}
          <div className="count">{suggestedTitle ? "Suggested hashtag · " + suggested.length + " suggested" : linked.size === 1 ? "1 linked note" : linked.size + " linked notes"} <SyncStatus /></div>
        </div>
      </header>
      {exportToast ? <div className="tp-toast" role="status" data-testid="tag-export-toast">{exportToast}</div> : null}
      {renameToast ? <div className="tp-toast" role="status" data-testid="tag-rename-toast">{renameToast}</div> : null}
      <main className="tp-main">
        {page && items ? (
          <>
            <section className={"tp-body" + (shown[0]?.t === "b" && !shown[0].text && shown.every((e, i) => i === 0 || e.t === "n") ? " hs-empty-writing" : "")} aria-label="Page">
              {shown.map((entry) => {
                if (entry.t === "n") {
                  const item = byId.get(entry.id);
                  if (!item) return null;
                  const first = shown.find((row) => row.t === "n" && byId.has(row.id));
                  return first?.id === entry.id ? <Fragment key={"linked-" + entry.id}>{linkedHeading}{card(item, "linked")}</Fragment> : card(item, "linked");
                }
                return <Block key={entry.id} entry={entry} placeholder={"Write about " + title + "…"} focus={focus?.id === entry.id ? focus.caret : null} onFocused={() => setFocus(null)}
                  render={parts}
                  onText={(text) => change(shown.map((row) => (row.t === "b" && row.id === entry.id ? { ...row, text } : row)), page.hidden, false)}
                  onKey={(event) => onBlockKey(event, entry)} />;
              })}
              <button type="button" className="tp-add" data-testid="add-block" onClick={addBlockAtEnd}>+ Write</button>
              {!linked.size ? <>{linkedHeading}<p className="note hs-empty">No confirmed highlights yet.</p></> : null}
            </section>
            <section className="tp-unlinked" aria-label="Unlinked" data-testid="unlinked">
              <h2 className="hs-heading">Unlinked <span className="tp-count">{unlinkedRows.length}</span></h2>
              {unlinkedRows.length ? unlinkedRows.map((row) => { const item = byId.get(row.id); return item ? card(item, row.mode) : null; })
                : <p className="note hs-empty">No other notes mention {title}.</p>}
              {hidden.length ? (
                <div className="tp-hidden">
                  <button type="button" className="tp-hidden-toggle" data-testid="hidden-toggle" aria-expanded={showHidden} onClick={() => setShowHidden((value) => !value)}>{hidden.length} hidden {showHidden ? "▴" : "▾"}</button>
                  {showHidden ? hidden.map((id) => { const item = byId.get(id); return item ? card(item, "dismissed") : null; }) : null}
                </div>
              ) : null}
            </section>
            <section className="tp-unlinked hs-section" aria-label="Suggested" data-testid="suggested">
              <h2 className="hs-heading hs-suggested-heading">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" /><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z" /></svg>
                Suggested <span className="tp-count">{suggested.length}</span>
              </h2>
              {suggested.length ? suggested.map((item) => card(item, "ai")) : <p className="note hs-empty">No suggested highlights for this page.</p>}
            </section>
          </>
        ) : <p className="note">Opening…</p>}
      </main>
    </div>
  );
}

/** One paragraph: shown as text (tags tappable) until tapped, then a plain growing text field. */
function Block({ entry, placeholder, focus, onFocused, onText, onKey, render }: { entry: Extract<PageEntry, { t: "b" }>; placeholder: string; focus: number | null; onFocused: () => void; onText: (text: string) => void; onKey: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void; render: (text: string) => ReactNode }) {
  const [active, setActive] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const suggest = useLinkSuggest({ value: entry.text, setValue: onText, field: ref });
  useEffect(() => { if (focus !== null) setActive(true); }, [focus]);
  useEffect(() => {
    const node = ref.current;
    if (!active || !node) return;
    grow(node);
    if (focus !== null) { node.focus(); node.setSelectionRange(focus, focus); onFocused(); }
  }, [active, focus]);
  const video = youtubeUrlIn(entry.text);
  // A YouTube link in the writing becomes a video block under it (the text stays editable above).
  const field = !active && entry.text.trim() ? <p className="tp-block" data-testid="page-block" onClick={(event) => { if (!(event.target as HTMLElement).closest(".tp-ref")) { setActive(true); window.setTimeout(() => { const node = ref.current; if (node) { node.focus(); node.setSelectionRange(node.value.length, node.value.length); } }, 0); } }}>{render(entry.text)}</p> : <textarea ref={ref} className="tp-block tp-field" data-testid="page-block-edit" rows={1} value={entry.text} placeholder={placeholder} aria-label="Page text" autoCapitalize="sentences"
    onFocus={() => setActive(true)} onBlur={() => { suggest.close(); setActive(false); }}
    onChange={(event) => { onText(event.target.value); suggest.refresh(event.target.value, event.target.selectionStart ?? undefined); grow(event.currentTarget); }}
    onSelect={() => suggest.refresh()}
    onKeyDown={(event) => { if (suggest.onKeyDown(event)) return; onKey(event); }} />;
  return <div className="tp-block-wrap">{field}{suggest.list}{video ? <TagVideoLink url={video} /> : null}</div>;
}

/** The comment/note editor on a card shown on a tag page, with the same #tag and [[link]] suggestions. */
function CommentField({ value, label, onChange, onCancel, onSave, onBlur }: { value: string; label: string; onChange: (next: string) => void; onCancel: () => void; onSave: () => void; onBlur: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const suggest = useLinkSuggest({ value, setValue: onChange, field: ref });
  return (
    <>
      <textarea ref={ref} autoFocus value={value} aria-label={label} rows={Math.min(8, Math.max(2, value.split("\n").length + 1))}
        onChange={(event) => { onChange(event.target.value); suggest.refresh(event.target.value, event.target.selectionStart ?? undefined); }}
        onSelect={() => suggest.refresh()}
        onKeyDown={(event) => { if (suggest.onKeyDown(event)) return; if (event.key === "Escape") onCancel(); if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); onSave(); } }}
        onBlur={() => { suggest.close(); onBlur(); }} />
      {suggest.list}
    </>
  );
}

function grow(node: HTMLTextAreaElement) {
  node.style.height = "auto";
  node.style.height = node.scrollHeight + "px";
}

/** The Vault's Pages list: every #tag and [[page]], most used first. */
export function PagesList({ onBack, onOpen }: { onBack: () => void; onOpen: (name: string) => void }) {
  const [rows, setRows] = useState<ReturnType<typeof allPages> | null>(null);
  const [filter, setFilter] = useState("");
  useEffect(() => {
    const load = () => void Promise.all([listAllHighlights(), listPages()]).then(([items, pages]) => setRows(allPages(items, pages)));
    load();
    window.addEventListener("vellum:synced", load);
    return () => window.removeEventListener("vellum:synced", load);
  }, []);
  const q = pageKey(filter);
  const list = (rows || []).filter((row) => !q || row.key.includes(q));
  return (
    <div className="app tag-page pages-list" data-testid="pages-list">
      <header className="bar">
        <div>
          <button className="back" onClick={onBack}>‹ Vault</button>
          <h1 className="brand">Pages</h1>
          <div className="count">{rows ? (rows.length === 1 ? "1 page" : rows.length + " pages") : ""} · every #tag and [[link]] is a page</div>
        </div>
      </header>
      <main className="tp-main">
        <input type="search" className="tp-filter" value={filter} placeholder="Find a page" aria-label="Find a page" onChange={(event) => setFilter(event.target.value)} />
        {rows && !rows.length ? <p className="note">No pages yet. Type #something or [[something]] in a note or comment and it becomes a page.</p> : null}
        <ul className="tp-pages">
          {list.map((row) => (
            <li key={row.key}><button type="button" data-testid="page-row" onClick={() => onOpen(row.name)}>
              <span className={"tp-page-name" + (row.suggested && !row.notes && !row.written ? " hs-list-suggested" : "")}><span className="tp-hash" aria-hidden="true">#</span>{row.name}</span>
              <span className="tp-page-meta">{[row.notes ? (row.notes === 1 ? "1 note" : row.notes + " notes") : "", row.written ? "written" : "", row.suggested ? row.suggested + " suggested" : ""].filter(Boolean).join(" · ")}</span>
            </button></li>
          ))}
        </ul>
      </main>
    </div>
  );
}

/** A YouTube link written on a tag page: its preview opens that video's watch page (never plays inline). */
function TagVideoLink({ url }: { url: string }) {
  const open = async () => {
    const id = youtubeId(url);
    const rows = await listAllHighlights();
    const card = rows.find((row) => row.kind === "link" && row.url && youtubeId(row.url) === id);
    if (!card) return;
    const next = "/watch/" + encodeURIComponent(card.id);
    window.history.pushState({ watch: true }, "", next);
    window.dispatchEvent(new PopStateEvent("popstate"));
  };
  return <button type="button" className="tp-video-open" data-testid="tag-video" aria-label="Watch the video" onClick={() => void open()}><VideoThumb url={url} /></button>;
}
