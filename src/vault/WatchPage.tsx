import { useEffect, useRef, useState, type ReactNode } from "react";
import { INBOX_ID } from "../../shared/vault";
import { linkLabel } from "../../shared/inbox";
import { nextProgress } from "../../shared/todo";
import { deleteHighlight, listAllHighlights, putHighlight, type Highlight } from "../storage/db";
import { VideoBlock, YouTubeIcon, type VideoHandle } from "./VideoBlock";
import { linkWorldChanged } from "./LinkSuggest";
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
/** Turns every "/time" the reader typed into the video's current timestamp. */
export const withTime = (value: string, seconds: number) => value.replace(/\/time\b/gi, stampOf(seconds));
const STAMP = /\b(?:\d{1,2}:)?\d{1,2}:\d{2}\b/g;

/**
 * The watch page for a shared YouTube video (Rohit, 16 Dec): the video at the top, full width, playing; notes below.
 * Scrolling the video out of view floats it in the in-app small player; scrolling back animates it into its place.
 * A note is plain text; "/time" puts in the current time as a timestamp that seeks the video when tapped.
 * Each note is a Vault item (a quote-style card) whose source is the video.
 */
export function WatchPage({ id, onBack, slide = false }: { id: string; onBack: () => void; /** iPhone/iPad: slide in from the right. */ slide?: boolean }) {
  const [video, setVideo] = useState<Highlight | null | undefined>(undefined);
  const [notes, setNotes] = useState<Highlight[]>([]);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState("");
  const [editDraft, setEditDraft] = useState("");
  const player = useRef<VideoHandle>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const load = async () => {
    const rows = await listAllHighlights();
    const found = rows.find((row) => row.id === id && row.kind === "link") || null;
    setVideo(found);
    setNotes(rows.filter((row) => row.videoId === id).sort((a, b) => a.createdAt - b.createdAt));
  };
  useEffect(() => {
    void load();
    const onSynced = () => void load();
    window.addEventListener("vellum:synced", onSynced);
    return () => window.removeEventListener("vellum:synced", onSynced);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const videoRef = useRef<Highlight | null>(null);
  videoRef.current = video || null;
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

  async function saveNew() {
    const text = withTime(draft, player.current?.time() || 0).trim();
    if (!text || !video) return;
    const now = Date.now();
    const note: Highlight = {
      id: "vn-" + now.toString(36) + Math.random().toString(36).slice(2, 7),
      bookId: INBOX_ID, kind: "quote", spineIndex: 0, start: 0, end: 0, text,
      chapterTitle: "Note", createdAt: now, updatedAt: now,
      sourceTitle: "Inbox", sourceKind: "inbox",
      videoId: video.id, work: linkLabel(video.text, video.url), url: video.url,
    };
    await putHighlight(note);
    linkWorldChanged();
    setNotes((rows) => [...rows, note]);
    setDraft("");
  }
  async function saveEdit(note: Highlight) {
    const text = withTime(editDraft, player.current?.time() || 0).trim();
    setEditing("");
    if (!text || text === note.text) return;
    const next = { ...note, text, updatedAt: Date.now() };
    await putHighlight(next);
    linkWorldChanged();
    setNotes((rows) => rows.map((row) => (row.id === note.id ? next : row)));
  }
  async function removeNote(note: Highlight) {
    await deleteHighlight(note.id);
    setNotes((rows) => rows.filter((row) => row.id !== note.id));
  }

  /** Note text with its timestamps as buttons that seek the video. */
  function renderText(text: string) {
    const out: ReactNode[] = [];
    let last = 0;
    for (const match of text.matchAll(STAMP)) {
      const at = match.index || 0;
      if (at > last) out.push(text.slice(last, at));
      const stamp = match[0];
      out.push(<button key={at} type="button" className="watch-stamp" data-testid="watch-stamp" onClick={() => player.current?.seek(secondsOf(stamp))}>{stamp}</button>);
      last = at + stamp.length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }

  const title = video ? linkLabel(video.text, video.url) : "";
  return (
    <div className={slide ? "app watch-page slide" : "app watch-page"} data-testid="watch-page">
      <div className="watch-bar">
        <button type="button" className="watch-back" data-testid="watch-back" aria-label="Back" onClick={onBack}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
        </button>
      </div>
      <div className="watch-scroll" ref={scroller}>
        {video === undefined ? null : !video || !video.url ? (
          <p className="note" style={{ padding: 20 }}>This video is not here any more.</p>
        ) : (
          <div className="watch-body">
            <div className="watch-video">
              <VideoBlock ref={player} url={video.url} autoStart watch onProgress={progress} />
            </div>
            <h1 className="watch-title" data-testid="watch-title"><YouTubeIcon />{title}</h1>
            <section className="watch-notes" aria-label="Notes">
              <form className="watch-compose" onSubmit={(event) => { event.preventDefault(); void saveNew(); }}>
                <textarea value={draft} rows={3} aria-label="Note" placeholder="Write a note. Type /time to add the current time." data-testid="watch-note-input"
                  autoCapitalize="sentences" onChange={(event) => setDraft(withTime(event.target.value, player.current?.time() || 0))} />
                {draft.trim() ? <div className="watch-compose-actions"><button type="submit" className="quiet strong" data-testid="watch-note-save">Save</button></div> : null}
              </form>
              {video.note?.trim() ? (
                <div className="watch-note" data-testid="watch-note">
                  <blockquote className="inbox-card quote-card"><span>{renderText(video.note)}</span></blockquote>
                  <cite className="card-source">— {title}</cite>
                </div>
              ) : null}
              {notes.map((note) => (
                <div className="watch-note" key={note.id} data-testid="watch-note">
                  {editing === note.id ? (
                    <form className="watch-compose" onSubmit={(event) => { event.preventDefault(); void saveEdit(note); }}>
                      <textarea autoFocus value={editDraft} rows={3} aria-label="Edit note" onChange={(event) => setEditDraft(withTime(event.target.value, player.current?.time() || 0))}
                        onKeyDown={(event) => { if (event.key === "Escape") setEditing(""); }} />
                      <div className="watch-compose-actions"><button type="submit" className="quiet strong">Save</button><button type="button" className="quiet" onClick={() => setEditing("")}>Cancel</button></div>
                    </form>
                  ) : (
                    <blockquote className="inbox-card quote-card" onClick={(event) => { if ((event.target as HTMLElement).closest("button")) return; setEditing(note.id); setEditDraft(note.text); }}><span>{renderText(note.text)}</span></blockquote>
                  )}
                  <cite className="card-source" data-testid="card-source">— {title}</cite>
                  <div className="watch-note-actions"><button type="button" className="quiet" onClick={() => { setEditing(note.id); setEditDraft(note.text); }}>Edit</button><button type="button" className="quiet" onClick={() => void removeNote(note)}>Delete</button></div>
                </div>
              ))}
              <div className="watch-room" aria-hidden="true" />
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
