import { useEffect, useState } from "react";

type Key = { id: string; label: string; created_at: number; last_used_at: number | null; uses: number };
type Made = { id: string; label: string; token: string };

const when = (time: number | null) => {
  if (!time) return "never used";
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "used just now";
  if (minutes < 60) return `used ${minutes} min ago`;
  if (minutes < 60 * 24) return `used ${Math.round(minutes / 60)} h ago`;
  return `used ${new Date(time).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
};

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Capture keys for the iOS Shortcut: make one per device, see when it was used, revoke it. A key is shown once. */
export function ShortcutPage({ onBack, backLabel = "Vault" }: { onBack: () => void; backLabel?: string }) {
  const [keys, setKeys] = useState<Key[] | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [label, setLabel] = useState("iPhone");
  const [made, setMade] = useState<Made | null>(null);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState("");
  const [confirm, setConfirm] = useState("");
  const endpoint = `${location.origin}/api/capture`;

  async function load() {
    try {
      const response = await fetch("/api/capture/tokens", { cache: "no-store" });
      if (!response.ok) throw new Error();
      const body = (await response.json()) as { enabled: boolean; tokens: Key[] };
      setEnabled(body.enabled);
      setKeys(body.tokens);
    } catch {
      setKeys([]);
      setNote("Could not reach the server. Capture keys need a connection.");
    }
  }
  useEffect(() => void load(), []);

  async function make() {
    if (busy) return;
    setBusy("make");
    setNote("");
    try {
      const response = await fetch("/api/capture/tokens", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label: label.trim() || "iPhone" }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message || "Could not make a key.");
      setMade(body as Made);
      setCopied("");
      await load();
    } catch (error) {
      setNote(error instanceof Error ? error.message : "Could not make a key.");
    }
    setBusy("");
  }

  async function revoke(id: string) {
    setBusy(`revoke:${id}`);
    await fetch(`/api/capture/tokens/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => null);
    if (made?.id === id) setMade(null);
    setConfirm("");
    setBusy("");
    await load();
  }

  async function test() {
    if (!made || busy) return;
    setBusy("test");
    setNote("");
    try {
      const response = await fetch("/api/capture", { method: "POST", headers: { authorization: `Bearer ${made.token}`, "content-type": "text/plain" }, body: "Test from the Vellum Shortcut page. Delete me any time." });
      const body = await response.json();
      setNote(response.ok ? "Test sent. It is waiting in your Vault inbox." : body.message || "The test failed.");
      await load();
    } catch {
      setNote("The test failed. Check your connection.");
    }
    setBusy("");
  }

  async function doCopy(what: string, text: string) {
    setCopied((await copy(text)) ? what : `${what}-failed`);
  }

  return (
    <div className="app shortcut-page" data-testid="shortcut-page">
      <header className="bar">
        <div>
          <button className="back" onClick={onBack}>‹ {backLabel}</button>
          <h1 className="brand">iPhone Shortcut</h1>
          <div className="count">Share links, text and images into your Vault inbox</div>
        </div>
      </header>
      <main className="shortcut-body">
        <section className="sc-card">
          <p className="sc-kicker">Capture keys</p>
          <p className="sc-lede">Each device gets its own key. The Shortcut sends it instead of your password, and you can switch it off here at any time.</p>
          {!enabled ? <p className="sc-note">Capture needs the cloud store on this server.</p> : null}

          {made ? (
            <div className="sc-made" data-testid="sc-made">
              <p className="sc-made-head">Key for {made.label}. <strong>Shown only once</strong>: copy it into the Shortcut now.</p>
              <code className="sc-token" data-testid="sc-token">{made.token}</code>
              <div className="sc-row">
                <button type="button" className="inbox-primary" onClick={() => void doCopy("token", `Bearer ${made.token}`)} data-testid="sc-copy-token">{copied === "token" ? "Copied" : "Copy header value"}</button>
                <button type="button" className="inbox-secondary" onClick={() => void test()} disabled={busy === "test"} data-testid="sc-test">{busy === "test" ? "Sending…" : "Send a test card"}</button>
                <button type="button" className="quiet" onClick={() => setMade(null)} data-testid="sc-hide">Done</button>
              </div>
              <p className="sc-hint">“Copy header value” copies <code>Bearer</code> and the key, ready for the Authorization header.</p>
              {copied.endsWith("-failed") ? <p className="sc-hint">Copy is blocked here: press and hold the key to select it.</p> : null}
            </div>
          ) : enabled ? (
            <form className="sc-make" onSubmit={(event) => { event.preventDefault(); void make(); }}>
              <label className="sc-label" htmlFor="sc-label">Device name</label>
              <div className="sc-row">
                <input id="sc-label" className="inbox-by" value={label} maxLength={60} onChange={(event) => setLabel(event.target.value)} data-testid="sc-label" autoComplete="off" />
                <button type="submit" className="inbox-primary" disabled={busy === "make"} data-testid="sc-make">{busy === "make" ? "Making…" : "Make a key"}</button>
              </div>
            </form>
          ) : null}

          {note ? <p className="sc-note" role="status" data-testid="sc-note">{note}</p> : null}

          <ul className="sc-keys" data-testid="sc-keys">
            {keys === null ? <li className="sc-empty">Loading…</li> : keys.length === 0 ? <li className="sc-empty">No keys yet.</li> : keys.map((key) => (
              <li key={key.id} className="sc-key" data-testid="sc-key">
                <div className="sc-key-main">
                  <span className="sc-key-name">{key.label}</span>
                  <span className="sc-key-meta">Made {new Date(key.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })} · {when(key.last_used_at)}{key.uses ? ` · ${key.uses} sent` : ""}</span>
                </div>
                {confirm === key.id ? (
                  <span className="sc-confirm">
                    <button type="button" className="quiet" onClick={() => setConfirm("")}>Keep</button>
                    <button type="button" className="sc-revoke on" onClick={() => void revoke(key.id)} disabled={busy === `revoke:${key.id}`} data-testid="sc-revoke-yes">Switch off</button>
                  </span>
                ) : (
                  <button type="button" className="sc-revoke" onClick={() => setConfirm(key.id)} data-testid="sc-revoke">Revoke</button>
                )}
              </li>
            ))}
          </ul>
        </section>

        <section className="sc-card">
          <p className="sc-kicker">Already have the Shortcut?</p>
          <p className="sc-lede">Three changes let Safari send the page it has already loaded, so sites that block the server (Forbes, Business Insider, Psychology Today) can still become full articles. Your capture key stays as it is.</p>
          <ol className="sc-steps" data-testid="sc-update-steps">
            <li>Open <b>Shortcuts</b> and tap <b>Send to Vellum</b>.</li>
            <li>Above <b>Get Contents of URL</b>, add an <b>If</b> action: if <b>Shortcut Input</b> has any <b>Safari web pages</b>. Inside it, add <b>Run JavaScript on Web Page</b>. Its input is the Safari web page from Shortcut Input, and the script is:
              <span className="sc-copyline"><code data-testid="sc-js" className="sc-script">completion(document.documentElement.outerHTML);</code><button type="button" className="quiet" onClick={() => void doCopy("js", "completion(document.documentElement.outerHTML);")}>{copied === "js" ? "Copied" : "Copy"}</button></span>
              The first time you run it, iOS will ask to allow running JavaScript on web pages. Allow it.
            </li>
            <li>In <b>Get Contents of URL</b>, add a new Form field: type <b>Text</b>, name it <b><code>html</code></b> (lowercase), and set its value to the <b>JavaScript result</b>. Leave the existing <code>url</code> and <code>file</code> fields as they are. Sharing a bare link from another app still works: the JavaScript is skipped and no HTML is sent.</li>
          </ol>
        </section>

        <section className="sc-card">
          <p className="sc-kicker">Build the Shortcut</p>
          <ol className="sc-steps">
            <li>Open <b>Shortcuts</b>, tap <b>+</b>, and name it <b>Send to Vellum</b>.</li>
            <li>Tap the <b>ⓘ</b> button and switch on <b>Show in Share Sheet</b>. Under <b>Receive</b>, keep <b>URLs</b>, <b>Text</b>, <b>Safari web pages</b> and <b>Images</b>, and also switch on <b>Files</b> and <b>PDFs</b> (that is how a book comes in).</li>
            <li>Add an <b>If</b> action: if <b>Shortcut Input</b> has any <b>Safari web pages</b>. Inside it, add <b>Run JavaScript on Web Page</b>. Its input is the Safari web page from Shortcut Input, and the script is the same one above (<code>completion(document.documentElement.outerHTML);</code>). The first time, iOS will ask to allow running JavaScript on web pages. Allow it.</li>
            <li>Add the action <b>Get Contents of URL</b> (after the If, not inside it). Set the URL to
              <span className="sc-copyline"><code data-testid="sc-endpoint">{endpoint}</code><button type="button" className="quiet" onClick={() => void doCopy("url", endpoint)}>{copied === "url" ? "Copied" : "Copy"}</button></span>
            </li>
            <li>Tap <b>Show More</b>. Set <b>Method</b> to <b>POST</b>. Under <b>Headers</b>, add <b>Authorization</b> and paste the header value from above (it starts with <code>Bearer</code>).</li>
            <li>Set <b>Request Body</b> to <b>Form</b>. Tap <b>Add new field</b>, choose <b>Text</b>, name it <b><code>url</code></b> (lowercase), and set its value to <b>Shortcut Input</b>. Then add another Text field named <b><code>html</code></b>, and set its value to the <b>JavaScript result</b>. When you share from Safari, Vellum uses that page if the server is blocked. Sharing a bare link from another app still works, with no HTML. Not <b>File</b> for the <code>url</code> field: from Safari that sends only the page title.</li>
            <li>To share photos and books too, you must add a third field: choose <b>File</b>, name it <b><code>file</code></b>, and set its value to <b>Shortcut Input</b>. Keep the <code>url</code> and <code>html</code> text fields as well (do not change them to File). Without the File field, sharing an EPUB from the Files app only sends the book's name, not the file itself.</li>
            <li>Add <b>Get Dictionary Value</b>: get the value for <b>message</b> in <b>Contents of URL</b>. Then add <b>Show Notification</b> with that <b>Dictionary Value</b>.</li>
            <li>Done. In Safari, Photos or any app, tap <b>Share</b> › <b>Send to Vellum</b>. Articles and books go to your Library; a quote, idea, photo or other file waits in your Vault inbox.</li>
            <li><b>Sharing a book.</b> From the <b>Files</b> app (iCloud Drive › Books, if your books sync there), touch and hold an EPUB, tap <b>Share</b> › <b>Send to Vellum</b>. It lands in your Library with its cover. Sharing from <b>Apple Books</b> sends only the title and author, never the file: Vellum adds the book to your Library as <b>No file yet</b>, and you tap it to <b>Add the EPUB</b>. (If you later share the EPUB itself, it fills that book in.)</li>
          </ol>
          <p className="sc-hint">Lost a phone? Revoke its key above: the Shortcut stops working at once and nothing else changes.</p>
        </section>
      </main>
    </div>
  );
}
