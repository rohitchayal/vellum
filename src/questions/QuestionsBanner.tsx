import { useState } from "react";
import { QuestionsSheet, useQuestions } from "./QuestionsSheet";
import { saveQuestionToVault } from "./queue";

/** Inbox: a slim banner while answered questions wait to be saved or dismissed. */
export function QuestionsBanner() {
  const rows = useQuestions();
  const [open, setOpen] = useState(false);
  const answered = rows.filter((q) => q.status === "answered");
  if (!answered.length && !open) return null;
  const titles = [...new Set(answered.map((q) => q.itemTitle).filter(Boolean))];
  return (
    <>
      {answered.length ? (
        <button type="button" className="questions-banner" data-testid="questions-banner" onClick={() => setOpen(true)}>
          <span className="qb-icon" aria-hidden="true"><svg viewBox="0 0 22 22"><path d="M4.5 5.5h13a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H10l-4 3v-3H4.5A1.5 1.5 0 0 1 3 14V7a1.5 1.5 0 0 1 1.5-1.5z" /></svg></span>
          <span className="qb-text">
            <span className="qb-title">{answered.length === 1 ? "1 answered question ready" : `${answered.length} answered questions ready`}</span>
            <span className="qb-sub">{titles.join(" · ")}</span>
          </span>
          <span className="qb-chev" aria-hidden="true">›</span>
        </button>
      ) : null}
      {open ? <QuestionsSheet onClose={() => setOpen(false)} onSave={saveQuestionToVault} /> : null}
    </>
  );
}
