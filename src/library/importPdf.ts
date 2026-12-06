import { colorFromBlob, hashColor, isCloth } from "../spine/color";
import { getBookRaw, patchBook, putBook, type BookRecord } from "../storage/db";
import { loadBytes, saveBytes } from "../storage/files";
import { PDF_FILE, isPdfBytes, pdfIdFromDigest } from "../../shared/pdfDoc";
import { cleanPdfAuthor, cleanPdfTitle } from "../../shared/pdfMeta";

async function digestHex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

/**
 * Add a PDF to the Library: the file is kept on this device and queued for the cloud, like an EPUB. pdf.js is
 * loaded here (not before) to read the title and page count and draw page 1 as the cover.
 */
export async function importPdf(file: File): Promise<BookRecord> {
  const buffer = await file.arrayBuffer();
  if (!isPdfBytes(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 1024)))) throw new Error(`“${file.name}” isn't a PDF.`);
  const id = pdfIdFromDigest(await digestHex(buffer));
  const existing = await getBookRaw(id);
  if (existing && !existing.deleted) return existing;
  const { openPdf, readMeta, renderCover } = await import("../pdf/pdfjs");
  const doc = await openPdf(buffer);
  try {
    const meta = await readMeta(doc);
    const title = cleanPdfTitle(meta.title, file.name);
    let colors = hashColor(title);
    let coverMime: string | undefined;
    const cover = await renderCover(doc).catch(() => null);
    if (cover) {
      const sampled = await colorFromBlob(cover).catch(() => null);
      if (sampled && isCloth(sampled.color)) colors = sampled;
      await saveBytes(id, "cover", await cover.arrayBuffer());
      coverMime = "image/jpeg";
    }
    await saveBytes(id, PDF_FILE, buffer);
    const record: BookRecord = {
      id,
      title,
      author: cleanPdfAuthor(meta.author),
      addedAt: Date.now(),
      wordCount: 0,
      color: colors.color,
      ink: colors.ink,
      progress: 0,
      spine: [{ href: PDF_FILE, title, chars: 0 }],
      toc: [],
      coverMime,
      kind: "pdf",
      pages: meta.pages,
      fileSize: buffer.byteLength,
      fileName: file.name.slice(0, 200),
      metaFrom: "device",
    };
    await putBook(existing ? { ...record, deleted: false } : record);
    return record;
  } finally {
    void doc.loadingTask.destroy();
  }
}

/**
 * A PDF that arrived from the Share sheet has no cover yet and maybe no page count: the first device that has
 * pdf.js and the file fills both in (and fixes a title taken from the file name if the PDF has a real one).
 * Everyone else gets the result through sync.
 */
export async function completePdf(book: BookRecord, doc?: import("pdfjs-dist").PDFDocumentProxy): Promise<BookRecord | undefined> {
  if (book.kind !== "pdf" || book.deleted) return undefined;
  if (book.coverMime && book.pages && book.metaFrom !== "server") return undefined;
  const { openPdf, readMeta, renderCover } = await import("../pdf/pdfjs");
  let own = false;
  if (!doc) {
    const bytes = await loadBytes(book.id, PDF_FILE);
    if (!bytes) return undefined;
    doc = await openPdf(bytes);
    own = true;
  }
  try {
    const patch: Partial<BookRecord> = {};
    if (!book.pages || book.pages !== doc.numPages) patch.pages = doc.numPages;
    if (book.metaFrom === "server") {
      const meta = await readMeta(doc);
      const title = cleanPdfTitle(meta.title, book.fileName || "");
      const author = cleanPdfAuthor(meta.author);
      if (title && title !== book.title && book.title === cleanPdfTitle(undefined, book.fileName || "")) { patch.title = title; patch.spine = [{ href: PDF_FILE, title, chars: 0 }]; }
      if (author && !book.author) patch.author = author;
      patch.metaFrom = "device";
    }
    if (!book.coverMime) {
      const cover = await renderCover(doc).catch(() => null);
      if (cover) {
        await saveBytes(book.id, "cover", await cover.arrayBuffer());
        patch.coverMime = "image/jpeg";
        const sampled = await colorFromBlob(cover).catch(() => null);
        if (sampled && isCloth(sampled.color)) { patch.color = sampled.color; patch.ink = sampled.ink; }
      }
    }
    if (!Object.keys(patch).length) return undefined;
    return await patchBook(book.id, patch);
  } finally {
    if (own) void doc.loadingTask.destroy();
  }
}
