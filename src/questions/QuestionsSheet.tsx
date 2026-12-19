import { useEffect, useRef, useState } from "react";
import { Sheet, SheetHeader, closeIcon } from "../shell/sheet";
import { deleteQuestion, listQuestions } from "../storage/db";
import type { AiQuestion, FollowUp } from "../../shared/questions";
import { askFollowUp } from "./queue";

/** Live list of AI questions (all books, or one), refreshed when anything changes. */
export function useQuestions(itemId?: string): AiQuestion[] {
  const [rows, setRows] = useState<AiQuestion[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => void listQuestions().then((all) => { if (alive) setRows(itemId ? all.filter((q) => q.itemId === itemId) : all); }).catch(() => undefined);
    load();
    window.addEventListener("vellum:questions", load);
    window.addEventListener("vellum:synced", load);
    return () => { alive = false; window.removeEventListener("vellum:questions", load); window.removeEventListener("vellum:synced", load); };
  }, [itemId]);
  return rows;
}

const sourceLabel = (q: AiQuestion) => [q.itemTitle, q.chapterTitle?.split(" stripe.press")[0]].filter(Boolean).join(" · ");

function FollowUpTurn({ turn }: { turn: FollowUp }) {
  return (
    <div className="question-followup" data-testid="question-followup" data-status={turn.status}>
      <p className="question-q typed">“{turn.q}”</p>
      {turn.status === "answered" ? <p className="question-a">{turn.a}</p>
        : turn.status === "error" ? <p className="question-wait">{turn.a || "Could not answer."}</p>
        : <p className="question-wait">{turn.status === "answering" ? "Thinking…" : "Queued · will answer when online"}</p>}
    </div>
  );
}

/** One question card, with its follow-up thread and the Follow up composer (answered cards only). */
function QuestionCard({ q, itemId, onSave, onToast }: { q: AiQuestion; itemId?: string; onSave: (q: AiQuestion) => Promise<boolean>; onToast: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    const el = input.current;
    el?.focus({ preventScroll: true });
    // Keep the composer above the keyboard once it has resized the viewport.
    const t = window.setTimeout(() => el?.scrollIntoView({ block: "nearest" }), 350);
    return () => window.clearTimeout(t);
  }, [open]);
  const submit = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    const result = await askFollowUp(q.id, text);
    if (result === "offline") onToast("Queued · will answer when online");
  };
  const answered = q.status === "answered";
  return (
    <article className="question-card" data-testid="question-card" data-status={q.status}>
      <blockquote className="question-quote">{q.passage}</blockquote>
      <p className={"question-q" + (q.action === "ask" ? " typed" : "")}>{q.action === "ask" ? "“" + q.question + "”" : q.question}</p>
      {answered ? <p className="question-a">{q.answer}</p>
        : q.status === "error" ? <p className="question-wait">{q.answer || "Could not answer."}</p>
        : <p className="question-wait">{q.status === "answering" ? "Answering…" : "Waiting for connection…"}</p>}
      {(q.followUps || []).map((turn) => <FollowUpTurn key={turn.at} turn={turn} />)}
      {answered && open ? (
        <form className="question-followup-form" data-testid="question-followup-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          <input
            ref={input}
            type="text"
            value={draft}
            maxLength={500}
            enterKeyHint="send"
            placeholder="Ask a follow-up…"
            aria-label="Ask a follow-up"
            data-testid="question-followup-input"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); setDraft(""); } }}
          />
          <button type="submit" className="question-followup-ask" data-testid="question-followup-ask" disabled={!draft.trim()}>Ask</button>
        </form>
      ) : null}
      <div className="question-acts">
        {answered ? <button type="button" className="question-save" data-testid="question-save" onClick={() => void onSave(q).then((ok) => { if (ok) return deleteQuestion(q.id); })}>Save to Vault</button> : null}
        {answered ? (
          <button type="button" className={"question-followup-btn" + (open ? " on" : "")} data-testid="question-followup-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>Follow up</button>
        ) : null}
        <button type="button" className="question-dismiss" data-testid="question-dismiss" onClick={() => void deleteQuestion(q.id)}>Dismiss</button>
        <span className="question-src">{itemId ? (q.chapterTitle || "").split(" stripe.press")[0] : sourceLabel(q)}</span>
      </div>
    </article>
  );
}

/** A small toast inside the sheet ("Queued · will answer when online"). */
function useSheetToast(): [string, (text: string) => void] {
  const [toast, setToast] = useState("");
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(""), 2600);
    return () => window.clearTimeout(t);
  }, [toast]);
  return [toast, setToast];
}

export function QuestionsSheet({ itemId, title, onClose, onSave }: {
  /** One book/article, or undefined for every book and article. */
  itemId?: string;
  title?: string;
  onClose: () => void;
  /** Save to Vault: makes the Vault highlight. Resolves false if it could not be saved. */
  onSave: (q: AiQuestion) => Promise<boolean>;
}) {
  const rows = useQuestions(itemId);
  const [toast, showToast] = useSheetToast();
  const answered = rows.filter((q) => q.status === "answered").length;
  const waiting = rows.length - answered;
  const sub = [answered ? answered + " answered" : "", waiting ? waiting + " waiting" : "", itemId ? title : ""].filter(Boolean).join(" · ") || "Nothing waiting";
  return (
    <Sheet onClose={onClose} label="Questions" testId="questions-sheet" className="questions-sheet">
      <SheetHeader title="Questions" sub={sub}>
        <button type="button" className="vsheet-round" aria-label="Close" data-testid="questions-close" onClick={onClose}>{closeIcon}</button>
      </SheetHeader>
      <div className="questions-list">
        {rows.length ? null : <p className="questions-empty">No questions here. Ask about a passage while offline and it waits here until it is answered.</p>}
        {rows.map((q) => <QuestionCard key={q.id} q={q} itemId={itemId} onSave={onSave} onToast={showToast} />)}
      </div>
      {toast ? <div className="questions-toast" role="status" data-testid="questions-toast">{toast}</div> : null}
    </Sheet>
  );
}

/** The question cards of one book/article (or all), for use inside the Ask drawer. */
export function QuestionCards({ rows, itemId, onSave }: { rows: AiQuestion[]; itemId?: string; onSave: (q: AiQuestion) => Promise<boolean> }) {
  const [toast, showToast] = useSheetToast();
  return (
    <>
      {rows.map((q) => <QuestionCard key={q.id} q={q} itemId={itemId} onSave={onSave} onToast={showToast} />)}
      {toast ? <div className="questions-toast" role="status" data-testid="questions-toast">{toast}</div> : null}
    </>
  );
}
