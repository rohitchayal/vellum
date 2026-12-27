import { useState } from "react";
import { QuestionsSheet, useQuestions } from "./QuestionsSheet";
import { saveQuestionToVault } from "./queue";
import { SpeechBubbleIcon } from "../shell/icons";

/** Inbox: a slim banner while answered or queued questions wait in the queue. */
export function QuestionsBanner() {
  const rows = useQuestions();
  const [open, setOpen] = useState(false);
  const answered = rows.filter((q) => q.status === "answered");
  const waiting = rows.filter((q) => q.status === "queued" || q.status === "answering");
  const active = [...answered, ...waiting];
  if (!active.length && !open) return null;
  const titles = [...new Set(active.map((q) => q.itemTitle).filter(Boolean))];
  const label =
    answered.length && waiting.length
      ? `${answered.length} answered · ${waiting.length} waiting`
      : answered.length
        ? (answered.length === 1 ? "1 answered question ready" : `${answered.length} answered questions ready`)
        : (waiting.length === 1 ? "1 question waiting" : `${waiting.length} questions waiting`);
  return (
    <>
      {active.length ? (
        <button type="button" className="questions-banner" data-testid="questions-banner" onClick={() => setOpen(true)}>
          <span className="qb-icon" aria-hidden="true"><SpeechBubbleIcon /></span>
          <span className="qb-text">
            <span className="qb-title">{label}</span>
            <span className="qb-sub">{titles.join(" · ")}</span>
          </span>
          <span className="qb-chev" aria-hidden="true">›</span>
        </button>
      ) : null}
      {open ? <QuestionsSheet onClose={() => setOpen(false)} onSave={saveQuestionToVault} /> : null}
    </>
  );
}
