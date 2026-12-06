/** Title, author and page count of a PDF: read from the bytes (server) or from pdf.js (device), and tidied. */

/** A readable name from a file name: "Deep_Work-cal-newport (1).pdf" → "Deep Work cal newport". */
export function titleFromFilename(filename: string): string {
  const base = (filename || "").split(/[\\/]/).pop() || "";
  const name = base.replace(/\.pdf$/i, "").replace(/\s*\(\d+\)$/, "").replace(/[_]+/g, " ").replace(/\s{2,}/g, " ").trim();
  return name || "Untitled PDF";
}

const JUNK_TITLE = /^(untitled|title|document\d*|microsoft word|slide \d+|powerpoint presentation|\s*)$/i;

/**
 * The title a PDF carries, if it is a real one. Word and LaTeX exports often put the file name
 * ("Microsoft Word - report.docx", "main.tex") or nothing useful there: then the file name wins.
 */
export function cleanPdfTitle(raw: string | undefined, filename: string): string {
  let title = (raw || "").replace(/[\u0000-\u001f]/g, " ").replace(/\s{2,}/g, " ").trim();
  title = title.replace(/^Microsoft (Word|PowerPoint|Excel) - /i, "").trim();
  if (/\.(docx?|pptx?|xlsx?|tex|indd|pages|key|rtf|txt|pdf|dvi)$/i.test(title)) title = "";
  if (JUNK_TITLE.test(title) || title.length < 2 || title.length > 300) title = "";
  return title || titleFromFilename(filename);
}

export function cleanPdfAuthor(raw: string | undefined): string {
  const author = (raw || "").replace(/[\u0000-\u001f]/g, " ").replace(/\s{2,}/g, " ").trim();
  if (!author || author.length > 200 || /^(unknown|user|admin|owner|author|administrator)$/i.test(author)) return "";
  return author;
}

/** A PDF literal string body ("(...)") with its escapes, or a hex string ("<...>"), as text (PDFDocEncoding or UTF-16BE). */
function decodePdfString(raw: string, hex: boolean): string {
  let bytes: number[] = [];
  if (hex) {
    const clean = raw.replace(/[^0-9a-f]/gi, "");
    for (let i = 0; i < clean.length; i += 2) bytes.push(parseInt(clean.slice(i, i + 2).padEnd(2, "0"), 16));
  } else {
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch !== "\\") { bytes.push(raw.charCodeAt(i) & 0xff); continue; }
      const next = raw[++i];
      if (next === undefined) break;
      const map: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 };
      if (next in map) bytes.push(map[next]);
      else if (/[0-7]/.test(next)) {
        let oct = next;
        while (oct.length < 3 && /[0-7]/.test(raw[i + 1] || "")) oct += raw[++i];
        bytes.push(parseInt(oct, 8) & 0xff);
      } else if (next === "\r" || next === "\n") {
        if (next === "\r" && raw[i + 1] === "\n") i++;
      } else bytes.push(next.charCodeAt(0) & 0xff);
    }
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    return out;
  }
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bytes = bytes.slice(3);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return String.fromCharCode(...bytes);
  }
}

function readString(text: string, key: string): string | undefined {
  const at = new RegExp(`/${key}\\s*([(<])`, "g");
  let match: RegExpExecArray | null;
  while ((match = at.exec(text))) {
    const start = match.index + match[0].length;
    if (match[1] === "<") {
      const end = text.indexOf(">", start);
      if (end < 0 || text[start] === "<") continue;
      const value = decodePdfString(text.slice(start, end), true).trim();
      if (value) return value;
      continue;
    }
    // Balanced parentheses, skipping escaped ones.
    let depth = 1;
    let i = start;
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === "\\") { i++; continue; }
      if (text[i] === "(") depth++;
      else if (text[i] === ")") depth--;
    }
    if (depth) continue;
    const value = decodePdfString(text.slice(start, i - 1), false).trim();
    if (value) return value;
  }
  return undefined;
}

function xmp(text: string, tag: string): string | undefined {
  const block = new RegExp(`<${tag}[^>]*>([\\s\\S]{0,4000}?)</${tag}>`).exec(text);
  if (!block) return undefined;
  const li = /<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/.exec(block[1]);
  const value = (li ? li[1] : block[1]).replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim();
  if (!value) return undefined;
  try { return decodeURIComponent(escape(value)); } catch { return value; }
}

/**
 * Title, author and page count read straight from the bytes, without a PDF engine. Works when the Info
 * dictionary or XMP packet is stored uncompressed (most files); anything missing is filled in by pdf.js
 * the first time the book is opened on a device.
 */
export function pdfInfo(bytes: Uint8Array): { title?: string; author?: string; pages?: number } {
  // Big files: metadata lives near the start (XMP, linearized) or the end (Info, xref); the middle is page content.
  const span = 12 * 1024 * 1024;
  const text = bytes.length <= span * 2
    ? new TextDecoder("latin1").decode(bytes)
    : new TextDecoder("latin1").decode(bytes.subarray(0, span)) + "\n" + new TextDecoder("latin1").decode(bytes.subarray(bytes.length - span));
  const title = xmp(text, "dc:title") || readString(text, "Title");
  const author = xmp(text, "dc:creator") || readString(text, "Author");
  let pages = 0;
  const counts = /\/Type\s*\/Pages\b(?:(?!endobj)[^]){0,60000}?\/Count\s+(\d+)|\/Count\s+(\d+)(?:(?!endobj)[^]){0,60000}?\/Type\s*\/Pages\b/g;
  let match: RegExpExecArray | null;
  while ((match = counts.exec(text))) pages = Math.max(pages, Number(match[1] || match[2]) || 0);
  return { title, author, pages: pages || undefined };
}
