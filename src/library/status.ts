import type { BookRecord } from "../storage/db";

export type ReadStatus = "reading" | "unread" | "finished";

/** Where a book sits on the shelf: finished (all the way, or marked read), reading (started) or unread (new, or marked unread). */
export function bookStatus(book: Pick<BookRecord, "read" | "progress">): ReadStatus {
  if (book.read === true) return "finished";
  if (book.read === false) return "unread";
  if (book.progress >= 0.99) return "finished";
  return book.progress > 0 ? "reading" : "unread";
}

export const STATUS_LABEL: Record<ReadStatus, string> = { reading: "Reading", unread: "Unread", finished: "Finished" };
