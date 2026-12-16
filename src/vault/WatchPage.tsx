import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { INBOX_ID, tagsOf } from "../../shared/vault";
import { linkLabel } from "../../shared/inbox";
import { nextProgress, WATCHED_TO_LIBRARY } from "../../shared/todo";
import { blocksFromNotes, normalizeEditor, parseBlocks, planBlocks, serializeBlocks } from "../../shared/videoBlocks";
import { commentParts } from "../../shared/links";
import { deleteHighlight, listAllHighlights, putHighlight, type Highlight } from "../storage/db";
import { VideoBlock, YouTubeIcon, type VideoHandle } from "./VideoBlock";
import { linkWorldChanged } from "./LinkSuggest";
import { openTagPage } from "./TagPage";
import { copyText } from "../copyText";
import "./watch.css";

/** Seconds as a timestamp: 754 -> "12:34", 3723 -> "1:02:03". */
export function stampOf(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
  return h ? h + ":" + String(m).padStart(2, "0") + ":" + sec : m + ":" + sec;
}
export function secondsOf(stamp: string): number {
  return stamp.split(":").map(Number).reduce((total, part) => total * 60 + part, 0);
}
const STAMP = /\b(?:\d{1,2}:)?\d{1,2}:\d{2}\b/g;
const SAVE_MS = 500;

/**
 * The watch page for a shared YouTube video (Rohit, 16 Dec): the video at the top, and below it one plain
 * Logseq-style writing space. Every block starts with a hyphen (shown as a bullet); Enter is a new line inside the
 * block. Each block is its own Vault note with "— Video title" below it. "/time" puts in the current time.
 */
export function WatchPage({ id, onBack, slide = false }: { id: string; onBack: () => void; /** iPhone/iPad: slide in from the right. */ slide?: boolean }) {
  const [video, setVideo] = useState<Highlight | null | undefined>(undefined);
  const [text, setText] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [titleMenu, setTitleMenu] = useState(false);
  async function sendBack() {
    setTitleMenu(false);
    const row = videoRef.current;
    if (!row) return;
    flush();
    const next = { ...row, returnedAt: Date.now(), watched: 0, read: undefined, updatedAt: Date.now() };
    await putHighlight(next);
    linkWorldChanged();
    setCopied("Sent back to Inbox");
    window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(""), 1800);
  }
  const [copied, setCopied] = useState("");
  const pressTimer = useRef(0);
  const pressOrigin = useRef<{ x: number; y: number } | null>(null);
  const longPressed = useRef(false);
  const copiedTimer = useRef(0);
  const stopPress = () => { window.clearTimeout(pressTimer.current); pressOrigin.current = null; };
  async function copyLink() {
    setTitleMenu(false);
    const url = videoRef.current?.url;
    if (!url) return;
    setCopied((await copyText(url)) ? "Link copied" : "The link could not be copied.");
    window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(""), 1800);
  }
  const player = useRef<VideoHandle>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const stored = useRef<Highlight[]>([]);
  const latest = useRef<string | null>(null);
  const saved = useRef<string | null>(null);
  const timer = useRef(0);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const videoRef = useRef<Highlight | null>(null);

  /** Writes the blocks to the Vault: unchanged blocks keep their note, removed blocks are soft-deleted. */
  const persist = (source: string) => {
    chain.current = chain.current.then(async () => {
      const videoRow = videoRef.current;
      if (!videoRow || saved.current === source) return;
      const blocks = parseBlocks(source);
      const plan = planBlocks(stored.current.map((row) => ({ id: row.id, text: row.text })), blocks);
      const now = Date.now();
      const title = linkLabel(videoRow.text, videoRow.url);
      const byId = new Map(stored.current.map((row) => [row.id, row]));
      const next: Highlight[] = [];
      for (const row of plan.keep) {
        const before = byId.get(row.id)!;
        const order = row.index;
        const updated = row.changed || before.videoBlock !== order || before.kind !== "idea"
          ? { ...before, text: row.text, videoBlock: order, kind: "idea" as const, work: title, updatedAt: now }
          : before;
        if (updated !== before) await putHighlight(updated);
        next.push(updated);
      }
      for (const block of plan.create) {
        const note: Highlight = {
          id: "vb-" + now.toString(36) + Math.random().toString(36).slice(2, 8),
          bookId: INBOX_ID, kind: "idea", spineIndex: 0, start: 0, end: 0, text: block.text,
          chapterTitle: "Note", createdAt: now + block.index, updatedAt: now,
          sourceTitle: "Inbox", sourceKind: "inbox",
          videoId: videoRow.id, videoBlock: block.index, work: title, url: videoRow.url,
        };
        await putHighlight(note);
        next.push(note);
      }
      for (const gone of plan.remove) await deleteHighlight(gone, { silent: true });
      stored.current = next.sort((a, b) => (a.videoBlock ?? 0) - (b.videoBlock ?? 0));
      saved.current = source;
      if (latest.current === null || latest.current === source) delete document.documentElement.dataset.unsaved;
      linkWorldChanged();
    }).catch(() => undefined);
    return chain.current;
  };
  const flush = () => {
    window.clearTimeout(timer.current);
    if (latest.current !== null) void persist(latest.current);
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;

  useEffect(() => {
    let alive = true;
    (async () => {
      const rows = await listAllHighlights();
      if (!alive) return;
      let found = rows.find((row) => row.id === id && row.kind === "link") || null;
      videoRef.current = found;
      setVideo(found);
      if (!found) { setText(""); return; }
      const mine = rows.filter((row) => row.videoId === id);
      const blocks = mine.filter((row) => row.videoBlock !== undefined).sort((a, b) => (a.videoBlock! - b.videoBlock!) || a.createdAt - b.createdAt);
      // Old notes: the note saved on the video card, then earlier separate video notes (oldest first).
      const old = mine.filter((row) => row.videoBlock === undefined).sort((a, b) => a.createdAt - b.createdAt);
      stored.current = [...blocks, ...old];
      let source = serializeBlocks(blocks.map((row) => row.text));
      const legacy = [...(found.note?.trim() ? [found.note] : []), ...old.map((row) => row.text)];
      if (legacy.length) {
        const migrated = blocksFromNotes(legacy);
        const current = blocks.length ? blocks.map((row) => row.text) : [];
        source = serializeBlocks([...migrated, ...current]);
      } else if (!blocks.length) source = "- ";
      latest.current = source;
      saved.current = legacy.length ? null : source;
      setText(source);
      if (legacy.length) {
        // Migrate once: the old notes become blocks; the card note is moved (not copied) so nothing shows twice.
        await persist(source);
        if (found.note?.trim()) {
          const cleared = { ...found, note: undefined, updatedAt: Date.now() };
          await putHighlight(cleared, { silent: true });
          videoRef.current = cleared;
          if (alive) setVideo(cleared);
        }
      }
    })().catch(() => undefined);
    return () => {
      alive = false;
      flushRef.current();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Leaving the app or the page (reload, switching apps, quick back) saves at once.
  useEffect(() => {
    const onHide = () => flushRef.current();
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, []);

  function progress(seen: number) {
    const row = videoRef.current;
    if (!row) return;
    const next = nextProgress(row.progress, seen);
    if (next === null) return;
    const updated = { ...row, progress: next, updatedAt: Date.now() };
    videoRef.current = updated;
    setVideo(updated);
    void putHighlight(updated).then(linkWorldChanged);
  }

  /** Actually played 10% of the length: the video leaves the Inbox for Library > Watching. */
  function watched(fraction: number) {
    const row = videoRef.current;
    if (!row) return;
    if (fraction < WATCHED_TO_LIBRARY) {
      if (fraction - (row.watched || 0) >= 0.02) {
        const saved = { ...row, watched: fraction, updatedAt: Date.now() };
        videoRef.current = saved;
        setVideo(saved);
        void putHighlight(saved);
      }
      return;
    }
    const back = Boolean(row.returnedAt) && (row.openedAt || 0) < (row.returnedAt || 0);
    const now = Date.now();
    if (row.openedAt && !back) {
      if ((row.watched || 0) >= 0.999 || fraction - (row.watched || 0) < 0.05) return;
      const saved = { ...row, watched: fraction, updatedAt: now };
      videoRef.current = saved;
      void putHighlight(saved);
      return;
    }
    const updated = { ...row, watched: fraction, openedAt: now, updatedAt: now };
    videoRef.current = updated;
    setVideo(updated);
    void putHighlight(updated).then(linkWorldChanged);
  }

  const caretTo = useRef<number | null>(null);
  function change(value: string, caret: number) {
    const fixed = normalizeEditor(value, caret, player.current?.time() || 0, stampOf);
    // The first line is always a block.
    let next = fixed.text;
    let shift = 0;
    if (!/^[ \t]*[•-]/.test(next)) { next = "• " + next; shift = 2; }
    latest.current = next;
    document.documentElement.dataset.unsaved = "1";
    setText(next);
    caretTo.current = fixed.caret + shift;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { if (latest.current !== null) void persist(latest.current); }, SAVE_MS);
  }
  useLayoutEffect(() => {
    const node = area.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = node.scrollHeight + "px";
    if (caretTo.current !== null && document.activeElement === node) {
      node.setSelectionRange(caretTo.current, caretTo.current);
      caretTo.current = null;
    }
  }, [text, editing]);

  function startEditing(blockIndex: number | null) {
    setEditing(true);
    window.setTimeout(() => {
      const node = area.current;
      if (!node) return;
      node.focus();
      let at = node.value.length;
      if (blockIndex !== null) {
        // Put the caret at the end of the tapped block.
        const lines = node.value.split("\n");
        let seen = -1, pos = 0;
        for (const line of lines) {
          if (/^[ \t]*[•-]/.test(line)) seen++;
          pos += line.length + 1;
          if (seen === blockIndex && (lines[lines.indexOf(line) + 1] === undefined || /^[ \t]*[•-]/.test(lines[lines.indexOf(line) + 1]))) { at = pos - 1; break; }
        }
      }
      node.setSelectionRange(at, at);
    }, 0);
  }

  /** Block text with timestamps that seek, and hashtags that open their tag page. */
  function renderInline(value: string) {
    const out: ReactNode[] = [];
    commentParts(value).forEach((part, pi) => {
      if (part.kind === "tag") {
        out.push(<button key={"t" + pi} type="button" className="inline-tag" data-testid="comment-tag" onClick={(event) => { event.stopPropagation(); openTagPage(part.value); }}>{part.text}</button>);
        return;
      }
      let last = 0;
      const piece = part.text;
      for (const match of piece.matchAll(STAMP)) {
        const at = match.index || 0;
        if (at > last) out.push(piece.slice(last, at));
        const stamp = match[0];
        out.push(<button key={pi + "s" + at} type="button" className="watch-stamp" data-testid="watch-stamp" onClick={(event) => { event.stopPropagation(); player.current?.seek(secondsOf(stamp)); }}>{stamp}</button>);
        last = at + stamp.length;
      }
      if (last < piece.length) out.push(piece.slice(last));
    });
    return out;
  }

  const title = video ? linkLabel(video.text, video.url) : "";
  const blocks = text === null ? [] : parseBlocks(text);
  void tagsOf;
  return (
    <div className={slide ? "app watch-page slide" : "app watch-page"} data-testid="watch-page">
      <div className="watch-bar">
        <button type="button" className="watch-back" data-testid="watch-back" aria-label="Back" onClick={() => { flush(); onBack(); }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
        </button>
      </div>
      <div className="watch-scroll">
        {video === undefined ? null : !video || !video.url ? (
          <p className="note" style={{ padding: 20 }}>This video is not here any more.</p>
        ) : (
          <div className="watch-body">
            <div className="watch-video">
              <VideoBlock ref={player} url={video.url} autoStart watch onProgress={progress} onWatched={watched} watchedBefore={video.watched || 0} />
            </div>
            <div className="watch-title-wrap">
              <h1 className="watch-title" data-testid="watch-title"
                onContextMenu={(event) => { event.preventDefault(); stopPress(); setTitleMenu(true); }}
                onTouchStart={(event) => {
                  if (event.touches.length !== 1) return stopPress();
                  longPressed.current = false;
                  pressOrigin.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
                  window.clearTimeout(pressTimer.current);
                  pressTimer.current = window.setTimeout(() => { longPressed.current = true; pressOrigin.current = null; setTitleMenu(true); }, 500);
                }}
                onTouchMove={(event) => { const from = pressOrigin.current; if (from && Math.hypot(event.touches[0].clientX - from.x, event.touches[0].clientY - from.y) > 8) stopPress(); }}
                onTouchEnd={stopPress} onTouchCancel={stopPress}>
                <YouTubeIcon />{title}
              </h1>
              {titleMenu ? (
                <>
                  <div className="watch-menu-backdrop" onClick={() => setTitleMenu(false)} onTouchStart={() => setTitleMenu(false)} />
                  <div className="more-menu watch-title-menu" role="menu" data-testid="watch-title-menu">
                    <button type="button" role="menuitem" data-testid="menu-copy-link" onClick={() => void copyLink()}>Copy link</button>
                    <button type="button" role="menuitem" data-testid="menu-send-back" onClick={() => void sendBack()}>Send back to Inbox</button>
                  </div>
                </>
              ) : null}
            </div>
            <section className="watch-write" aria-label="Notes" data-testid="watch-write">
              {text === null ? null : editing ? (
                <div className="watch-editor">
                  <textarea ref={area} value={text} aria-label="Notes" data-testid="watch-editor" autoCapitalize="sentences" rows={1}
                    placeholder="• "
                    onChange={(event) => change(event.target.value, event.target.selectionStart ?? event.target.value.length)}
                    onBlur={() => { flush(); setEditing(false); }} />
                </div>
              ) : (
                <div className="watch-read" data-testid="watch-read" onClick={() => startEditing(null)}>
                  {blocks.map((block, index) => (
                    <div className="watch-block" key={index} data-testid="watch-block" onClick={(event) => { if ((event.target as HTMLElement).closest("button")) return; event.stopPropagation(); startEditing(index); }}>
                      <span className="watch-bullet" aria-hidden="true">•</span>
                      <span className="watch-block-text">{block ? renderInline(block) : <span className="watch-placeholder">Write a note. Type /time to add the current time.</span>}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
            <div className="watch-room" aria-hidden="true" />
            {copied ? <p className="library-toast" role="status" data-testid="watch-toast">{copied}</p> : null}
          </div>
        )}
      </div>
    </div>
  );
}
