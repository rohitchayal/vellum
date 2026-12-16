import type { BookRecord } from "../storage/db";
import { shelfStage } from "../../shared/todo";

export type ReadStatus = "reading" | "unread" | "finished";

/** Where a book or article sits on the shelf: finished (at the end, or marked read), reading (started) or unread (new, or marked unread). */
export function bookStatus(book: Pick<BookRecord, "read" | "progress" | "kind">): ReadStatus {
  return shelfStage(book);
}

export const STATUS_LABEL: Record<ReadStatus | "watching", string> = { reading: "Reading", watching: "Watching", unread: "Unread", finished: "Finished" };
