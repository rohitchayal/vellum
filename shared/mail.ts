/** Email to Vellum: what a received message is, and which card(s) it becomes. Pure, for tests. */

export type Address = { name: string; email: string };

/** "Rohit C <me@x.com>" or "me@x.com" → name and lower-cased address. */
export function parseAddress(raw: string | undefined | null): Address | null {
  const text = String(raw || "").trim();
  if (!text) return null;
  const angle = text.match(/^(.*?)<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/);
  const email = (angle ? angle[2] : text.match(/^[^\s<>"]+@[^\s<>"]+$/)?.[0] || "").toLowerCase();
  if (!email) return null;
  return { name: (angle ? angle[1] : "").replace(/^["'\s]+|["'\s]+$/g, "").slice(0, 120), email };
}

/** The comma-separated allowlist, lower-cased. An entry is an address or "@domain". */
export function parseAllowlist(raw: string | undefined | null): string[] {
  return String(raw || "").split(/[\s,;]+/).map((entry) => entry.trim().toLowerCase()).filter(Boolean);
}

/** Only an exact sender address (or an explicit @domain entry) passes. An empty allowlist lets nobody in. */
export function senderAllowed(from: string | undefined | null, allow: string[]): boolean {
  const sender = parseAddress(from);
  if (!sender || !allow.length) return false;
  const domain = sender.email.slice(sender.email.lastIndexOf("@"));
  return allow.some((entry) => entry === sender.email || (entry.startsWith("@") && entry === domain));
}

/** "Fwd: Re: Fw: Read this" → "Read this" */
export function cleanSubject(subject: string | undefined | null): string {
  let text = String(subject || "").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 6; i++) {
    const next = text.replace(/^(?:re|fwd?|aw|wg|tr)\s*:\s*/i, "");
    if (next === text) break;
    text = next;
  }
  return text.slice(0, 300);
}

const URL_IN_TEXT = /https?:\/\/[^\s<>"')\]]+/gi;
const trimUrl = (url: string) => url.replace(/[.,;:!?]+$/, "");

/** The words the reader wrote or forwarded: no quoted replies, no mobile or "--" signature, no forward banner. */
export function plainBody(raw: string | undefined | null): string {
  const lines = String(raw || "").replace(/\r/g, "").replace(/\u00a0/g, " ").split("\n");
  const kept: string[] = [];
  for (const line of lines) {
    if (/^\s*-- ?$/.test(line)) break;
    if (/^\s*on .{6,120}wrote:\s*$/i.test(line)) break;
    if (/^\s*-{2,}\s*original message\s*-{2,}\s*$/i.test(line)) break;
    if (/^\s*>/.test(line)) continue;
    if (/^\s*-{3,}\s*forwarded message\s*-{3,}\s*$/i.test(line)) continue;
    kept.push(line.replace(/[ \t]+$/g, ""));
  }
  let text = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  text = text.replace(/\n*\s*(?:sent from my (?:iphone|ipad|android[^\n]*|mobile[^\n]*)|get outlook for [^\n]*|sent from mail for windows)\s*$/i, "").trim();
  return text;
}

/** The sender of a forwarded message, read from the "From:" line of the forwarded header block. */
export function forwardedFrom(text: string | undefined | null): Address | null {
  const match = String(text || "").match(/(?:^|\n)\s*From:\s*([^\n]{3,200})/i);
  return match ? parseAddress(match[1]) : null;
}

export const words = (text: string) => (text.match(/\S+/g) || []).length;

export type MailPlan =
  | { kind: "link"; url: string; subject: string; rest: string }
  | { kind: "article" }
  | { kind: "note"; text: string };

type Headers = Record<string, string | undefined>;
const header = (headers: Headers | undefined, name: string) => {
  if (!headers) return "";
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? String(headers[key] || "") : "";
};

export function linkCount(html: string | undefined | null): number {
  return (String(html || "").match(/<a\s[^>]*href=/gi) || []).length;
}

/**
 * What the message is.
 *  - mostly one link (a link and up to ~200 characters around it) → a link card,
 *  - a long HTML message that reads like a newsletter (a mailing-list header, several links, or a forward) → an article
 *    in the library, plus a card in the Inbox,
 *  - anything else → a note: the subject, then the body.
 */
export function planMail(input: { subject?: string; text?: string; html?: string; headers?: Headers; textFromHtml?: string }): MailPlan {
  const subject = cleanSubject(input.subject);
  const body = plainBody(input.text || input.textFromHtml || "");
  const urls = [...new Set((body.match(URL_IN_TEXT) || []).map(trimUrl))];
  if (urls.length === 1 && body.length - urls[0].length <= 200) {
    const rest = body.replace(URL_IN_TEXT, "").replace(/\s+/g, " ").trim();
    return { kind: "link", url: urls[0], subject: subject.includes(urls[0]) ? "" : subject, rest };
  }
  if (!body) {
    const only = trimUrl(subject.match(URL_IN_TEXT)?.[0] || "");
    if (only && subject.length - only.length <= 40) return { kind: "link", url: only, subject: "", rest: "" };
  }
  const count = words(body);
  const list = Boolean(header(input.headers, "list-unsubscribe") || header(input.headers, "list-id"));
  const forwarded = /^(?:fwd?|tr|wg)\s*:/i.test(String(input.subject || "").trim()) || /forwarded message/i.test(String(input.text || ""));
  if (input.html && count >= 120 && (count >= 500 || list || linkCount(input.html) >= 3 || forwarded)) return { kind: "article" };
  const text = [subject, body].filter(Boolean).join(body && subject ? "\n\n" : "").slice(0, 20_000);
  return { kind: "note", text };
}

/** Sender label kept on the card ("Shared from …"): the display name if the mail has one, else the address. */
export function senderLabel(from: string | undefined | null): string {
  const sender = parseAddress(from);
  return sender ? sender.name || sender.email : "";
}
