import { useState } from "react";
import { QuestionsSheet, useQuestions } from "./QuestionsSheet";
import { saveQuestionToVault } from "./queue";
import { SpeechBubbleIcon } from "../shell/icons";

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
          <span className="qb-icon" aria-hidden="true"><SpeechBubbleIcon /></span>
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
