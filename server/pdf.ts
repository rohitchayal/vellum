import { createHash } from "node:crypto";
import { hashColor } from "../src/spine/color";
import { PDF_FILE, isPdfBytes, pdfIdFromDigest } from "../shared/pdfDoc";
import { cleanPdfAuthor, cleanPdfTitle, pdfInfo } from "../shared/pdfMeta";
import type { Fields } from "../shared/sync";
import { MAX_FILE_BYTES, StoreError, type Store } from "./store";
import { pdfImporter } from "./books";

export { isPdfBytes };

export type PdfImport = { id: string; title: string; author: string; existed: boolean; pages?: number };

/**
 * Put a PDF into the Library from the server side (Share sheet, email): the file goes into the file store and the
 * book record is written like a synced edit, so every device pulls it. The same bytes always make the same id
 * (the app's file picker uses the same rule), so sharing a PDF twice keeps one book, and a removed one comes back.
 * Title/author/pages come from the file when they are stored plainly; the first device to open it fills in the
 * rest (and draws the cover from page 1).
 */
export function importPdfBook(store: Store, bytes: Uint8Array, filename = "", now = Date.now()): PdfImport {
  if (!isPdfBytes(bytes)) throw new StoreError("That file is not a PDF.", 415);
  if (bytes.byteLength > MAX_FILE_BYTES) throw new StoreError("That PDF is too large (200 MB at most).", 413);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const id = pdfIdFromDigest(digest);
  const row = store.db.prepare("SELECT f FROM records WHERE kind = 'book' AND id = ?").get(id) as { f: string } | undefined;
  const have = row ? (JSON.parse(row.f) as Fields) : null;
  if (have && have.deleted?.[0] !== true && store.fileInfo(id, PDF_FILE)) {
    return { id, title: String(have.title?.[0] || titleOf(bytes, filename)), author: String(have.author?.[0] || ""), existed: true, pages: (have.pages?.[0] as number) || undefined };
  }
  store.putFile(id, PDF_FILE, bytes);
  const info = safeInfo(bytes);
  const title = cleanPdfTitle(info.title, filename);
  const author = cleanPdfAuthor(info.author);
  const colors = hashColor(title);
  const record: Record<string, unknown> = {
    title,
    author,
    addedAt: now,
    wordCount: 0,
    color: colors.color,
    ink: colors.ink,
    progress: 0,
    spine: [{ href: PDF_FILE, title, chars: 0 }],
    toc: [],
    kind: "pdf",
    pages: info.pages,
    fileSize: bytes.byteLength,
    fileName: filename ? filename.split(/[\\/]/).pop()!.slice(0, 200) : undefined,
    // Read without pdf.js: the first device that opens it checks title, author and pages (and draws the cover).
    metaFrom: "server",
  };
  if (have) { record.deleted = false; record.deletedAt = null; }
  const f: Fields = {};
  for (const [name, value] of Object.entries(record)) if (value !== undefined) f[name] = [value, now];
  store.apply([{ kind: "book", id, f }], now);
  return { id, title, author, existed: false, pages: info.pages };
}

/** Share-sheet captures (server/capture.ts) hand PDFs to this, so they land in the Library instead of the Inbox. */
export function registerPdfImporter(): void {
  pdfImporter.current = (store, bytes, name, now) => importPdfBook(store, bytes, name, now);
}
registerPdfImporter();

function safeInfo(bytes: Uint8Array): ReturnType<typeof pdfInfo> {
  try { return pdfInfo(bytes); } catch { return {}; }
}

function titleOf(bytes: Uint8Array, filename: string): string {
  return cleanPdfTitle(safeInfo(bytes).title, filename);
}

/** Bytes that look like a PDF, whatever the sender called them (a Shortcut often sends application/octet-stream). */
export function sniffPdf(bytes: Uint8Array): boolean {
  return bytes.length > 0 && isPdfBytes(bytes);
}
