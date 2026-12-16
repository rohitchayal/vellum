import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { inboxCard, readCapture } from "../../shared/inbox";
import { listHighlights, putHighlight, type Highlight } from "../storage/db";
import { sameUrl } from "../../shared/todo";
import { linkWorldChanged, useLinkSuggest } from "./LinkSuggest";
import { keepImage } from "./images";
import { RecordingBar, micIcon } from "../voice/Voice";
import { keepRecording, transcribe } from "../voice/notes";
import { useRecorder, type Recording } from "../voice/useRecorder";
import { SheetHeader, checkIcon, closeIcon } from "../shell/sheet";

/** Inside a sheet: the header carries the title, close and the round ✓; dragging the header dismisses. */
export type InSheet = { close: () => void; drag: (event: React.PointerEvent<HTMLElement>) => void };
const timeNow = () => new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export type Peek = { url: string; title: string; siteName: string; excerpt: string; readable: boolean };

export async function peekLink(url: string): Promise<Peek> {
  let response: Response;
  try {
    response = await fetch("/api/peek", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) });
  } catch {
    throw new Error("You seem to be offline. The link is kept as it is.");
  }
  const body = (await response.json().catch(() => ({}))) as Partial<Peek> & { message?: string };
  if (!response.ok) throw new Error(body.message || "That link could not be read.");
  return { url: body.url || url, title: body.title || url, siteName: body.siteName || "", excerpt: body.excerpt || "", readable: Boolean(body.readable) };
}

const newId = () => `n-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/**
 * Paste anything into the Vault: a link (its title is fetched; it can become an article), a quote, or an idea.
 * Each becomes a Vault card under Inbox. Nothing here calls the AI.
 */
/**
 * `big` shows the three choices (Paste or write, Voice, Photo) as large labelled buttons: the Home capture card
 * and the capture sheet use it. `onKept` hears each kept card with its short confirmation.
 */
export function InboxComposer({ onAdded, onSaveArticle, onRead, onPages, onKept, onCancel, variant = "inline", sheet }: { onAdded: (card: Highlight) => void; onSaveArticle: (url: string) => Promise<string>; onRead?: (card: Highlight) => void; onPages?: (files: File[]) => void; onKept?: (card: Highlight, message: string) => void; onCancel?: () => void; variant?: "inline" | "big"; sheet?: InSheet }) {
  const [openedAt] = useState(timeNow);
  const [open, setOpen] = useState(false);
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null);
  const [photoError, setPhotoError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const rec = useRecorder((recording) => void addVoice(recording));

  async function addVoice(recording: Recording) {
    const id = newId();
    try {
      const voice = await keepRecording(id, recording.blob, recording.ms);
      const card = { ...inboxCard({ kind: "voice", text: "" }, id), voice } as Highlight;
      await putHighlight(card);
      linkWorldChanged();
      onAdded(card);
      onKept?.(card, "Voice note kept · transcribing");
      setFlash("Voice note kept · transcribing");
      window.setTimeout(() => setFlash(""), 2600);
      void transcribe(id);
    } catch {
      setFlash("The recording could not be kept on this device.");
    }
  }
  const [text, setText] = useState("");
  const [pasted, setPasted] = useState(false);
  const [kind, setKind] = useState<"quote" | "idea" | null>(null); // the reader's own choice wins over the guess
  const [note, setNote] = useState(""); // the photo's caption
  const [peek, setPeek] = useState<{ url: string; state: "loading" | "ready" | "failed"; data?: Peek; message?: string } | null>(null);
  const [busy, setBusy] = useState("");
  const [flash, setFlash] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const noteRef = useRef<HTMLInputElement>(null);
  const suggest = useLinkSuggest({ value: note, setValue: setNote, field: noteRef });
  // One field: #tags and [[links]] are suggested right where they are typed.
  const suggestBody = useLinkSuggest({ value: text, setValue: setText, field });

  const guess = readCapture(text, pasted);
  const link = guess?.kind === "link" ? guess.url : "";
  const chosen: "quote" | "idea" = kind || (guess?.kind === "quote" ? "quote" : "idea");
  const attribution = guess?.kind === "quote" ? guess.attribution || "" : "";

  // A link: fetch its title (cheap, no AI), once it has stopped changing.
  useEffect(() => {
    if (!link) { setPeek(null); return; }
    if (peek?.url === link) return;
    setPeek({ url: link, state: "loading" });
    const timer = window.setTimeout(() => {
      peekLink(link)
        .then((data) => setPeek((now) => (now?.url === link ? { url: link, state: "ready", data } : now)))
        .catch((error: Error) => setPeek((now) => (now?.url === link ? { url: link, state: "failed", message: error.message } : now)));
    }, 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link]);

  function choosePhoto(file: File | undefined | null) {
    if (!file || !/^image\//.test(file.type || "image/heic") ) return;
    if (photo) URL.revokeObjectURL(photo.url);
    flushSync(() => { setPhoto({ file, url: URL.createObjectURL(file) }); setPhotoError(""); setOpen(true); });
  }

  /** Several photos at once go to the page-photos sheet; one photo keeps the preview. */
  function choosePhotos(files: File[]) {
    const images = files.filter((file) => /^image\//.test(file.type || "image/heic"));
    if (images.length > 1 && onPages) { onPages(images); return; }
    choosePhoto(images[0]);
  }

  async function addPhoto(read: boolean) {
    if (!photo || busy) return;
    setBusy(read ? "read" : "photo");
    setPhotoError("");
    try {
      const kept = await keepImage(photo.file, note);
      const card = { ...inboxCard({ kind: "image", text: "", note }, kept.id), image: kept.image, imageMime: kept.mime } as Highlight;
      await putHighlight(card);
      onAdded(card);
      URL.revokeObjectURL(photo.url);
      setPhoto(null);
      reset(read ? "" : "Image kept");
      if (!read) onKept?.(card, "Image kept");
      if (read) onRead?.(card);
    } catch (error) {
      setBusy("");
      setPhotoError(error instanceof Error ? error.message : "The image could not be kept.");
    }
  }

  function reset(message: string) {
    setText(""); setPasted(false); setKind(null); setNote(""); setPeek(null); setBusy("");
    setOpen(false);
    setFlash(message);
    window.setTimeout(() => setFlash(""), 2600);
  }

  async function keep(card: Highlight, message: string) {
    await putHighlight(card);
    linkWorldChanged();
    onAdded(card);
    reset(message);
    onKept?.(card, message);
  }

  async function addText() {
    if (!guess || guess.kind === "link" || busy) return;
    const body = guess.kind === "quote" && chosen === "quote" ? guess.text : text.trim();
    setBusy("add");
    await keep(inboxCard({ kind: chosen, text: body, attribution: chosen === "quote" ? attribution || undefined : undefined }, newId()), chosen === "quote" ? "Quote kept" : "Idea kept");
  }

  async function addLink(asArticle: boolean) {
    if (!link || busy) return;
    const data = peek?.data;
    setBusy(asArticle ? "article" : "link");
    let articleId: string | undefined;
    if (asArticle) {
      try {
        articleId = await onSaveArticle(data?.url || link);
      } catch (error) {
        setBusy("");
        setPeek((now) => (now ? { ...now, message: error instanceof Error ? error.message : "That page could not be saved as an article." } : now));
        return;
      }
    }
    // One Inbox card per address: sharing the same link again keeps the first card (gaining the article or a note).
    const url = data?.url || link;
    const linkNote = guess?.kind === "link" ? guess.note : undefined;
    const have = (await listHighlights("inbox")).find((row) => !row.deleted && row.kind === "link" && ((articleId && row.articleId === articleId) || sameUrl(row.url, url) || sameUrl(row.url, link)));
    if (have) {
      const next = { ...have, ...(articleId && !have.articleId ? { articleId } : {}), ...(linkNote && !have.note ? { note: linkNote } : {}) };
      if (next !== have && (next.articleId !== have.articleId || next.note !== have.note)) await putHighlight(next);
      linkWorldChanged();
      onAdded(next);
      reset("Already in your Inbox");
      onKept?.(next, "Already in your Inbox");
      return;
    }
    const card = inboxCard({ kind: "link", text: data?.title || link, url: data?.url || link, siteName: data?.siteName, excerpt: data?.excerpt, note: guess?.kind === "link" ? guess.note : undefined, readable: data ? data.readable : undefined }, newId());
    if (articleId) card.articleId = articleId;
    await keep(card, asArticle ? "Saved as an article and kept" : "Link kept");
  }

  if (rec.state !== "idle") {
    return (
      <div className="inbox open recording" data-testid="inbox" data-escape-local="">
        {sheet ? <SheetHeader title="Voice note" sub={openedAt} onDrag={sheet.drag} /> : null}
        <RecordingBar rec={rec} />
      </div>
    );
  }

  if (photo) {
    return (
      <div className="inbox open" data-testid="inbox" data-escape-local="">
        {sheet ? (
          <SheetHeader title="Photo" sub={openedAt} onDrag={sheet.drag}>
            <button type="button" className="vsheet-round primary" data-testid="inbox-photo-keep" aria-label="Keep image" title="Keep image" disabled={Boolean(busy)} onClick={() => void addPhoto(false)}>{checkIcon}</button>
          </SheetHeader>
        ) : null}
        <div className="inbox-photo-preview">
          <img src={photo.url} alt="The image to keep" data-testid="inbox-photo-preview" onError={(event) => { event.currentTarget.replaceWith(Object.assign(document.createElement("div"), { className: "inbox-photo-name", textContent: photo.file.name || "Photo" })); }} />
        </div>
        <input
          ref={noteRef}
          className="inbox-note"
          data-testid="inbox-note"
          aria-label="Comment"
          placeholder="Comment — #tags and [[links]] work"
          value={note}
          onChange={(event) => { setNote(event.target.value); suggest.refresh(event.target.value, event.target.selectionStart ?? undefined); }}
          onSelect={() => suggest.refresh()}
          onBlur={() => suggest.close()}
          onKeyDown={(event) => { if (suggest.onKeyDown(event)) return; if (event.key === "Enter") { event.preventDefault(); void addPhoto(false); } }}
        />
        {suggest.list}
        {photoError ? <p className="inbox-error" role="alert" data-testid="inbox-photo-error">{photoError}</p> : null}
        {sheet ? (
          onRead ? (
            <div className="sheet-secondary-row">
              <button type="button" className="sheet-secondary" data-testid="inbox-photo-read" disabled={Boolean(busy)} onClick={() => void addPhoto(true)}>{busy === "read" ? "Uploading…" : "Keep and read the text"}</button>
              {onPages ? <button type="button" className="sheet-secondary" data-testid="inbox-photo-pages" disabled={Boolean(busy)} onClick={() => { const file = photo.file; URL.revokeObjectURL(photo.url); setPhoto(null); reset(""); onPages([file]); }}>Read underlines and circles</button> : null}
            </div>
          ) : null
        ) : (
          <div className="inbox-actions">
            <button type="button" className="quiet" onClick={() => { URL.revokeObjectURL(photo.url); setPhoto(null); setOpen(false); setNote(""); setPhotoError(""); }}>Cancel</button>
            <button type="button" className="inbox-secondary" data-testid="inbox-photo-keep" disabled={Boolean(busy)} onClick={() => void addPhoto(false)}>{busy === "photo" ? "Keeping…" : "Keep image"}</button>
            {onPages ? <button type="button" className="inbox-secondary" data-testid="inbox-photo-pages" disabled={Boolean(busy)} onClick={() => { const file = photo.file; URL.revokeObjectURL(photo.url); setPhoto(null); reset(""); onPages([file]); }}>Underlines</button> : null}
            {onRead ? <button type="button" className="inbox-primary" data-testid="inbox-photo-read" disabled={Boolean(busy)} onClick={() => void addPhoto(true)}>{busy === "read" ? "Uploading…" : "Read text"}</button> : null}
          </div>
        )}
      </div>
    );
  }

  const photoIcon = <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5" /><circle cx="9" cy="10" r="1.6" /><path d="m21 15.5-4.8-4.6a1 1 0 0 0-1.4 0L7 18.5" /></svg>;
  if (!open && !text && sheet) {
    return (
      <div className="inbox sheet-choices">
        <SheetHeader title="New capture" sub="Goes to your Vault Inbox" titleId="capture-title" onDrag={sheet.drag}>
          <button type="button" className="vsheet-round" aria-label="Close" title="Close" data-testid="capture-close" onClick={sheet.close}>{closeIcon}</button>
        </SheetHeader>
        <button type="button" className="capture-write" data-testid="inbox-open" onClick={() => flushSync(() => setOpen(true))}>
          <span className="capture-write-text">Paste or write</span>
          <span className="capture-write-hint">A link, a quote, or an idea</span>
        </button>
        <div className="capture-alt">
          <button type="button" className="capture-alt-btn" data-testid="inbox-mic" aria-label="Voice: record a voice note" onClick={() => void rec.start()}>{micIcon}<span>Voice</span></button>
          <button type="button" className="capture-alt-btn" data-testid="inbox-photo" aria-label="Photo: add a photo or screenshot" onClick={() => picker.current?.click()}>{photoIcon}<span>Photo</span></button>
        </div>
        <input ref={picker} type="file" accept="image/*,.heic,.heif" multiple hidden data-testid="inbox-photo-input" onChange={(event) => { choosePhotos(Array.from(event.target.files || [])); event.target.value = ""; }} />
        {flash ? <p className="inbox-flash" role="status" data-testid="inbox-flash">{flash}</p> : null}
      </div>
    );
  }

  if (!open && !text && variant === "big") {
    return (
      <div className="inbox capture-choices">
        <button type="button" className="capture-choice" data-testid="inbox-open" onClick={() => flushSync(() => setOpen(true))}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4" width="12" height="17" rx="2" /><path d="M9 4.5V3.5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1M9 10h6M9 14h6M9 18h3" /></svg>
          <span>Paste or write</span>
        </button>
        <button type="button" className="capture-choice" data-testid="inbox-mic" aria-label="Voice: record a voice note" onClick={() => void rec.start()}>{micIcon}<span>Voice</span></button>
        <button type="button" className="capture-choice" data-testid="inbox-photo" aria-label="Photo: add a photo or screenshot" onClick={() => picker.current?.click()}>{photoIcon}<span>Photo</span></button>
        <input ref={picker} type="file" accept="image/*,.heic,.heif" multiple hidden data-testid="inbox-photo-input" onChange={(event) => { choosePhotos(Array.from(event.target.files || [])); event.target.value = ""; }} />
        {flash ? <p className="inbox-flash" role="status" data-testid="inbox-flash">{flash}</p> : null}
      </div>
    );
  }

  if (!open && !text) {
    return (
      <div className="inbox">
        <button type="button" className="inbox-closed" data-testid="inbox-open" onClick={() => flushSync(() => setOpen(true))}>
          <span className="inbox-plus" aria-hidden="true">+</span>
          <span>Paste a link, a quote, or jot an idea</span>
        </button>
        <button type="button" className="inbox-photo inbox-mic" data-testid="inbox-mic" aria-label="Record a voice note" title="Record a voice note" onClick={() => void rec.start()}>{micIcon}</button>
        <button type="button" className="inbox-photo" data-testid="inbox-photo" aria-label="Add a photo or screenshot" title="Add a photo or screenshot" onClick={() => picker.current?.click()}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5" /><circle cx="9" cy="10" r="1.6" /><path d="m21 15.5-4.8-4.6a1 1 0 0 0-1.4 0L7 18.5" /></svg>
        </button>
        <input ref={picker} type="file" accept="image/*,.heic,.heif" multiple hidden data-testid="inbox-photo-input" onChange={(event) => { choosePhotos(Array.from(event.target.files || [])); event.target.value = ""; }} />
        {flash ? <p className="inbox-flash" role="status" data-testid="inbox-flash">{flash}</p> : null}
      </div>
    );
  }

  return (
    <div className={sheet ? "inbox open in-sheet" : "inbox open"} data-testid="inbox" data-escape-local="">
      {sheet ? (
        <SheetHeader title={link ? "Link" : !guess ? "New note" : chosen === "quote" ? "Quote" : "Idea"} sub={openedAt} onDrag={sheet.drag}>
          <button
            type="button"
            className="vsheet-round primary"
            data-testid="inbox-add"
            aria-label={link ? "Keep link" : chosen === "quote" ? "Keep quote" : "Keep idea"}
            title={link ? "Keep link" : chosen === "quote" ? "Keep quote" : "Keep idea"}
            disabled={link ? Boolean(busy) || peek?.state === "loading" : !guess || Boolean(busy)}
            // Keep the keyboard up while the tap lands (iOS would blur the field first and the sheet would jump).
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => { if (link) void addLink(false); else void addText(); }}
          >{checkIcon}</button>
        </SheetHeader>
      ) : null}
      <textarea
        ref={field}
        // Focused in the same tap that opened it (iOS only raises the keyboard inside the gesture).
        autoFocus
        className={guess && !link && chosen === "quote" ? "inbox-field quote" : "inbox-field"}
        data-testid="inbox-field"
        aria-label="Paste or write"
        placeholder={sheet ? "Paste a link or a quote, or just write… #tags and [[links]] anywhere" : "Paste a link, a quote, or jot an idea"}
        rows={sheet ? 4 : 2}
        value={text}
        onPaste={(event) => {
          const file = Array.from(event.clipboardData?.files || []).find((item) => item.type.startsWith("image/"));
          if (file) { event.preventDefault(); choosePhoto(file); return; }
          setPasted(true);
        }}
        onChange={(event) => { setText(event.target.value); suggestBody.refresh(event.target.value, event.target.selectionStart ?? undefined); if (!event.target.value.trim()) { setPasted(false); setKind(null); } event.target.style.height = "auto"; event.target.style.height = `${Math.min(sheet ? 360 : 260, event.target.scrollHeight)}px`; }}
        onSelect={() => suggestBody.refresh()}
        onBlur={() => suggestBody.close()}
        onKeyDown={(event) => {
          // Enter starts a new line (Logseq style); a suggestion takes it first; ⌘/Ctrl+Enter keeps.
          if (suggestBody.onKeyDown(event)) return;
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); if (link) void addLink(false); else void addText(); }
          if (event.key === "Escape" && !text) { if (sheet) event.stopPropagation(); setOpen(false); }
        }}
      />
      {suggestBody.list}
      {link ? (
        <div className="inbox-link" data-testid="inbox-link" data-state={peek?.state || "loading"}>
          {peek?.state === "ready" && peek.data ? (
            <>
              <div className="inbox-link-site">{peek.data.siteName}</div>
              <div className="inbox-link-title" data-testid="inbox-link-title">{peek.data.title}</div>
              {peek.data.excerpt ? <p className="inbox-link-excerpt">{peek.data.excerpt}</p> : null}
            </>
          ) : peek?.state === "failed" ? (
            <div className="inbox-link-title">{link}</div>
          ) : (
            <div className="inbox-link-loading" aria-live="polite">Reading the link…</div>
          )}
          {peek?.message ? <p className="inbox-error" role="alert">{peek.message}</p> : null}
        </div>
      ) : guess ? (
        <div className="inbox-kind marker" role="radiogroup" aria-label="Keep as">
          <button type="button" role="radio" aria-checked={chosen === "quote"} className={chosen === "quote" ? "on" : ""} data-testid="inbox-quote" onPointerDown={(event) => event.preventDefault()} onClick={() => setKind("quote")}>Quote</button>
          <button type="button" role="radio" aria-checked={chosen === "idea"} className={chosen === "idea" ? "on" : ""} data-testid="inbox-idea" onPointerDown={(event) => event.preventDefault()} onClick={() => setKind("idea")}>Idea</button>
          {chosen === "quote" && attribution ? <span className="inbox-who" data-testid="inbox-by">— {attribution}</span> : null}
        </div>
      ) : null}
      {sheet ? (
        link && peek?.data?.readable ? (
          <div className="sheet-secondary-row">
            <button type="button" className="sheet-secondary" data-testid="inbox-article" disabled={Boolean(busy)} onClick={() => void addLink(true)}>{busy === "article" ? "Saving…" : "Save as article"}</button>
          </div>
        ) : null
      ) : (
      <div className="inbox-actions">
        <button type="button" className="quiet" onClick={() => { setText(""); setOpen(false); setPeek(null); setKind(null); setNote(""); onCancel?.(); }}>Cancel</button>
        {!text ? <button type="button" className="quiet" data-testid="inbox-photo-open" onClick={() => picker.current?.click()}>Image…</button> : null}
        <input ref={picker} type="file" accept="image/*,.heic,.heif" multiple hidden onChange={(event) => { choosePhotos(Array.from(event.target.files || [])); event.target.value = ""; }} />
        {link ? (
          <>
            {peek?.data?.readable ? <button type="button" className="inbox-secondary" data-testid="inbox-article" disabled={Boolean(busy)} onClick={() => void addLink(true)}>{busy === "article" ? "Saving…" : "Save as article"}</button> : null}
            <button type="button" className="inbox-primary" data-testid="inbox-add" disabled={Boolean(busy) || peek?.state === "loading"} onClick={() => void addLink(false)}>Keep link</button>
          </>
        ) : (
          <button type="button" className="inbox-primary" data-testid="inbox-add" disabled={!guess || Boolean(busy)} onClick={() => void addText()}>{chosen === "quote" ? "Keep quote" : "Keep idea"}</button>
        )}
      </div>
      )}
    </div>
  );
}
