import { parseBuffer } from "../session";
import { colorFromBlob, hashColor, isCloth } from "../spine/color";
import { getBookRaw, putBook, sha256, type BookRecord } from "../storage/db";
import { saveBytes } from "../storage/files";

export async function importBook(file: File): Promise<BookRecord> {
  const buffer = await file.arrayBuffer();
  const id = await sha256(buffer);
  const existing = await getBookRaw(id);
  if (existing && !existing.deleted) return existing;
  const parsed = await parseBuffer(buffer);
  let colors = hashColor(parsed.title);
  if (parsed.cover) {
    const blob = new Blob([bytesOf(parsed.cover.bytes)], { type: parsed.cover.mime });
    const sampled = await colorFromBlob(blob);
    if (sampled && isCloth(sampled.color)) colors = sampled;
    await saveBytes(id, "cover", bytesOf(parsed.cover.bytes));
  }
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

function bytesOf(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
