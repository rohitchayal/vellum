import { INBOX_ID, type VaultItem } from "./vault";

/** An AI question asked on a passage: queued while offline, answered when back online, synced like a highlight. */
export type QuestionAction = "explain" | "example" | "learn_more" | "who_is_this" | "ask" | "meaning" | "synonyms";
export type QuestionStatus = "queued" | "answering" | "answered" | "error";

/** A follow-up asked on an answered question card, answered with the earlier Q&A as context. */
export type FollowUp = {
  q: string;
  a?: string;
  status: QuestionStatus;
  at: number;
  answeredAt?: number;
};

export type AiQuestion = {
  id: string;
  /** The book or article it was asked in (the highlight's bookId). */
  itemId: string;
  itemTitle: string;
  itemAuthor?: string;
  sourceKind?: "book" | "article";
  url?: string;
  /** Where the passage is, exactly like a highlight, so the dotted underline and Save to Vault land on it. */
  spineIndex: number;
  start: number;
  end: number;
  chapterTitle?: string;
  href?: string;
  prefix?: string;
  suffix?: string;
  cfi?: string;
  passage: string;
  /** The reader's comment on the saved highlight this question was asked from, if any. */
  note?: string;
  action: QuestionAction;
  /** The chip label or the typed question, shown on the card. */
  question: string;
  /** What is sent to the AI (the "Who is this?" chip sends a longer instruction than its label). */
  prompt?: string;
  /** The companion intent, so the answer matches what the chip would have given online. */
  intent?: string;
  status: QuestionStatus;
  answer?: string;
  createdAt: number;
  answeredAt?: number;
  updatedAt?: number;
  deleted?: boolean;
  deletedAt?: number;
  /** Set when it came from a #question highlight. */
  migratedFrom?: string;
  /** Follow-up questions asked on this card, in order (synced with the question record). */
  followUps?: FollowUp[];
};

/** The conversation so far on a card (original question + answered follow-ups), as companion history. */
export function followUpHistory(q: AiQuestion, before: number): { q: string; a: string }[] {
  const first = { q: q.prompt || q.question, a: (q.answer || "").trim() };
  const earlier = (q.followUps || []).slice(0, before)
    .filter((f) => f.status === "answered" && (f.a || "").trim())
    .map((f) => ({ q: f.q, a: (f.a || "").trim() }));
  return [first, ...earlier].filter((turn) => turn.q && turn.a).slice(-6);
}


const TAG = /#question\b/gi;

export function hasQuestionTag(note: string | undefined): boolean {
  return Boolean(note && /#question\b/i.test(note));
}

/** The question in a #question note: the note without the tag. Empty means the default "Explain this". */
export function questionFromNote(note: string): string {
  return note.replace(TAG, " ").replace(/\s+/g, " ").trim() || "Explain this";
}

export const migratedId = (highlightId: string) => `migrated-q-${highlightId}`;

/** A queued question made from a #question highlight, keeping its exact location. */
export function questionFromHighlight(h: VaultItem, now = Date.now()): AiQuestion {
  const question = questionFromNote(h.note || "");
  return {
    id: migratedId(h.id),
    itemId: h.bookId,
    itemTitle: h.sourceTitle || "",
    itemAuthor: h.sourceAuthor,
    sourceKind: h.sourceKind === "article" ? "article" : "book",
    url: h.url,
    spineIndex: h.spineIndex,
    start: h.start,
    end: h.end,
    chapterTitle: h.chapterTitle,
    href: h.href,
    prefix: h.prefix,
    suffix: h.suffix,
    cfi: h.cfi,
    passage: h.text,
    action: question === "Explain this" ? "explain" : "ask",
    question,
    prompt: question === "Explain this" ? undefined : question,
    intent: question === "Explain this" ? "explain" : "freeform",
    status: "queued",
    createdAt: h.createdAt || now,
    updatedAt: now,
    migratedFrom: h.id,
  };
}

/** Highlights the migration moves into the queue: kept passages of a book or article whose note has #question. */
export function migratable(h: VaultItem): boolean {
  return !h.deleted && h.bookId !== INBOX_ID && !h.kind && hasQuestionTag(h.note);
}

export const liveQuestions = (rows: AiQuestion[]) => rows.filter((row) => !row.deleted);
