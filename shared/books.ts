/** Telling books apart and spotting what Apple Books shares. Pure, so the server and the app agree. */

export const norm = (text: string): string =>
  text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();

/** "Still Born: A Novel" and "Still Born" are the same title. */
const mainTitle = (title: string) => norm(title.split(/\s[:\-–—]\s|:\s/)[0] || title).replace(/^(the|a|an) /, "");

const PARTICLES = new Set(["de", "del", "della", "di", "da", "van", "von", "der", "den", "la", "le", "bin", "ibn", "al", "el", "dos", "das", "du", "st", "mac", "mc"]);

/** The people in an author line ("Guadalupe Nettel, Rosalind Harvey", "A & B", "A and B"), in order. */
export function authorNames(line: string): string[] {
  return line.split(/\s*(?:,|;|&|\band\b|\bwith\b|\btranslated by\b|\bedited by\b|\bby\b)\s*/i).map((name) => name.trim()).filter(Boolean);
}

/** Last names (lower-case, no accents) of everyone in an author line. */
export function surnames(line: string): Set<string> {
  const out = new Set<string>();
  for (const name of authorNames(line)) {
    const words = norm(name).split(" ").filter(Boolean);
    const last = words[words.length - 1];
    if (last && last.length > 1) out.add(last);
  }
  return out;
}

export const sharesAuthor = (a: string, b: string): boolean => {
  const left = surnames(a);
  for (const name of surnames(b)) if (left.has(name)) return true;
  return false;
};

/** Are these two the same work? Same title (ignoring a subtitle) and a shared author (or one side has none). */
export function sameWork(a: { title: string; author: string }, b: { title: string; author: string }): boolean {
  const ta = mainTitle(a.title), tb = mainTitle(b.title);
  if (!ta || ta !== tb) return false;
  const unknown = (author: string) => !norm(author) || norm(author) === "unknown";
  if (unknown(a.author) || unknown(b.author)) return ta.split(" ").length >= 2;
  return sharesAuthor(a.author, b.author);
}

const NAME_WORD = /^[\p{L}][\p{L}'’-]*\.?$/u;
function looksLikeName(name: string): boolean {
  const words = name.trim().split(/\s+/);
  if (words.length < 1 || words.length > 5) return false;
  let capital = false;
  for (const word of words) {
    if (!NAME_WORD.test(word)) return false;
    if (/\.$/.test(word) && word.replace(/\.$/, "").length > 3) return false;
    if (/^\p{Lu}/u.test(word)) capital = true;
    else if (!PARTICLES.has(word.toLowerCase().replace(/\.$/, ""))) return false;
  }
  return capital;
}

/**
 * What Apple Books shares for a book: the title on one line and the author names on the next, no file and no link
 * ("Still Born\nGuadalupe Nettel, Rosalind Harvey"). Only the shape: a real book is confirmed by a metadata lookup,
 * so a two-line thought that happens to look like this stays a note.
 */
export function bookShareShape(raw: string): { title: string; author: string } | null {
  const lines = raw.replace(/\r/g, "").split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length !== 2) return null;
  const [title, author] = lines as [string, string];
  if (title.length > 160 || author.length > 140) return null;
  if (/^["“«„'‘(\[]/.test(title) || /https?:\/\//i.test(raw) || /\d{4,}/.test(author)) return null;
  const names = author.split(/\s*(?:,|;|&|\band\b)\s*/i).filter(Boolean);
  if (!names.length || names.length > 8 || !names.every(looksLikeName)) return null;
  return { title, author };
}

/** Whether an address is an Apple Books page. */
export const isAppleBooksUrl = (raw: string): boolean => {
  try {
    const url = new URL(raw);
    return url.hostname === "books.apple.com" || (url.hostname === "itunes.apple.com" && /\/book\//.test(url.pathname));
  } catch {
    return false;
  }
};
