import { useEffect, useState } from "react";
import { listBooks, type BookRecord } from "../storage/db";
import { syncNow } from "../sync/engine";

const pending = new Map<string, Promise<string>>();

async function runAdd(search: string): Promise<string> {
  const existing = pending.get(search);
  if (existing) return existing;
  const work = (async () => {
    const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
    const body: Record<string, string> = {};
    for (const key of ["url", "title", "author", "isbn", "from"] as const) {
      const value = params.get(key)?.trim();
      if (value) body[key] = value;
    }
    if (!body.url && !body.title) throw new Error("That link is missing a web address or a book title.");
    let response: Response;
    try {
      response = await fetch("/api/add", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    } catch {
      throw new Error("You seem to be offline. That could not be added.");
    }
    if (response.status === 401) {
      const next = `/add${search.startsWith("?") || !search ? search : `?${search}`}`;
      window.location.assign(`/login?next=${encodeURIComponent(next)}`);
      return new Promise<string>(() => undefined);
    }
    const data = await response.json().catch(() => ({})) as { message?: string; destination?: string; id?: string; kind?: string };
    if (!response.ok) throw new Error(data.message || "That could not be added.");
    const dest = data.destination || (data.kind === "article" || data.kind === "book" ? `/read/${encodeURIComponent(data.id || "")}` : "/vault?kind=inbox");
    try {
      await syncNow();
    } catch {
      /* Opening still works once a later sync lands; try the destination now. */
    }
    return dest;
  })();
  pending.set(search, work);
  work.catch(() => { pending.delete(search); });
  return work;
}

/** A signed-in handoff: import the article or book, then open it. GET /add itself never writes. */
export function AddPage({ onDone, onReady }: { onDone: (path: string) => void; onReady: (books: BookRecord[]) => void }) {
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    const search = window.location.search;
    void runAdd(search).then(async (dest) => {
      const rows = await listBooks();
      if (cancelled) return;
      onReady(rows);
      onDone(dest);
    }).catch((reason) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : "That could not be added.");
    });
    return () => { cancelled = true; };
    // The handoff runs once for this /add visit; parent callback identities change every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error) {
    return (
      <div className="app add-page">
        <div className="add-error">
          <p role="alert" data-testid="add-error">{error}</p>
          <button className="btn" type="button" onClick={() => onDone("/")}>Back</button>
        </div>
      </div>
    );
  }
  return (
    <div className="app add-page">
      <p className="add-status" role="status" data-testid="add-status">Adding to your Library…</p>
    </div>
  );
}
