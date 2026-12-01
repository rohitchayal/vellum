import { openDB, type DBSchema, type IDBPDatabase } from "idb";

export type Locator = { spineIndex: number; charOffset: number; chapterTitle: string };

export type BookRecord = {
  id: string;
  title: string;
  author: string;
  addedAt: number;
  wordCount: number;
  color: string;
  ink: string;
  progress: number;
  locator?: Locator;
  spine: { href: string; title: string; chars: number }[];
  toc: { title: string; href: string; spineIndex: number }[];
  coverMime?: string;
};

export type Highlight = {
  id: string;
  bookId: string;
  spineIndex: number;
  start: number;
  end: number;
  text: string;
  chapterTitle: string;
  createdAt: number;
};

export type Settings = { theme: "light" | "sepia" | "dark"; fontSize: number; view: "piles" | "covers" };

interface Schema extends DBSchema {
  books: { key: string; value: BookRecord };
  highlights: { key: string; value: Highlight; indexes: { bookId: string } };
  blobs: { key: string; value: ArrayBuffer };
  kv: { key: string; value: Settings };
}

let dbPromise: Promise<IDBPDatabase<Schema>> | null = null;

function db() {
  if (!dbPromise) {
    dbPromise = openDB<Schema>("vellum", 1, {
      upgrade(database) {
        database.createObjectStore("books");
        const highlights = database.createObjectStore("highlights");
        highlights.createIndex("bookId", "bookId");
        database.createObjectStore("blobs");
        database.createObjectStore("kv");
      },
    });
  }
  return dbPromise;
}

export async function listBooks(): Promise<BookRecord[]> {
  const all = await (await db()).getAll("books");
  return all.sort((a, b) => b.addedAt - a.addedAt);
}

export async function getBook(id: string): Promise<BookRecord | undefined> {
  return (await db()).get("books", id);
}

export async function putBook(book: BookRecord): Promise<void> {
  await (await db()).put("books", book, book.id);
}

export async function putBlob(key: string, data: ArrayBuffer): Promise<void> {
  await (await db()).put("blobs", data, key);
}

export async function getBlob(key: string): Promise<ArrayBuffer | undefined> {
  return (await db()).get("blobs", key);
}

export async function listHighlights(bookId: string): Promise<Highlight[]> {
  const rows = await (await db()).getAllFromIndex("highlights", "bookId", bookId);
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}

export async function putHighlight(highlight: Highlight): Promise<void> {
  await (await db()).put("highlights", highlight, highlight.id);
}

export async function getSettings(): Promise<Settings> {
  return (await (await db()).get("kv", "settings")) || { theme: "light", fontSize: 20, view: "piles" };
}

export async function putSettings(settings: Settings): Promise<void> {
  await (await db()).put("kv", settings, "settings");
}

export async function sha256(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 20);
}
