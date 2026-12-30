import { pageKey } from "./tagPages";

export type TagSource = { title?: string; author?: string };
export type LibraryBook = TagSource & { id: string; deleted?: boolean; purged?: boolean };
export type LibraryHighlight = {
  bookId?: string;
  sourceTitle?: string;
  sourceAuthor?: string;
  sourceKind?: string;
  work?: string;
  deleted?: boolean;
  purged?: boolean;
};

const ARTICLES = new Set(["the", "a", "an", "le", "la", "les", "l"]);
const STOP = new Set(["the", "a", "an", "of", "and", "or", "in", "on", "to", "for", "from", "by", "with", "at", "as", "le", "la", "les", "de", "des", "du", "et", "l"]);
const BEFORE = new Set(["book", "novel", "article", "reading", "author"]);
const AFTER = new Set(["book", "books", "novel", "article", "notes", "summary", "author", "quotes", "highlights"]);

function words(value: string): string[] {
  const text = value.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase()
    .replace(/['’‘]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-");
  return pageKey(text).split("-").filter(Boolean);
}

const text = (value: unknown): string => typeof value === "string" ? value.trim() : "";
const isDomain = (value: string) => /^(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?:\/.*)?$/i.test(value);

/** Library records, plus sources still carried by Vault passages after their book leaves the library. */
export function librarySources(books: LibraryBook[], items: LibraryHighlight[]): TagSource[] {
  const live = items.filter((i) => !i.deleted && !i.purged);
  const referenced = new Set(live.flatMap((i) => i.bookId ? [i.bookId] : []));
  const out = new Map<string, TagSource>();
  const add = (title: unknown, author: unknown) => {
    const t = text(title), a = text(author);
    if (!t && !a) return;
    out.set(JSON.stringify([t, a]), { ...(t ? { title: t } : {}), ...(a ? { author: a } : {}) });
  };
  for (const book of books) {
    if (book.purged || (book.deleted && !referenced.has(book.id))) continue;
    add(book.title, book.author);
  }
  const active = new Set(books.filter((b) => !b.deleted && !b.purged).map((b) => b.id));
  for (const item of live) {
    // A current library record wins over an older copy saved on its highlight.
    if (item.bookId && active.has(item.bookId)) continue;
    const placeholder = item.sourceKind === "inbox" && text(item.sourceTitle).toLowerCase() === "inbox";
    const title = placeholder ? "" : text(item.sourceTitle) || text(item.work);
    const author = text(item.sourceAuthor);
    add(title, author);
  }
  return [...out.values()];
}

/**
 * Match the whole tag against a source name. A word that is only part of a longer title is not blocked:
 * "The Psychology of Money" blocks #psychology-of-money, but neither #psychology nor #money.
 */
export function sourceTagIndex(sources: TagSource[]): (tag: string) => boolean {
  const names = new Set<string>();
  const add = (tokens: string[]) => {
    const joined = tokens.join("");
    if (joined.length >= 2) {
      names.add(joined);
      names.add(joined + "s"); // possessive or plural spelling
    }
  };
  const addTitle = (tokens: string[]) => {
    add(tokens);
    if (tokens.length > 1 && ARTICLES.has(tokens[0])) add(tokens.slice(1));
    const significant = tokens.filter((t) => !STOP.has(t));
    if (significant.length >= 2 || (significant.length === 1 && tokens.length === 2 && ARTICLES.has(tokens[0]))) add(significant);
  };

  // Titles made of several sentences: the opening sentence can be a short form if it has at least three content words.
  const longTitles: string[][] = [];
  for (const source of sources) {
    const title = text(source.title), author = text(source.author);
    const titles: string[][] = [];
    if (title) {
      const plain = title.replace(/\s*[\[(][^\])]*[\])]\s*/g, " ").trim();
      const parts = plain.split(/\s*[:;|—–]\s*|\s+-\s+/);
      titles.push(words(title), words(plain));
      if (parts.length > 1) titles.push(words(parts[0]));
      const first = plain.split(/[.!?]\s+/)[0];
      if (first !== plain && words(first).filter((w) => !STOP.has(w)).length >= 3) titles.push(words(first));
      for (const form of titles) addTitle(form);
      longTitles.push(words(parts[0] || plain));
    }

    const authors: string[][] = [];
    if (author) {
      const plain = author.replace(/\s*[\[(][^\])]*[\])]\s*/g, " ").trim();
      for (const part of plain.split(/\s*[,;&]\s*|\s+and\s+/i)) {
        const name = part.trim();
        if (!name) continue;
        if (isDomain(name)) {
          const domain = words(name);
          add(domain);
          authors.push(domain);
          continue;
        }
        const full = words(name);
        add(full);
        authors.push(full);
        const pieces = name.split(/\s+/);
        if (pieces.length > 1) {
          const surname = words(pieces[pieces.length - 1]);
          if (surname.join("").length >= 3) {
            add(surname);
            authors.push(surname);
          }
          const withoutInitials = full.filter((w) => w.length > 1);
          if (withoutInitials.length >= 2) add(withoutInitials);
        }
      }
    }
    for (const t of titles) for (const a of authors) {
      add([...t, ...a]);
      add([...t, "by", ...a]);
      add([...a, ...t]);
    }
  }

  const direct = (tokens: string[]): boolean => {
    if (!tokens.length) return false;
    if (names.has(tokens.join(""))) return true;
    if (tokens.filter((t) => !STOP.has(t)).length < 3) return false;
    // A long title shortened from its end still names that source.
    return longTitles.some((title) => {
      const starts = title.length > 1 && ARTICLES.has(title[0]) ? [title, title.slice(1)] : [title];
      return starts.some((t) => tokens.length <= t.length && tokens.every((w, i) => w === t[i]));
    });
  };

  return (tag: string): boolean => {
    let tokens = words(typeof tag === "string" ? tag : "");
    for (let n = 0; n < 4 && tokens.length; n++) {
      if (direct(tokens)) return true;
      if (tokens.length === 1) break;
      if (ARTICLES.has(tokens[0]) || BEFORE.has(tokens[0])) tokens = tokens.slice(1);
      else if (AFTER.has(tokens[tokens.length - 1])) tokens = tokens.slice(0, -1);
      else break;
    }
    return false;
  };
}
