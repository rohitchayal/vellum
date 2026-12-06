import { parseBuffer } from "../session";
import { colorFromBlob, hashColor, isCloth } from "../spine/color";
import { getBookRaw, listBooks, patchBook, putBook, sha256, type BookRecord } from "../storage/db";
import { sameWork } from "../../shared/books";
import { saveBytes } from "../storage/files";

/** Colours from the cover (as the shelf shows a book), else from the title. */
async function colorsFor(title: string, cover?: { mime: string; bytes: Uint8Array }) {
  let colors = hashColor(title);
  if (cover) {
    const sampled = await colorFromBlob(new Blob([bytesOf(cover.bytes)], { type: cover.mime }));
    if (sampled && isCloth(sampled.color)) colors = sampled;
  }
  return colors;
}

export async function importBook(file: File): Promise<BookRecord> {
  const buffer = await file.arrayBuffer();
  const id = await sha256(buffer);
  const existing = await getBookRaw(id);
  if (existing && !existing.deleted) return existing;
  const books = await listBooks();
  // The same file already filled in a "no file yet" book: that is the book.
  const same = books.find((book) => book.sha === id && !book.noFile);
  if (same) return same;
  const parsed = await parseBuffer(buffer);
  // A book that matches one waiting for its file (same title and author) is filled in, not added twice.
  const waiting = books.find((book) => book.noFile && sameWork(book, parsed));
  if (waiting) return fillIn(waiting, buffer, id, parsed);
  const colors = await colorsFor(parsed.title, parsed.cover);
  if (parsed.cover) await saveBytes(id, "cover", bytesOf(parsed.cover.bytes));
  await saveBytes(id, "book.epub", buffer);
  const record: BookRecord = {
    id,
    title: parsed.title,
    author: parsed.author,
    addedAt: Date.now(),
    wordCount: parsed.wordCount,
    color: colors.color,
    ink: colors.ink,
    progress: 0,
    spine: parsed.spine,
    toc: parsed.toc,
    coverMime: parsed.cover?.mime,
  };
  await putBook(record);
  return record;
}

/** Put an EPUB's file into a book that has none yet. The book keeps its id, so nothing attached to it is lost. */
async function fillIn(book: BookRecord, buffer: ArrayBuffer, sha: string, parsed: Awaited<ReturnType<typeof parseBuffer>>): Promise<BookRecord> {
  if (parsed.cover) await saveBytes(book.id, "cover", bytesOf(parsed.cover.bytes));
  await saveBytes(book.id, "book.epub", buffer);
  const colors = parsed.cover ? await colorsFor(parsed.title, parsed.cover) : { color: book.color, ink: book.ink };
  const next = await patchBook(book.id, {
    wordCount: parsed.wordCount,
    spine: parsed.spine,
    toc: parsed.toc,
    coverMime: parsed.cover?.mime || book.coverMime,
    color: colors.color,
    ink: colors.ink,
    noFile: undefined,
    sha,
  });
  return next || book;
}

/** "Add the EPUB" on a book with no file yet: whatever EPUB is chosen becomes that book. */
export async function attachEpub(book: BookRecord, file: File): Promise<BookRecord> {
  if (!/\.epub$/i.test(file.name) && !/epub/i.test(file.type)) throw new Error("Choose an EPUB file (it ends in .epub).");
  const buffer = await file.arrayBuffer();
  const sha = await sha256(buffer);
  const parsed = await parseBuffer(buffer);
  return fillIn(book, buffer, sha, parsed);
}

function bytesOf(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
