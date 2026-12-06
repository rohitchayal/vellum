/**
 * PDF books: the parts both the server (Share-sheet import) and the app (file picker) need, without pdf.js.
 * The id is the file's SHA-256, prefixed "p-", so the same PDF added on any device (or shared twice) is one book.
 */

export const PDF_FILE = "book.pdf";
export const pdfIdFromDigest = (hex: string) => `p-${hex.slice(0, 20)}`;

/** "%PDF-" within the first KB (some files have junk before the header, which readers accept). */
export function isPdfBytes(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 1024);
  for (let i = 0; i + 4 < head.length; i++) {
    if (head[i] === 0x25 && head[i + 1] === 0x50 && head[i + 2] === 0x44 && head[i + 3] === 0x46 && head[i + 4] === 0x2d) return true;
  }
  return false;
}
