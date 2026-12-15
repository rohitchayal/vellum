/**
 * Photos of paper book pages: what the model saw (underlines, circled words, margin circles with arrows) becomes
 * one highlight per underline. Pure, for tests; the server and the review sheet both use it.
 *
 * Rules (Rohit, 14 Dec):
 *  - every separate continuous underline is its own highlight, never merged, even with the same word circled twice;
 *  - a word circled INSIDE an underline becomes a #tag in place in the sentence ("build better #habits");
 *  - a circle in the MARGIN with arrows from underlines tags each of those underlines, at the end of the highlight;
 *  - handwriting beside an underline that is not a tag circle is the highlight's comment.
 */

export type SeenUnderline = { id: string; text: string; circled: string[]; comment: string };
export type SeenMarginCircle = { word: string; underlineIds: string[] };
export type SeenLooseCircle = { word: string; nearestId: string };
export type SeenPage = { underlines: SeenUnderline[]; margin: SeenMarginCircle[]; loose: SeenLooseCircle[]; title: string; author: string; pageTitle?: string; pageText?: string; pageCircled?: string[] };

/** One highlight as the review list holds it. circled words are tagged in place; margin tags go at the end. */
export type PhotoHighlight = { text: string; circled: string[]; margin: string[]; comment: string };

/** "Mental Models", "#habits", "slow_reading" become "mental-models", "habits", "slow-reading" (like page names). */
export function normTag(raw: string): string {
  return String(raw ?? "")
    .normalize("NFC")
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

const str = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\r/g, "").replace(/\s+/g, " ").trim().slice(0, max) : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const unknown = (value: string) => (/^(unknown|n\/a|none|null)$/i.test(value) ? "" : value);
const rowOf = (entry: unknown) => (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;

/** The model's JSON (fenced or not) as what was seen on the page. Anything malformed is dropped, never thrown. */
export function parsePageMarks(raw: string): SeenPage {
  const cleaned = String(raw ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim();
  let data: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
  } catch {
    /* not JSON: nothing seen */
  }
  const seen = new Set<string>();
  const underlines: SeenUnderline[] = [];
  list(data.underlines).forEach((entry, index) => {
    const row = rowOf(entry);
    const text = str(row.text, 4000);
    if (!text) return;
    let id = str(row.id, 20) || "u" + (index + 1);
    if (seen.has(id)) id = id + "-" + (index + 1);
    seen.add(id);
    underlines.push({ id, text, circled: list(row.circled_words).map((word) => str(word, 80)).filter((word) => normTag(word)), comment: str(row.comment, 1000) });
  });
  const margin: SeenMarginCircle[] = list(data.margin_circles).flatMap((entry) => {
    const row = rowOf(entry);
    const word = str(row.word, 80);
    return normTag(word) ? [{ word, underlineIds: list(row.underline_ids).map((id) => str(id, 20)).filter(Boolean) }] : [];
  });
  const loose: SeenLooseCircle[] = list(data.loose_circles).flatMap((entry) => {
    const row = rowOf(entry);
    const word = str(row.word, 80);
    return normTag(word) ? [{ word, nearestId: str(row.nearest_underline_id, 20) }] : [];
  });
  // A handwritten notebook page (no underlines): keep its line breaks.
  const multi = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\r/g, "").split("\n").map((line) => line.replace(/[ \t]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, max) : "");
  return {
    underlines, margin, loose, title: unknown(str(data.title, 200)), author: unknown(str(data.author, 120)),
    pageTitle: unknown(str(data.page_title, 200)), pageText: multi(data.page_text, 20000),
    pageCircled: list(data.page_circled_words).map((word) => str(word, 80)).filter((word) => normTag(word)),
  };
}

function addUnique(tags: string[], word: string) {
  const key = normTag(word);
  if (key && !tags.some((tag) => normTag(tag) === key)) tags.push(word.replace(/^#+/, "").trim());
}

/**
 * One highlight per underline, in the order the model listed them (reading order), never merged. Margin circles tag
 * every underline their arrows reach; a circle with no usable arrow goes to its nearest underline, or to the only
 * underline on the page, or is skipped. Text is never invented: a tag only ever adds a word the model saw circled.
 */
export function highlightsFrom(page: SeenPage): PhotoHighlight[] {
  const out = page.underlines.map((u) => ({ id: u.id, h: { text: u.text, circled: [] as string[], margin: [] as string[], comment: u.comment } }));
  const byId = new Map(out.map((row) => [row.id, row.h]));
  page.underlines.forEach((u, index) => u.circled.forEach((word) => addUnique(out[index].h.circled, word)));
  const sole = out.length === 1 ? out[0].h : undefined;
  for (const circle of page.margin) {
    const targets = circle.underlineIds.map((id) => byId.get(id)).filter((h): h is PhotoHighlight => Boolean(h));
    const reached = targets.length ? targets : [sole].filter((h): h is PhotoHighlight => Boolean(h));
    for (const h of reached) addUnique(h.margin, circle.word);
  }
  for (const circle of page.loose) {
    const target = byId.get(circle.nearestId) || sole;
    if (target) addUnique(target.margin, circle.word);
  }
  return out.map((row) => row.h);
}

/** Every tag a highlight carries, normalised, once. */
export function tagsOfHighlight(h: PhotoHighlight): string[] {
  const tags: string[] = [];
  for (const word of [...h.circled, ...h.margin]) {
    const key = normTag(word);
    if (key && !tags.includes(key)) tags.push(key);
  }
  return tags;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Put "#tag" in place of the circled word's first plain occurrence; null when it is not found as whole words. */
function inline(text: string, word: string, tag: string): string | null {
  const pattern = new RegExp("(?<=^|\\s)" + word.split(/\s+/).map(escape).join("\\s+") + "(?![\\p{L}\\p{N}_-])", "iu");
  const hit = pattern.exec(text);
  if (!hit) return null;
  return text.slice(0, hit.index) + "#" + tag + text.slice(hit.index + hit[0].length);
}

/**
 * What is saved as the note's text: the underlined passage with circled words turned into #tags in place, then the
 * comment, then the margin tags at the end. A circled word that cannot be found in the passage is added at the end too.
 */
export function highlightBody(h: PhotoHighlight): string {
  let text = h.text.trim();
  const tail: string[] = [];
  const done = new Set<string>();
  for (const word of h.circled) {
    const tag = normTag(word);
    if (!tag || done.has(tag)) continue;
    done.add(tag);
    const next = inline(text, word, tag);
    if (next === null) tail.push(tag); else text = next;
  }
  for (const word of h.margin) {
    const tag = normTag(word);
    if (!tag || done.has(tag)) continue;
    done.add(tag);
    tail.push(tag);
  }
  return [text, h.comment.trim(), tail.map((tag) => "#" + tag).join(" ")].filter(Boolean).join("\n\n");
}

/** The reader dropped a tag in the review list: it stops being a tag (a word circled in place stays as plain text). */
export function withoutTag(h: PhotoHighlight, tag: string): PhotoHighlight {
  const key = normTag(tag);
  return { ...h, circled: h.circled.filter((word) => normTag(word) !== key), margin: h.margin.filter((word) => normTag(word) !== key) };
}

/** The reader added a tag in the review list: it goes at the end. */
export function withTag(h: PhotoHighlight, tag: string): PhotoHighlight {
  const key = normTag(tag);
  if (!key || tagsOfHighlight(h).includes(key)) return h;
  return { ...h, margin: [...h.margin, key] };
}

/**
 * A photographed page with NO underlines is a handwritten notebook page (Rohit, 15 Dec): the whole page is one note.
 * The title written at the top goes in the note's title spot; the rest is the body, line breaks kept. A circled word
 * becomes an inline #tag in place, a handwritten #word stays as it is, and margin circles go at the end.
 * null when the page has underlines or nothing readable.
 */
export function wholePageNote(page: SeenPage): { title: string; text: string } | null {
  if (page.underlines.length) return null;
  let body = (page.pageText || "").trim();
  let title = (page.pageTitle || "").trim();
  if (!body && title) { body = title; title = ""; }
  if (!body) return null;
  const done = new Set<string>();
  const tail: string[] = [];
  // A handwritten "#word" is already the tag.
  for (const m of body.matchAll(/(?<=^|\s)#([\p{L}\p{N}_-]+)/gu)) done.add(normTag(m[1]));
  for (const word of page.pageCircled || []) {
    const tag = normTag(word);
    if (!tag || done.has(tag)) continue;
    done.add(tag);
    const next = inline(body, word.replace(/^#+/, ""), tag);
    if (next === null) tail.push(tag); else body = next;
  }
  for (const circle of [...page.margin, ...page.loose.map((l) => ({ word: l.word }))]) {
    const tag = normTag(circle.word);
    if (tag && !done.has(tag)) { done.add(tag); tail.push(tag); }
  }
  return { title, text: [body, tail.map((tag) => "#" + tag).join(" ")].filter(Boolean).join("\n\n") };
}
