import { inboxCard } from "../../shared/inbox";
import { articleInLibrary, sameUrl } from "../../shared/todo";
import { listHighlights, putHighlight, type BookRecord, type Highlight } from "../storage/db";

/**
 * An article saved on this device (Library > Add link) goes to the Inbox first, like a shared one: one card per
 * address, linked by articleId, with the same id the server would give it (t-<articleId>) so two devices converge.
 * A started article (5%+) needs no card: it is in the Library.
 */
export async function ensureArticleCard(book: BookRecord): Promise<Highlight | null> {
  if (book.kind !== "article" || articleInLibrary(book)) return null;
  const rows = await listHighlights("inbox");
  const have = rows.find((row) => !row.deleted && row.kind === "link" && (row.articleId === book.id || sameUrl(row.url, book.url)));
  if (have) {
    if (have.articleId) return have;
    const next = { ...have, articleId: book.id, updatedAt: Date.now() };
    await putHighlight(next);
    return next;
  }
  const card = { ...inboxCard({ kind: "link", text: book.title, url: book.url, siteName: (book as { siteName?: string }).siteName, readable: true }, "t-" + book.id), articleId: book.id };
  await putHighlight(card);
  return card;
}
