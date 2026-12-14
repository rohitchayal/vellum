import { useEffect, useState } from "react";
import { dismissPage, failedPages, pastePage, retryPage, type FailedPage } from "./pageJobs";
import "./pagePhotos.css";

/** "1 page couldn't be read": shown quietly when the app opens or comes back, for pages the server could not read. */
export function PageJobsNotice({ onSaved }: { onSaved: (message: string) => void }) {
  const [failed, setFailed] = useState<FailedPage[]>([]);
  const [pasting, setPasting] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    const check = () => { if (document.visibilityState !== "hidden") void failedPages().then((list) => { setFailed(list); if (list.length) setHidden(false); }); };
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("vellum:pages-sent", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("vellum:pages-sent", check);
    };
  }, []);

  if (!failed.length || hidden) return null;
  const count = failed.length;
  const take = (id: string) => setFailed((all) => all.filter((job) => job.id !== id));

  async function savePaste(id: string) {
    if (!text.trim()) return;
    const response = await pastePage(id, text);
    if (response?.ok) { take(id); setPasting(null); setText(""); onSaved("Kept in your Inbox"); }
  }

  return (
    <div className="pj-notice" role="status" data-testid="pj-notice">
      <div className="pj-head">
        <span data-testid="pj-text">{count === 1 ? "1 page couldn't be read" : count + " pages couldn't be read"}</span>
        <button type="button" className="pj-x" aria-label="Hide for now" title="Hide for now" onClick={() => setHidden(true)}>×</button>
      </div>
      <ul className="pj-list">
        {failed.map((job, index) => {
          const offerPaste = job.attempts >= 2 || job.unreadable;
          return (
            <li key={job.id} className="pj-item" data-testid="pj-item">
              <p className="pj-reason" title={job.error || ""}>{count > 1 ? "Page " + (index + 1) + ": " : ""}{job.error || "This page could not be read."}</p>
              {pasting === job.id ? (
                <div className="pj-paste">
                  <textarea className="pj-text" data-testid="pj-paste-text" rows={3} autoFocus value={text} placeholder="Type the passage; #tags count as usual" onChange={(event) => setText(event.target.value)} />
                  <div className="pj-actions">
                    <button type="button" className="quiet" onClick={() => { setPasting(null); setText(""); }}>Cancel</button>
                    <button type="button" className="inbox-primary" data-testid="pj-paste-save" disabled={!text.trim()} onClick={() => void savePaste(job.id)}>Save to Inbox</button>
                  </div>
                </div>
              ) : (
                <div className="pj-actions">
                  <button type="button" className="quiet" data-testid="pj-retry" onClick={() => { take(job.id); void retryPage(job.id); }}>Try again</button>
                  {offerPaste ? <button type="button" className="quiet" data-testid="pj-paste" onClick={() => { setPasting(job.id); setText(""); }}>Paste text instead</button> : null}
                  <button type="button" className="quiet pj-dismiss" data-testid="pj-dismiss" onClick={() => { take(job.id); void dismissPage(job.id); }}>Dismiss</button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
