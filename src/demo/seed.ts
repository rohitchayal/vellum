import { importBook } from "../library/importBook";
import { openBuffer, readText } from "../session";
import { loadBytes } from "../storage/files";
import { getMeta, getSettings, putBook, putSettings, putHighlight, putPage, putQuestion, setMeta, sha256, type BookRecord, type Highlight } from "../storage/db";
import { saveBytes } from "../storage/files";
import { ARTICLE_FILE, buildArticleHtml } from "../../shared/articleDoc";
import { hashColor } from "../spine/color";
import { pageId } from "../../shared/tagPages";
import { demoRoot } from "./demo";

const SEEDED = "demo-seeded-v1";

/** Text of a chapter the way the reader counts highlight offsets (all text in the body). */
function bodyText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return doc.body?.textContent || "";
}

const squash = (s: string) => s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\s+/g, " ");

/** Find a passage in a chapter, tolerant of curly quotes and spacing; returns offsets in the chapter's DOM text. */
function locate(text: string, passage: string): { start: number; end: number } | null {
  const direct = text.indexOf(passage);
  if (direct >= 0) return { start: direct, end: direct + passage.length };
  const map: number[] = [];
  let sq = "";
  let lastSpace = false;
  for (let i = 0; i < text.length; i++) {
    const ch = squash(text[i]);
    if (ch === " ") { if (lastSpace) continue; lastSpace = true; } else lastSpace = false;
    for (let k = 0; k < ch.length; k++) map.push(i);
    sq += ch;
  }
  const want = squash(passage);
  const at = sq.indexOf(want);
  if (at < 0) return null;
  return { start: map[at], end: map[at + want.length - 1] + 1 };
}

async function findInBook(book: BookRecord, passage: string): Promise<{ spineIndex: number; start: number; end: number; text: string; chapterTitle: string } | null> {
  for (let i = 0; i < book.spine.length; i++) {
    const raw = await readText(book.id, book.spine[i].href).catch(() => "");
    if (!raw) continue;
    const text = bodyText(raw);
    const hit = locate(text, passage);
    if (hit) return { spineIndex: i, ...hit, text: text.slice(hit.start, hit.end), chapterTitle: book.spine[i].title || "" };
  }
  return null;
}

const ARTICLE_TITLE = "Reading Twice: Notes on Slow Attention";
const ARTICLE_URL = "https://example.com/demo/reading-twice";
const ARTICLE_BODY = [
  "<p>Most of what we read passes through us like weather. We finish a chapter, close the book, and a week later remember only that we liked it. The problem is rarely memory. It is attention: we read once, quickly, and never come back.</p>",
  "<p>Reading twice is a small habit with a large effect. The first pass is for the story or the argument. The second pass is for noticing: which sentences made you stop, which ideas surprised you, which claims you disagreed with. A highlight is a note to your future self that says, <em>come back here</em>.</p>",
  "<p>Focus is not the same as effort. You can stare at a page for an hour and absorb nothing if your attention keeps slipping to the next notification. Focus is the decision to stay with one thing long enough for it to become interesting.</p>",
  "<p>A commonplace book, the old practice of copying out passages worth keeping, worked because copying forced a second reading. Highlighting, tagging and writing a short comment do the same work with less friction. The point is not to collect more. It is to return.</p>",
  "<p>So keep a short list of ideas you want to think about, and visit it often. Ideas become useful only when they meet each other.</p>",
].join("\n");

async function seedArticle(): Promise<BookRecord> {
  const id = "a-" + (await sha256(new TextEncoder().encode(ARTICLE_URL).buffer as ArrayBuffer)).slice(0, 20);
  const html = buildArticleHtml({ url: ARTICLE_URL, title: ARTICLE_TITLE, byline: "Vellum demo", siteName: "Sample essay", html: ARTICLE_BODY });
  await saveBytes(id, ARTICLE_FILE, new TextEncoder().encode(html).buffer as ArrayBuffer);
  const colors = hashColor(ARTICLE_TITLE);
  const chars = ARTICLE_BODY.replace(/<[^>]+>/g, "").length;
  const record: BookRecord = {
    id, title: ARTICLE_TITLE, author: "Vellum demo", addedAt: Date.now() - 1000, wordCount: Math.round(chars / 5.5),
    color: colors.color, ink: colors.ink, progress: 0,
    spine: [{ href: ARTICLE_FILE, title: ARTICLE_TITLE, chars }],
    toc: [{ title: ARTICLE_TITLE, href: ARTICLE_FILE, spineIndex: 0 }],
    kind: "article", url: ARTICLE_URL, siteName: "Sample essay", openedAt: Date.now() - 500,
  };
  await putBook(record);
  return record;
}

/** Fill a fresh demo with public-domain and original sample content, once. */
export async function seedDemo(): Promise<void> {
  if (await getMeta(SEEDED)) return;
  const now = Date.now();
  // First visit follows the visitor's own light/dark setting.
  await putSettings({ ...(await getSettings()), auto: true } as Awaited<ReturnType<typeof getSettings>>);
  const url = new URL("demo/pride-and-prejudice.epub", location.origin + demoRoot).href;
  const bytes = await (await fetch(url)).arrayBuffer();
  const book = await importBook(new File([bytes], "pride-and-prejudice.epub", { type: "application/epub+zip" }));
  const file = await loadBytes(book.id, "book.epub");
  if (file) await openBuffer(book.id, file);
  const article = await seedArticle();

  const samples = [
    { passage: "is a truth universally acknowledged, that a single man in possession of a good fortune must be in want of a wife.", note: "Austen opens with irony: the sentence states a belief everyone repeats, not a truth. #ideas" },
    { passage: "She is tolerable: but not handsome enough to tempt", note: "Pride speaking before it knows anything. #focus" },
    { passage: "I could easily forgive his pride, if he had not mortified mine.", note: "Elizabeth names the real subject of the book. #ideas" },
  ];
  const made: Highlight[] = [];
  let n = 0;
  for (const s of samples) {
    const hit = await findInBook(book, s.passage);
    if (!hit) continue;
    const h: Highlight = {
      id: "demo-hl-" + (++n), bookId: book.id, spineIndex: hit.spineIndex, start: hit.start, end: hit.end, text: hit.text,
      chapterTitle: hit.chapterTitle, createdAt: now - (10 - n) * 60000, note: s.note,
      sourceTitle: book.title, sourceAuthor: book.author, sourceKind: "book",
    };
    await putHighlight(h, { silent: true });
    made.push(h);
  }
  const articleText = bodyText(ARTICLE_BODY);
  const ap = "Focus is the decision to stay with one thing long enough for it to become interesting.";
  const ah = locate(articleText, ap);
  if (ah) {
    await putHighlight({
      id: "demo-hl-article", bookId: article.id, spineIndex: 0, start: ah.start, end: ah.end, text: articleText.slice(ah.start, ah.end),
      chapterTitle: ARTICLE_TITLE, createdAt: now - 30000, note: "Worth remembering when reading feels scattered. #focus",
      sourceTitle: article.title, sourceAuthor: article.author, sourceKind: "article", url: ARTICLE_URL,
    }, { silent: true });
  }

  const linked = made.find((h) => h.note?.includes("#ideas"));
  await putPage({
    id: pageId("ideas"), name: "ideas", key: "ideas",
    body: [
      { t: "b", id: "demo-blk-1", text: "Ideas worth keeping: the ones that change how I read the next book. Austen hides her argument inside irony." },
      ...(linked ? [{ t: "n" as const, id: linked.id }] : []),
      { t: "b", id: "demo-blk-2", text: "Export this page as Markdown to send it to an AI assistant." },
    ],
    createdAt: now, updatedAt: now,
  });

  const q = made.find((h) => h.text.startsWith("I could easily forgive")) || made[0];
  if (q) {
    await putQuestion({
      id: "demo-q-1", itemId: book.id, itemTitle: book.title, itemAuthor: book.author, sourceKind: "book",
      spineIndex: q.spineIndex, start: q.start, end: q.end, chapterTitle: q.chapterTitle, passage: q.text,
      action: "ask", question: "Why does Elizabeth say this about Darcy?", prompt: "Why does Elizabeth say this about Darcy?", intent: "freeform",
      status: "answered",
      answer: "Elizabeth is admitting that her dislike of Darcy began as wounded pride. His slight at the ball hurt her vanity, so she judged him harshly afterwards. The line is a small, honest confession that her own pride shaped what she saw.",
      createdAt: now - 20000, answeredAt: now - 19000,
    });
  }
  await setMeta(SEEDED, true);
}

/** Start over: clear the demo database and files, then reload. */
export async function resetDemo(): Promise<void> {
  try {
    const root = await navigator.storage?.getDirectory?.();
    await root?.removeEntry("books-demo", { recursive: true }).catch(() => undefined);
  } catch { /* no file system */ }
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase("vellum-demo");
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
  location.reload();
}
