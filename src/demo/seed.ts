import { importBook } from "../library/importBook";
import { openBuffer, readText } from "../session";
import { loadBytes, saveBytes } from "../storage/files";
import { patchBook, getMeta, getSettings, listBooks, putBook, putHighlight, putPage, putQuestion, putSettings, setMeta, type BookRecord, type Highlight } from "../storage/db";
import { ARTICLE_FILE, buildArticleHtml } from "../../shared/articleDoc";
import { hashColor } from "../spine/color";
import { pageId } from "../../shared/tagPages";
import { demoRoot } from "./demo";

export const DEMO_GUIDE_ID = "a-demo-welcome";
const FAST_SEEDED = "demo-fast-v3";
const BOOK_SEEDED = "demo-book-v3";
const BOOK_ID_KEY = "demo-book-id";

function bodyText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return doc.body?.textContent || "";
}

const squash = (s: string) => s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\s+/g, " ");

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

const ARTICLE_TITLE = "Welcome to Vellum";
const ARTICLE_URL = "https://example.com/demo/welcome";
const ARTICLE_BODY = [
  "<p>Welcome! This short guide takes about a minute. Tap any button in the bar below to jump straight to a feature, or read through right here.</p>",
  "<h2>1. Margin Mode becomes Vault highlights</h2>",
  "<p>Tap <strong>Margin</strong> below (or open <em>Pride and Prejudice</em> and tap the pencil icon). Underline a sentence or write a quick note like <em>idea</em> in the margin. Turn Margin Mode off, and your ink converts into a real yellow highlight in your Vault.</p>",
  "<h2>2. Real books flow into the same Vault</h2>",
  "<p><em>Pride and Prejudice</em> is loaded as a full EPUB in your Library with calm Kindle and Apple Books typography. Select any passage and tap <strong>Save to Vault</strong>: book passages flow into the same Vault as web articles.</p>",
  "<h2>3. Ask AI right inside the reader</h2>",
  "<p>Select any sentence, here or in the book, and ask a question or tap <strong>Explain</strong> — or tap <strong>Ask AI</strong> below. Ask follow-ups under the answer and save the whole thread to your Vault.</p>",
  "<h2>4. Every #hashtag is a live page</h2>",
  "<p>Add a #hashtag to any note and it becomes a page. Tap <strong>#ideas</strong> below to see notes written on the page, linked highlights from both the book and this guide, unlinked mentions of ideas, and one-tap Markdown export.</p>",
  "<p>That is the tour. Keep reading, keep what matters, and come back to your ideas.</p>",
].join("\n");

async function seedGuide(): Promise<BookRecord> {
  const html = buildArticleHtml({ url: ARTICLE_URL, title: ARTICLE_TITLE, byline: "Vellum guide", siteName: "Vellum", html: ARTICLE_BODY });
  await saveBytes(DEMO_GUIDE_ID, ARTICLE_FILE, new TextEncoder().encode(html).buffer as ArrayBuffer);
  const colors = hashColor(ARTICLE_TITLE);
  const chars = ARTICLE_BODY.replace(/<[^>]+>/g, "").length;
  const record: BookRecord = {
    id: DEMO_GUIDE_ID, title: ARTICLE_TITLE, author: "Vellum guide", addedAt: Date.now() - 1000, wordCount: Math.round(chars / 5.5),
    color: colors.color, ink: colors.ink, progress: 0,
    spine: [{ href: ARTICLE_FILE, title: ARTICLE_TITLE, chars }],
    toc: [{ title: ARTICLE_TITLE, href: ARTICLE_FILE, spineIndex: 0 }],
    kind: "article", url: ARTICLE_URL, siteName: "Vellum", openedAt: Date.now() - 500,
  };
  await putBook(record);
  return record;
}

/** Phase 1 (<30ms, zero network): seed the Welcome guide, its highlights, and the #ideas page so the UI renders immediately. */
export async function seedDemoFast(): Promise<string> {
  if (await getMeta(FAST_SEEDED)) return DEMO_GUIDE_ID;
  const now = Date.now();
  await putSettings({ ...(await getSettings()), auto: true } as Awaited<ReturnType<typeof getSettings>>);
  const article = await seedGuide();

  // Hide any older demo guide/essay left from an earlier demo version.
  for (const old of await listBooks()) {
    if (old.kind === "article" && old.id !== DEMO_GUIDE_ID && (old.title === "Reading Twice: Notes on Slow Attention" || old.title === ARTICLE_TITLE)) {
      await putBook({ ...old, deleted: true });
    }
  }

  const articleText = bodyText(ARTICLE_BODY);
  const guideHighlights = [
    { id: "demo-hl-guide-ideas", passage: "Add a #hashtag to any note and it becomes a page.", note: "Tags are how notes find their page. #ideas" },
    { id: "demo-hl-guide-mention", passage: "Keep reading, keep what matters, and come back to your ideas.", note: "A good habit for any reading list." },
  ];
  for (const g of guideHighlights) {
    const hit = locate(articleText, g.passage);
    if (!hit) continue;
    await putHighlight({
      id: g.id, bookId: article.id, spineIndex: 0, start: hit.start, end: hit.end, text: articleText.slice(hit.start, hit.end),
      chapterTitle: ARTICLE_TITLE, createdAt: now - 30000, note: g.note,
      sourceTitle: article.title, sourceAuthor: article.author, sourceKind: "article", url: ARTICLE_URL,
    }, { silent: true });
  }

  await putPage({
    id: pageId("ideas"), name: "ideas", key: "ideas",
    body: [
      { t: "b", id: "demo-blk-1", text: "Ideas worth keeping are the ones that change how I read the next book. Austen hides her argument inside irony." },
      { t: "n", id: "demo-hl-guide-ideas" },
      { t: "b", id: "demo-blk-2", text: "Below, Unlinked gathers notes that mention ideas without the #ideas tag. Link the ones that belong here." },
      { t: "b", id: "demo-blk-3", text: "Tap Export to send this page as one Markdown file to an AI assistant." },
    ],
    createdAt: now, updatedAt: now,
  });

  // Also seed a sample answered question on the guide so Ask AI has an answered card immediately.
  const qHit = locate(articleText, "Select any sentence, here or in the book, and ask a question");
  if (qHit) {
    await putQuestion({
      id: "demo-q-guide", itemId: article.id, itemTitle: article.title, itemAuthor: article.author, sourceKind: "article",
      spineIndex: 0, start: qHit.start, end: qHit.end, chapterTitle: ARTICLE_TITLE, passage: articleText.slice(qHit.start, qHit.end),
      action: "ask", question: "How do follow-ups work?", prompt: "How do follow-ups work?", intent: "freeform",
      status: "answered",
      answer: "Tap Follow up under any answer to keep the conversation going with the same passage context. When an answer is worth keeping, tap Save to Vault and it lands beside the highlight.\n\nDemo preview — self-host with your own Gemini API key for live answers.",
      createdAt: now - 15000, answeredAt: now - 14000,
    });
  }

  await setMeta(FAST_SEEDED, true);
  return DEMO_GUIDE_ID;
}

let cachedDemoEpub: ArrayBuffer | null = null;
let epubFetchJob: Promise<ArrayBuffer | null> | null = null;

/** Fetch Pride and Prejudice EPUB from demoRoot and verify it is a real ZIP/EPUB (>10KB, starts with PK). */
export async function fetchDemoEpub(): Promise<ArrayBuffer | null> {
  if (cachedDemoEpub && cachedDemoEpub.byteLength > 10_000) return cachedDemoEpub.slice(0);
  if (!epubFetchJob) {
    epubFetchJob = (async () => {
      const url = new URL("demo/pride-and-prejudice.epub", location.origin + demoRoot).href;
      const response = await fetch(url);
      if (!response.ok) return null;
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength <= 10_000) return null;
      const head = new Uint8Array(bytes, 0, 2);
      if (head[0] !== 0x50 || head[1] !== 0x4b) return null;
      cachedDemoEpub = bytes;
      return bytes.slice(0);
    })().catch(() => null).finally(() => { epubFetchJob = null; });
  }
  return epubFetchJob;
}

/** On-demand self-healing in Demo Mode: re-fetch Pride and Prejudice and persist book.epub under bookId. */
export async function recoverDemoBookBytes(bookId: string): Promise<ArrayBuffer | null> {
  const bytes = await fetchDemoEpub();
  if (!bytes) return null;
  await saveBytes(bookId, "book.epub", bytes).catch(() => undefined);
  return bytes;
}

let bookJob: Promise<string | null> | null = null;

/** Phase 2 (background): fetch and import Pride and Prejudice + its highlights, #ideas links, and answered question. */
export function seedDemoBook(): Promise<string | null> {
  if (!bookJob) bookJob = runSeedDemoBook().finally(() => { bookJob = null; });
  return bookJob;
}

async function runSeedDemoBook(): Promise<string | null> {
  const existingId = await getMeta<string>(BOOK_ID_KEY);
  if (await getMeta(BOOK_SEEDED) && existingId) {
    const existingBytes = await loadBytes(existingId, "book.epub").catch(() => null);
    if (existingBytes && existingBytes.byteLength > 10_000) return existingId;
    const recovered = await recoverDemoBookBytes(existingId);
    if (recovered) {
      await openBuffer(existingId, recovered).catch(() => undefined);
      return existingId;
    }
  }
  const now = Date.now();
  const bytes = await fetchDemoEpub();
  if (!bytes) return null;
  const book = await importBook(new File([bytes], "pride-and-prejudice.epub", { type: "application/epub+zip" }));
  // Guard against stale sessions where BookRecord already existed in IndexedDB without book.epub bytes.
  let file = await loadBytes(book.id, "book.epub").catch(() => null);
  if (!file || file.byteLength <= 10_000) {
    await saveBytes(book.id, "book.epub", bytes);
    file = bytes;
  }
  await openBuffer(book.id, file);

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

  if (!book.locator && made[0]) {
    await patchBook(book.id, {
      locator: { spineIndex: made[0].spineIndex, charOffset: made[0].start, chapterTitle: made[0].chapterTitle },
    }).catch(() => undefined);
  }

  const ppMention = await findInBook(book, "that would not give one an unfavourable idea of his heart.");
  if (ppMention) {
    await putHighlight({
      id: "demo-hl-pp-mention", bookId: book.id, spineIndex: ppMention.spineIndex, start: ppMention.start, end: ppMention.end, text: ppMention.text,
      chapterTitle: ppMention.chapterTitle, createdAt: now - 25000, note: "Bingley stays open to new ideas about people before judging them.",
      sourceTitle: book.title, sourceAuthor: book.author, sourceKind: "book",
    }, { silent: true });
  }

  const ideasFromBook = made.filter((h) => h.note?.includes("#ideas"));
  await putPage({
    id: pageId("ideas"), name: "ideas", key: "ideas",
    body: [
      { t: "b", id: "demo-blk-1", text: "Ideas worth keeping are the ones that change how I read the next book. Austen hides her argument inside irony." },
      ...ideasFromBook.map((h) => ({ t: "n" as const, id: h.id })),
      { t: "n", id: "demo-hl-guide-ideas" },
      { t: "b", id: "demo-blk-2", text: "Below, Unlinked gathers notes that mention ideas without the #ideas tag. Link the ones that belong here." },
      { t: "b", id: "demo-blk-3", text: "Tap Export to send this page as one Markdown file to an AI assistant." },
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
      answer: "Elizabeth is admitting that her dislike of Darcy began as wounded pride. His slight at the ball hurt her vanity, so she judged him harshly afterwards. The line is a small, honest confession that her own pride shaped what she saw.\n\nDemo preview — self-host with your own Gemini API key for live answers.",
      createdAt: now - 20000, answeredAt: now - 19000,
    });
  }

  await setMeta(BOOK_ID_KEY, book.id);
  await setMeta(BOOK_SEEDED, true);
  window.dispatchEvent(new CustomEvent("vellum:synced", { detail: { books: true, highlights: true, pages: true, questions: true } }));
  return book.id;
}

let ensureJob: Promise<string | null> | null = null;

/**
 * Guarantee Pride and Prejudice AND its book.epub bytes are ready locally before opening it.
 * Self-heals stale sessions where the BookRecord or SEEDED flag exists without book.epub bytes.
 */
export function ensureDemoBook(): Promise<string | null> {
  if (!ensureJob) {
    ensureJob = (async () => {
      let id = await getMeta<string>(BOOK_ID_KEY).catch(() => undefined);
      if (!id) {
        const rows = await listBooks().catch(() => []);
        id = rows.find((b) => b.kind !== "article")?.id;
      }
      if (id) {
        const existing = await loadBytes(id, "book.epub").catch(() => null);
        if (existing && existing.byteLength > 10_000) return id;
        const recovered = await recoverDemoBookBytes(id);
        if (recovered) {
          await openBuffer(id, recovered).catch(() => undefined);
          await setMeta(BOOK_ID_KEY, id).catch(() => undefined);
          return id;
        }
      }
      return seedDemoBook().catch(() => null);
    })().finally(() => { ensureJob = null; });
  }
  return ensureJob;
}

export const getDemoBookId = ensureDemoBook;

/** Start over: clear the demo database, session landing flag and files, then return to the demo root. */
export async function resetDemo(): Promise<void> {
  cachedDemoEpub = null;
  try { sessionStorage.removeItem("vellum-demo-landed"); sessionStorage.removeItem("vellum-demo-bar"); } catch { /* ignore */ }
  try {
    const root = await navigator.storage?.getDirectory?.();
    await root?.removeEntry("books-demo", { recursive: true }).catch(() => undefined);
  } catch { /* no file system */ }
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase("vellum-demo");
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
  location.replace(demoRoot);
}
