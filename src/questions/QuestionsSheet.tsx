import { useEffect, useState } from "react";
import { Sheet, SheetHeader, closeIcon } from "../shell/sheet";
import { deleteQuestion, listQuestions } from "../storage/db";
import type { AiQuestion } from "../../shared/questions";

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

export function QuestionsSheet({ itemId, title, onClose, onSave }: {
  /** One book/article, or undefined for every book and article. */
  itemId?: string;
  title?: string;
  onClose: () => void;
  /** Save to Vault: makes the Vault highlight. Resolves false if it could not be saved. */
  onSave: (q: AiQuestion) => Promise<boolean>;
}) {
  const rows = useQuestions(itemId);
  const answered = rows.filter((q) => q.status === "answered").length;
  const waiting = rows.length - answered;
  const sub = [answered ? `${answered} answered` : "", waiting ? `${waiting} waiting` : "", itemId ? title : ""].filter(Boolean).join(" · ") || "Nothing waiting";
  return (
    <Sheet onClose={onClose} label="Questions" testId="questions-sheet" className="questions-sheet">
      <SheetHeader title="Questions" sub={sub}>
        <button type="button" className="vsheet-round" aria-label="Close" data-testid="questions-close" onClick={onClose}>{closeIcon}</button>
      </SheetHeader>
      <div className="questions-list">
        {rows.length ? null : <p className="questions-empty">No questions here. Ask about a passage while offline and it waits here until it is answered.</p>}
        {rows.map((q) => (
          <article className="question-card" key={q.id} data-testid="question-card" data-status={q.status}>
            <blockquote className="question-quote">{q.passage}</blockquote>
            <p className={`question-q${q.action === "ask" ? " typed" : ""}`}>{q.action === "ask" ? `“${q.question}”` : q.question}</p>
            {q.status === "answered" ? <p className="question-a">{q.answer}</p>
              : q.status === "error" ? <p className="question-wait">{q.answer || "Could not answer."}</p>
              : <p className="question-wait">{q.status === "answering" ? "Answering…" : "Waiting for connection…"}</p>}
            <div className="question-acts">
              {q.status === "answered" ? <button type="button" className="question-save" data-testid="question-save" onClick={() => void onSave(q).then((ok) => { if (ok) return deleteQuestion(q.id); })}>Save to Vault</button> : null}
              <button type="button" className="question-dismiss" data-testid="question-dismiss" onClick={() => void deleteQuestion(q.id)}>Dismiss</button>
              <span className="question-src">{itemId ? (q.chapterTitle || "").split(" stripe.press")[0] : sourceLabel(q)}</span>
            </div>
          </article>
        ))}
      </div>
    </Sheet>
  );
}

/** The question cards of one book/article (or all), for use inside the Ask drawer. */
export function QuestionCards({ rows, itemId, onSave }: { rows: AiQuestion[]; itemId?: string; onSave: (q: AiQuestion) => Promise<boolean> }) {
  return (
    <>
      {rows.map((q) => (
        <article className="question-card" key={q.id} data-testid="question-card" data-status={q.status}>
          <blockquote className="question-quote">{q.passage}</blockquote>
          <p className={`question-q${q.action === "ask" ? " typed" : ""}`}>{q.action === "ask" ? `“${q.question}”` : q.question}</p>
          {q.status === "answered" ? <p className="question-a">{q.answer}</p>
            : q.status === "error" ? <p className="question-wait">{q.answer || "Could not answer."}</p>
            : <p className="question-wait">{q.status === "answering" ? "Answering…" : "Waiting for connection…"}</p>}
          <div className="question-acts">
            {q.status === "answered" ? <button type="button" className="question-save" data-testid="question-save" onClick={() => void onSave(q).then((ok) => { if (ok) return deleteQuestion(q.id); })}>Save to Vault</button> : null}
            <button type="button" className="question-dismiss" data-testid="question-dismiss" onClick={() => void deleteQuestion(q.id)}>Dismiss</button>
            <span className="question-src">{itemId ? (q.chapterTitle || "").split(" stripe.press")[0] : sourceLabel(q)}</span>
          </div>
        </article>
      ))}
    </>
  );
}
