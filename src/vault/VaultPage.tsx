import MiniSearch from "minisearch";
import { strToU8, zipSync } from "fflate";
import { useEffect, useMemo, useRef, useState } from "react";
import { groupBySource, sourceMarkdown, vaultMarkdownFiles, fileName, type Source } from "../../shared/vault";
import { deleteHighlight, listAllHighlights, putHighlight, type BookRecord, type Highlight } from "../storage/db";

type Doc = { id: string; text: string; note: string; answer: string; title: string; author: string; chapter: string };

export function VaultPage({ books, onBack, onJump }: { books: BookRecord[]; onBack: () => void; onJump: (item: Highlight) => void }) {
  const [items, setItems] = useState<Highlight[] | null>(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState("");
  const [draft, setDraft] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const started = performance.now();
    listAllHighlights().then((rows) => {
      setItems(rows);
      window.__vellumPerf = { ...(window.__vellumPerf || {}), vaultMs: Math.round(performance.now() - started) };
    }).catch(() => setItems([]));
  }, []);

  const titles = useMemo(() => new Map(books.map((book) => [book.id, { title: book.title, author: book.author, kind: book.kind || "book", url: book.url }] as const)), [books]);

  const index = useMemo(() => {
    const search = new MiniSearch<Doc>({
      fields: ["text", "note", "answer", "title", "author", "chapter"],
      storeFields: ["id"],
      searchOptions: { prefix: true, fuzzy: 0.15, combineWith: "AND", boost: { text: 3, note: 2, title: 1.5 } },
    });
    if (items) {
      search.addAll(items.map((item) => {
        const known = titles.get(item.bookId);
        return {
          id: item.id,
          text: item.text,
          note: item.note || "",
          answer: item.answer?.text || "",
          title: known?.title || item.sourceTitle || "",
          author: known?.author || item.sourceAuthor || "",
          chapter: item.chapterTitle || "",
        };
      }));
    }
    return search;
  }, [items, titles]);

  const visible = useMemo(() => {
    if (!items) return [];
    const q = query.trim();
    if (!q) return items;
    const started = performance.now();
    const hits = new Set(index.search(q).map((hit) => hit.id as string));
    window.__vellumPerf = { ...(window.__vellumPerf || {}), searchMs: Math.round((performance.now() - started) * 10) / 10 };
    return items.filter((item) => hits.has(item.id));
  }, [items, index, query]);

  const sources = useMemo(() => groupBySource(visible, titles), [visible, titles]);
  const allSources = useMemo(() => groupBySource(items || [], titles), [items, titles]);

  async function saveNote(item: Highlight) {
    const next = { ...item, note: draft.trim(), updatedAt: Date.now() };
    await putHighlight(next);
    setItems((rows) => rows?.map((row) => (row.id === item.id ? next : row)) || rows);
    setEditing("");
  }

  async function remove(item: Highlight) {
    await deleteHighlight(item.id);
    setItems((rows) => rows?.filter((row) => row.id !== item.id) || rows);
  }

  function exportAll() {
    const origin = window.location.origin;
    if (allSources.length === 1) {
      download(fileName(allSources[0].title), new Blob([sourceMarkdown(allSources[0], origin)], { type: "text/markdown" }));
      return;
    }
    const files = vaultMarkdownFiles(allSources, origin);
    const zip = zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [`pages/${name}`, strToU8(text)])));
    download("vellum-vault.zip", new Blob([zip.slice().buffer], { type: "application/zip" }));
  }

  function exportOne(source: Source) {
    download(fileName(source.title), new Blob([sourceMarkdown(source, window.location.origin)], { type: "text/markdown" }));
  }

  const total = items?.length || 0;

  return (
    <div className="app vault" data-testid="vault">
      <header className="bar">
        <div>
          <button className="back" onClick={onBack}>‹ Library</button>
          <h1 className="brand">Vault</h1>
          <div className="count">{total === 1 ? "1 passage" : `${total} passages`} · {allSources.length === 1 ? "1 source" : `${allSources.length} sources`}</div>
        </div>
        <div className="tools">
          <button className="add" onClick={exportAll} disabled={!total}>Export Markdown</button>
        </div>
      </header>
      <div className="vault-body">
        <div className="vault-search">
          <input ref={searchRef} type="search" value={query} placeholder="Search everything you kept" aria-label="Search the Vault" onChange={(event) => setQuery(event.target.value)} />
        </div>
        {items === null ? <p className="note">Opening the Vault…</p> : null}
        {items && !total ? (
          <div className="empty vault-empty">
            <div className="kicker">Second brain</div>
            <h1>Nothing kept yet</h1>
            <p className="lede">Select a passage while you read and tap Save to Vault.<br />It comes back here, linked to the exact line.</p>
          </div>
        ) : null}
        {items && total && !sources.length ? <p className="note" data-testid="no-results">Nothing matches “{query}”.</p> : null}
        {sources.map((source) => (
          <section className="source" key={source.id} data-testid="source">
            <div className="source-head">
              <div>
                <div className="kicker">{source.kind === "article" ? "Article" : "Book"}</div>
                <h2>{source.title}</h2>
                <p className="where">{[source.author, source.kind === "article" && source.url ? hostOf(source.url) : ""].filter(Boolean).join(" · ")}</p>
              </div>
              <button className="quiet" onClick={() => exportOne(source)} aria-label={`Export ${source.title} as Markdown`}>Export</button>
            </div>
            <ol className="passages">
              {source.items.map((item) => (
                <li key={item.id} data-testid="vault-item">
                  <button className="quote" onClick={() => onJump(item)} title="Open at this passage">
                    <span>{item.text}</span>
                  </button>
                  <div className="meta-line">
                    <span>{item.chapterTitle}</span>
                    <span>{new Date(item.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</span>
                    {editing === item.id ? null : <button className="quiet" onClick={() => { setEditing(item.id); setDraft(item.note || ""); }}>{item.note ? "Edit note" : "Add note"}</button>}
                    <button className="quiet" onClick={() => void remove(item)} aria-label="Remove from Vault">Remove</button>
                  </div>
                  {editing === item.id ? (
                    <form className="note-edit" onSubmit={(event) => { event.preventDefault(); void saveNote(item); }}>
                      <textarea autoFocus value={draft} aria-label="Note" placeholder="Your thought" onChange={(event) => setDraft(event.target.value)} />
                      <div><button type="submit" className="quiet strong">Save</button><button type="button" className="quiet" onClick={() => setEditing("")}>Cancel</button></div>
                    </form>
                  ) : item.note ? <p className="item-note">{item.note}</p> : null}
                  {item.answer?.text ? (
                    <details className="item-answer">
                      <summary>{item.answer.label}</summary>
                      <p>{item.answer.text}</p>
                    </details>
                  ) : null}
                </li>
              ))}
            </ol>
          </section>
        ))}
      </div>
    </div>
  );
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}
