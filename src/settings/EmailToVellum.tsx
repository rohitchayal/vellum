import { useEffect, useState } from "react";

type Status = { enabled: boolean; address?: string; allow?: string[]; received?: number; lastAt?: number | null };
const CACHE = "vellum:mail-status";

function cached(): Status | null {
  try {
    const value = JSON.parse(localStorage.getItem(CACHE) || "null") as Status | null;
    return value?.enabled && value.address ? value : null;
  } catch {
    return null;
  }
}

/** Settings card: the private address that turns an email into a Vault Inbox card. Hidden until the server has one set up. */
export function EmailToVellum() {
  const [status, setStatus] = useState<Status | null>(cached);
  const [copied, setCopied] = useState<"" | "yes" | "failed">("");

  useEffect(() => {
    let live = true;
    fetch("/api/mail/status", { cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<Status>) : null))
      .then((body) => {
        if (!live || !body) return;
        try { localStorage.setItem(CACHE, JSON.stringify(body)); } catch { /* private mode */ }
        setStatus(body.enabled ? body : null);
      })
      .catch(() => { /* offline: keep what this device last saw */ });
    return () => { live = false; };
  }, []);

  if (!status?.enabled || !status.address) return null;
  const address = status.address;

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied("yes");
      window.setTimeout(() => setCopied(""), 2200);
    } catch {
      setCopied("failed");
    }
  }

  return (
    <section className="settings-card" data-testid="settings-email">
      <h2>Email to Vellum</h2>
      <p className="settings-text">Send or forward anything to this address. A note, a link, a newsletter or a photo shows up in your Vault Inbox on every device.</p>
      <div className="mail-row">
        <code className="mail-address" data-testid="mail-address">{address}</code>
        <button type="button" className="settings-action mail-copy" data-testid="mail-copy" onClick={() => void copy()}>{copied === "yes" ? "Copied" : "Copy"}</button>
      </div>
      {copied === "failed" ? <p className="settings-hint" role="status">Copy is blocked here: press and hold the address to select it.</p> : null}
      <p className="settings-hint" data-testid="mail-allow">Only mail from {(status.allow || []).join(", ")} is kept; everything else is dropped. Keep this address private.</p>
    </section>
  );
}
