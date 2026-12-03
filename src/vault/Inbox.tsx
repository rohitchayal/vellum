import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { classify, inboxCard, type Pasted } from "../../shared/inbox";
import { putHighlight, type Highlight } from "../storage/db";
import { linkWorldChanged, useLinkSuggest } from "./LinkSuggest";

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
export function InboxComposer({ onAdded, onSaveArticle }: { onAdded: (card: Highlight) => void; onSaveArticle: (url: string) => Promise<string> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [pasted, setPasted] = useState(false);
  const [kind, setKind] = useState<"quote" | "idea" | null>(null); // the reader's own choice wins over the guess
  const [attribution, setAttribution] = useState("");
  const [note, setNote] = useState("");
  const [peek, setPeek] = useState<{ url: string; state: "loading" | "ready" | "failed"; data?: Peek; message?: string } | null>(null);
  const [busy, setBusy] = useState("");
  const [flash, setFlash] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const noteRef = useRef<HTMLInputElement>(null);
  const suggest = useLinkSuggest({ value: note, setValue: setNote, field: noteRef });

  const guess: Pasted | null = classify(text, pasted);
  const link = guess?.kind === "link" ? guess.url : "";
  const chosen: "quote" | "idea" = kind || (guess?.kind === "quote" ? "quote" : "idea");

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

  // A quote pasted with "— Who said it" fills that in.
  useEffect(() => {
    if (guess?.kind === "quote" && guess.attribution && !attribution) setAttribution(guess.attribution);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guess?.kind === "quote" ? guess.attribution : ""]);

  function reset(message: string) {
    setText(""); setPasted(false); setKind(null); setAttribution(""); setNote(""); setPeek(null); setBusy("");
    setOpen(false);
    setFlash(message);
    window.setTimeout(() => setFlash(""), 2600);
  }

  async function keep(card: Highlight, message: string) {
    await putHighlight(card);
    linkWorldChanged();
    onAdded(card);
    reset(message);
  }

  async function addText() {
    if (!guess || guess.kind === "link" || busy) return;
    const body = guess.kind === "quote" && chosen === "quote" ? guess.text : text.trim();
    setBusy("add");
    await keep(inboxCard({ kind: chosen, text: body, attribution: chosen === "quote" ? attribution : undefined, note }, newId()), chosen === "quote" ? "Quote kept" : "Idea kept");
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
    const card = inboxCard({ kind: "link", text: data?.title || link, url: data?.url || link, siteName: data?.siteName, excerpt: data?.excerpt, note, readable: data ? data.readable : undefined }, newId());
    if (articleId) card.articleId = articleId;
    await keep(card, asArticle ? "Saved as an article and kept" : "Link kept");
  }

  if (!open && !text) {
    return (
      <div className="inbox">
        <button type="button" className="inbox-closed" data-testid="inbox-open" onClick={() => flushSync(() => setOpen(true))}>
          <span className="inbox-plus" aria-hidden="true">+</span>
          <span>Paste a link, a quote, or jot an idea</span>
        </button>
        {flash ? <p className="inbox-flash" role="status" data-testid="inbox-flash">{flash}</p> : null}
      </div>
    );
  }

  return (
    <div className="inbox open" data-testid="inbox">
      <textarea
        ref={field}
        // Focused in the same tap that opened it (iOS only raises the keyboard inside the gesture).
        autoFocus
        className="inbox-field"
        data-testid="inbox-field"
        aria-label="Paste or write"
        placeholder="Paste a link, a quote, or jot an idea"
        rows={2}
        value={text}
        onPaste={() => setPasted(true)}
        onChange={(event) => { setText(event.target.value); if (!event.target.value.trim()) { setPasted(false); setKind(null); } event.target.style.height = "auto"; event.target.style.height = `${Math.min(220, event.target.scrollHeight)}px`; }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); if (link) void addLink(false); else void addText(); }
          if (event.key === "Escape" && !text) setOpen(false);
        }}
      />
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
        <div className="inbox-kind" role="radiogroup" aria-label="Keep as">
          <button type="button" role="radio" aria-checked={chosen === "quote"} className={chosen === "quote" ? "on" : ""} data-testid="inbox-quote" onClick={() => setKind("quote")}>Quote</button>
          <button type="button" role="radio" aria-checked={chosen === "idea"} className={chosen === "idea" ? "on" : ""} data-testid="inbox-idea" onClick={() => setKind("idea")}>Idea</button>
          {chosen === "quote" ? <input className="inbox-by" data-testid="inbox-by" aria-label="Who said it" placeholder="Who said it? (optional)" value={attribution} onChange={(event) => setAttribution(event.target.value)} /> : null}
        </div>
      ) : null}
      {guess ? (
        <>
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
            onKeyDown={(event) => { if (suggest.onKeyDown(event)) return; if (event.key === "Enter") { event.preventDefault(); if (link) void addLink(false); else void addText(); } }}
          />
          {suggest.list}
        </>
      ) : null}
      <div className="inbox-actions">
        <button type="button" className="quiet" onClick={() => { setText(""); setOpen(false); setPeek(null); setKind(null); setNote(""); setAttribution(""); }}>Cancel</button>
        {link ? (
          <>
            {peek?.data?.readable ? <button type="button" className="inbox-secondary" data-testid="inbox-article" disabled={Boolean(busy)} onClick={() => void addLink(true)}>{busy === "article" ? "Saving…" : "Save as article"}</button> : null}
            <button type="button" className="inbox-primary" data-testid="inbox-add" disabled={Boolean(busy) || peek?.state === "loading"} onClick={() => void addLink(false)}>Keep link</button>
          </>
        ) : (
          <button type="button" className="inbox-primary" data-testid="inbox-add" disabled={!guess || Boolean(busy)} onClick={() => void addText()}>{chosen === "quote" ? "Keep quote" : "Keep idea"}</button>
        )}
      </div>
    </div>
  );
}
