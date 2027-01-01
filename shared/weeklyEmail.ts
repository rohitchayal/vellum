/**
 * Weekly recap email: pure helpers (reply parsing, the plot-summary filter fallback, the email HTML).
 * The look and wording follow the approved mockup (v2, 30 Dec 2026).
 */

import { plainBody } from "./mail";

// ---------------------------------------------------------------- reply parsing

export type ReplyCommand = { kind: "comment"; n: number; text: string } | { kind: "delete"; n: number };
export type ParsedReply = { ok: true; commands: ReplyCommand[] } | { ok: false; reason: string; line?: string };

/** The reader's own words from a reply: quoted earlier messages, signatures and "Sent from my iPhone" removed. */
export function replyBody(text: string): string {
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // "On Sun, 3 Jan 2027 at 09:00, Vellum <…> wrote:" sometimes wraps onto a second line.
    if (/^\s*(on|le)\s.{3,200}$/i.test(line) && !/wrote:|a écrit\s*:/i.test(line)) {
      const next = lines.slice(i + 1, i + 3).join(" ");
      if (/wrote:|a écrit\s*:/i.test(next) && line.length + next.length < 300) break;
    }
    if (/^\s*(on|le)\s.{3,200}(wrote|a écrit)\s*:\s*$/i.test(line)) break;
    if (/^\s*(from|de)\s*:\s*.+$/i.test(line) && lines.slice(i + 1, i + 4).some((l) => /^\s*(sent|date|to|subject|envoyé|à)\s*:/i.test(l))) break;
    if (/^\s*_{8,}\s*$/.test(line)) break;
    kept.push(line);
  }
  return plainBody(kept.join("\n"));
}

const COMMENT = /^\s*[\[(]?(\d{1,3})[\])]?\s*(?:::?|：)\s*(.*)$/;
const DELETE = /^\s*(?:delete|remove)\s*(?:item|note|#)?\s*[\[(]?(\d{1,3})[\])]?\s*[.!]?\s*$/i;
const DELETE_FIRST = /^\s*[\[(]?(\d{1,3})[\])]?\s*[:.\-]?\s*(?:delete|remove)\s*[.!]?\s*$/i;

/**
 * Reads a reply. Commands: "1: my comment" (a single colon, as in the mockup; "::" also works) and "delete 2".
 * Lines after a comment that are not commands continue that comment. Anything else makes the whole reply
 * unreadable, so nothing is changed on a guess.
 */
export function parseReply(text: string, noteCount: number): ParsedReply {
  const body = replyBody(text);
  const commands: ReplyCommand[] = [];
  let open: { kind: "comment"; n: number; text: string } | null = null;
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line) {
      if (open && open.text) open.text += "\n";
      continue;
    }
    const del = line.match(DELETE) || line.match(DELETE_FIRST);
    if (del) {
      open = null;
      commands.push({ kind: "delete", n: Number(del[1]) });
      continue;
    }
    const com = line.match(COMMENT);
    if (com) {
      open = { kind: "comment", n: Number(com[1]), text: com[2].trim() };
      commands.push(open);
      continue;
    }
    if (open) {
      open.text += (open.text && !open.text.endsWith("\n") ? "\n" : "") + line;
      continue;
    }
    return { ok: false, reason: "unreadable", line };
  }
  for (const c of commands) if (c.kind === "comment") c.text = c.text.trim();
  if (!commands.length) return { ok: false, reason: "empty" };
  if (commands.some((c) => c.kind === "comment" && !c.text)) return { ok: false, reason: "empty-comment" };
  const bad = commands.find((c) => !(c.n >= 1 && c.n <= noteCount));
  if (bad) return { ok: false, reason: "out-of-range", line: String(bad.n) };
  const deleted = new Set(commands.filter((c) => c.kind === "delete").map((c) => c.n));
  const clash = commands.find((c) => c.kind === "comment" && deleted.has(c.n));
  if (clash) return { ok: false, reason: "comment-and-delete", line: String(clash.n) };
  return { ok: true, commands };
}

// ---------------------------------------------------------------- plot-summary filter (fallback without AI)

export type FilterNote = { id: string; comment: string; passage?: string };

const FIRST_PERSON = /\b(i|i'm|i’ve|i've|me|my|mine|myself|we|our|us)\b/i;
const REACTION = /\b(crazy|wow|lol|haha|interesting|reminds?|reminded|wonder|maybe|perhaps|true|agree|love|hate|sad|beautiful|ironic|funny|strange|odd)\b|!/i;
const PRONOUN = /\b(he|she|him|his|her|hers|they|them|their|it|its)\b/gi;
const NARRATIVE = /\b(said|says|told|tells|asked|asks|went|goes|came|comes|left|leaves|never|did|didn't|was|were|had|has|felt|knew|saw|looked|thought|began|started|returned|married|died)\b/gi;

/**
 * Without AI: a note is left out only when its comment reads like a retelling of the book: it talks about the
 * characters in the third person, narrates what happened, and shows no opinion, question or idea of the reader's.
 * Everything else comes through.
 */
export function looksLikePlotSummary(comment: string): boolean {
  const text = comment.replace(/^\s*(->|→|-|•)\s*/, "").trim();
  if (!text) return false;
  const pronouns = (text.match(PRONOUN) || []).length;
  const narrative = (text.match(NARRATIVE) || []).length;
  if (pronouns < 2 || narrative < 1) return false;
  // Questions and first-person remarks are the reader's own, unless the "I" sits inside a retold thought.
  const own = text.replace(/\bwhat would i do\b/gi, "");
  if (FIRST_PERSON.test(own) || REACTION.test(own)) return false;
  return true;
}

// ---------------------------------------------------------------- rendering

export type EmailNote = {
  n: number;
  id: string;
  title: string;
  meta: string;
  date: string;
  quote: string;
  quoteBefore?: boolean;
  quoteAfter?: boolean;
  chapterNote?: boolean;
  comments: { label: string; text: string }[];
  followUp?: string;
  aiExcerpt?: string;
  revisit?: boolean;
};

export type WeeklyEmailData = {
  name: string;
  range: string;
  intro: string;
  notes: EmailNote[];
  revisit: EmailNote | null;
  stats: { notes: number; books: number; topLabel: string; topCount: number };
  preheader?: string;
};

const BG = "#efe4de";
const INK = "#221f1b";
const MUTED = "#665d54";
const CARD = "#fffcf8";
const LINE = "#e8ddd4";
const SERIF = "Newsreader, Georgia, 'Times New Roman', serif";
const SANS = "Outfit, -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif";

export const escapeHtml = (s: string) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
const e = escapeHtml;
const nl = (s: string) => e(s).replace(/\n/g, "<br>");
const table = (content: string, style = "", extra = "") =>
  '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" ' + extra + ' style="width:100%;border-collapse:separate;border-spacing:0;' + style + '">' + content + "</table>";
const row = (content: string, style = "", cls = "") => '<tr><td class="' + cls + '" style="' + style + '">' + content + "</td></tr>";

function doc(title: string, body: string, preheader = ""): string {
  return '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<meta name="color-scheme" content="light">\n<meta name="supported-color-schemes" content="light">\n<title>' + e(title) + "</title>\n" +
    "<!--[if mso]><style>table,td,div,p,h1,h2,a,span{font-family:Arial,sans-serif!important}</style><![endif]-->\n<style>\n" +
    '  @import url("https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;1,6..72,400;1,6..72,500&family=Outfit:wght@400;500;600;700&display=swap");\n' +
    "  @media only screen and (min-width:480px) {\n    .outer { padding:32px 20px !important; }\n    .hero { padding:32px 36px 34px !important; }\n    .cardpad { padding:24px 26px !important; }\n    .headline { font-size:52px !important; }\n  }\n</style>\n</head>\n" +
    '<body style="margin:0;padding:0;width:100%;background:' + BG + ";color:" + INK + ";font-family:" + SANS + ';-webkit-text-size-adjust:100%;">\n' +
    '<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">' + e(preheader) + "</div>\n" +
    table(row('<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" align="center" style="width:100%;max-width:600px;margin:0 auto;border-collapse:separate;border-spacing:0;">' + body + "</table>", "padding:12px 12px 24px;", "outer"), "background:" + BG + ";", 'bgcolor="' + BG + '"') +
    "\n</body>\n</html>";
}

function badge(n: number, revisit = false): string {
  const bg = revisit ? "#8a5c12" : "#302a24";
  const fg = revisit ? "#ffffff" : "#fffaf0";
  return '<td width="30" valign="middle" style="width:30px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" valign="middle" width="30" height="30" style="width:30px;height:30px;border-radius:15px;background:' + bg + ";color:" + fg + ";font-family:" + SANS + ';font-size:14px;line-height:30px;font-weight:600;text-align:center;">' + n + "</td></tr></table></td>";
}

function comment(text: string, label: string): string {
  return '<div style="margin-top:15px;"><div style="font-family:' + SANS + ";font-size:11px;line-height:16px;letter-spacing:.08em;text-transform:uppercase;color:#75695c;font-weight:600;margin:0 0 4px;\">" + e(label) + '</div><div style="font-family:' + SANS + ";font-size:15px;line-height:22px;color:" + INK + ';">' + nl(text) + "</div></div>";
}

function ai(text: string): string {
  return '<div style="margin-top:10px;">' + table(row('<div style="font-family:' + SANS + ';font-size:11px;line-height:16px;letter-spacing:.06em;text-transform:uppercase;color:#4e637c;font-weight:600;margin:0 0 5px;">&#10022; &nbsp;AI answer · excerpt</div><div style="font-family:' + SANS + ';font-size:14px;line-height:21px;color:#303a45;">' + nl(text) + "</div>", "padding:11px 12px;background:#edf2f8;border-left:3px solid #8296ad;border-radius:0 8px 8px 0;"), "", 'bgcolor="#edf2f8"') + "</div>";
}

const mark = (t: string) => '<span style="background-color:#ffedb0;color:#30281c;padding:1px 2px;-webkit-box-decoration-break:clone;box-decoration-break:clone;">' + t + "</span>";

function quote(note: EmailNote): string {
  const paras = note.quote.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const open = '<div style="border-left:3px solid #c08a2e;padding:1px 0 1px 12px;font-family:' + SERIF + ';font-size:20px;line-height:28px;letter-spacing:-.1px;color:#30281c;">';
  if (paras.length > 1) {
    return open + paras.map((p, j) => '<p style="margin:' + (j === paras.length - 1 ? "0" : "0 0 8px") + '">' + mark(nl(p)) + "</p>").join("") + "</div>";
  }
  const shown = (note.quoteBefore ? "… " : "") + e(note.quote.trim()) + (note.quoteAfter ? " …" : "");
  return open + mark(shown) + "</div>";
}

function card(note: EmailNote): string {
  const revisit = Boolean(note.revisit);
  let content = note.chapterNote ? "" : quote(note);
  for (const c of note.comments) content += comment(c.text, c.label);
  if (note.followUp) content += '<div style="margin-top:14px;font-family:' + SANS + ";font-size:14px;line-height:20px;color:" + MUTED + ';">You followed up: ' + nl(note.followUp) + "</div>";
  if (note.aiExcerpt) content += ai(note.aiExcerpt);
  if (revisit) content += '<div style="margin-top:15px;padding-top:13px;border-top:1px solid #ead8af;font-family:' + SERIF + ';font-style:italic;font-size:18px;line-height:24px;color:#76511b;">Does this still ring true for you?</div>';
  const head = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 ' + (note.chapterNote ? "12" : "17") + 'px;"><tr>' + badge(note.n, revisit) +
    '<td valign="middle" style="padding-left:10px;"><div style="font-family:' + SANS + ";font-size:14px;line-height:18px;font-weight:600;color:" + INK + ';">' + e(note.title) + '</div><div style="font-family:' + SANS + ";font-size:12px;line-height:17px;color:" + MUTED + ';">' + e(note.meta) + "</div></td>" +
    '<td valign="top" align="right" style="padding:2px 0 0 8px;white-space:nowrap;font-family:' + SANS + ";font-size:12px;line-height:17px;color:" + MUTED + ';">' + e(note.date) + "</td></tr></table>";
  const bg = revisit ? "#fff8e8" : CARD;
  const border = revisit ? "#e5d1a8" : "#e7d9cf";
  return row(table(row(head + content, "padding:16px 17px 17px;", "cardpad"), "background:" + bg + ";border:1px solid " + border + ";border-radius:16px;", 'bgcolor="' + bg + '"'), "padding:0 0 12px;");
}

function section(kicker: string, title: string, desc = ""): string {
  return row('<div style="font-family:' + SANS + ';font-size:11px;line-height:16px;letter-spacing:.13em;text-transform:uppercase;font-weight:600;color:#80591f;">' + e(kicker) + '</div><h2 style="margin:3px 0 0;font-family:' + SERIF + ';font-weight:400;font-size:29px;line-height:33px;letter-spacing:-.6px;color:' + INK + ';">' + e(title) + "</h2>" +
    (desc ? '<p style="margin:7px 0 0;font-family:' + SANS + ";font-size:14px;line-height:21px;color:" + MUTED + ';">' + desc + "</p>" : ""), "padding:24px 6px 14px;");
}

function stat(num: number, label: string): string {
  return '<td width="33.33%" align="left" valign="top" style="padding:0 4px 0 0;"><div style="font-family:' + SERIF + ';font-size:32px;line-height:34px;color:#f7d887;">' + num + '</div><div style="font-family:' + SANS + ';font-size:12px;line-height:17px;color:#e8ded2;margin-top:3px;">' + e(label) + "</div></td>";
}

function instruction(cmd: string, desc: string, last = false): string {
  const chip = cmd
    ? '<div style="display:inline-block;background:#f4e9d5;border-radius:8px;padding:5px 10px;margin:0 0 5px;font-family:' + SANS + ";font-size:16px;line-height:22px;font-weight:600;color:" + INK + ';">' + e(cmd) + "</div>"
    : '<div style="display:block;margin:0 0 3px;font-family:' + SANS + ";font-size:16px;line-height:22px;font-weight:600;color:" + INK + ';">Everything else stays</div>';
  return '<tr><td style="padding:12px 0;' + (last ? "" : "border-bottom:1px solid #e8ddd2;") + '">' + chip + '<div style="font-family:' + SANS + ";font-size:14px;line-height:20px;color:" + MUTED + ';margin-top:2px;">' + desc + "</div></td></tr>";
}

const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const word = (n: number) => words[n] || String(n);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const WEEKLY_SUBJECT = "The thoughts you stopped for";

export function renderWeeklyEmail(data: WeeklyEmailData): { subject: string; html: string; text: string } {
  const name = data.name || "Rohit";
  let b = row(table(row(
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="font-family:' + SERIF + ';font-size:30px;line-height:32px;letter-spacing:-1px;color:#fffaf0;font-weight:500;">Vellum</td><td align="right" style="font-family:' + SANS + ';font-size:11px;line-height:16px;letter-spacing:.12em;text-transform:uppercase;color:#e4d5c2;">Weekly recap</td></tr></table>' +
    '<div style="height:1px;background:#51483e;margin:22px 0 25px;line-height:1px;font-size:1px;">&nbsp;</div>' +
    '<div style="font-family:' + SANS + ';font-size:12px;line-height:18px;letter-spacing:.12em;text-transform:uppercase;color:#f0d48e;font-weight:500;">' + e(data.range) + "</div>" +
    '<h1 class="headline" style="margin:10px 0 18px;font-family:' + SERIF + ';font-size:45px;line-height:45px;letter-spacing:-1.5px;font-weight:400;color:#fffaf0;">The thoughts you<br><em style="font-style:italic;color:#f3d88e;">stopped for.</em></h1>' +
    '<p style="margin:0;font-family:' + SANS + ';font-size:16px;line-height:24px;color:#f1e9df;">' + e(data.intro) + "</p>" +
    '<div style="margin-top:25px;">' + table("<tr>" + stat(data.stats.notes, "selected notes") + stat(data.stats.books, data.stats.books === 1 ? "book" : "books") + stat(data.stats.topCount, data.stats.topLabel) + "</tr>") + "</div>",
    "padding:24px 22px 24px;", "hero"), "background:#2d2822;border-radius:18px;", 'bgcolor="#2d2822"'));

  const notes = data.notes;
  if (notes.length) {
    b += section("This week", "Straight from your reading", "Each note has a number. Reply with <strong>1: your comment</strong> to add a thought to that note, or <strong>delete 2</strong> to remove it.");
    const split = notes.length >= 6 ? 4 : notes.length;
    notes.slice(0, split).forEach((n) => { b += card(n); });
    const rest = notes.slice(split);
    if (rest.length) {
      b += row('<div style="font-family:' + SERIF + ';font-style:italic;font-size:22px;line-height:28px;color:#6d5942;text-align:center;">A little bookmark break.<br>' + cap(word(rest.length)) + " more save" + (rest.length === 1 ? "" : "s") + " below.</div>", "padding:12px 12px 24px;");
      rest.forEach((n) => { b += card(n); });
    }
  }
  if (data.revisit) {
    b += section("From a little further back", "One to read again", "You saved this earlier. Worth another look.");
    b += card({ ...data.revisit, revisit: true });
  }
  b += row(table(row(
    '<div style="font-family:' + SANS + ';font-size:11px;line-height:16px;letter-spacing:.13em;text-transform:uppercase;color:#80591f;font-weight:600;">Just hit Reply</div>' +
    '<h2 style="margin:5px 0 6px;font-family:' + SERIF + ';font-size:32px;line-height:35px;letter-spacing:-.7px;font-weight:400;color:' + INK + ';">A thought? Write back.</h2>' +
    '<p style="margin:0 0 6px;font-family:' + SANS + ";font-size:15px;line-height:22px;color:" + MUTED + ';">Reply to this email using the numbers above. You only need to reply if you want to add a comment or delete a note.</p>' +
    table(
      instruction("1: this reminds me of…", "<strong style=\"color:" + INK + ';">To add a comment:</strong> write the note’s number, then a colon (:), then your comment. This adds a comment to item 1. Anything already written there stays.') +
      instruction("delete 2", "<strong style=\"color:" + INK + ';">To delete:</strong> write delete followed by the note’s number. This moves item 2 to Recently deleted.') +
      instruction("", "Every item you don’t delete stays in your Vault. If you don’t reply at all, nothing changes.", true)) +
    '<div style="margin-top:8px;padding-top:15px;border-top:1px solid #e8ddd2;font-family:' + SANS + ";font-size:13px;line-height:20px;color:" + MUTED + ';">Deleted items stay in Recently deleted for 30 days, so you can restore them. We’ll send a quick confirmation after applying your reply. These numbers refer to this email only.</div>',
    "padding:23px 20px 21px;", "cardpad"), "background:" + CARD + ";border:1px solid #e7d9cf;border-radius:16px;", 'bgcolor="' + CARD + '"'), "padding:22px 0 0;");
  b += row('<div style="text-align:center;font-family:' + SERIF + ";font-size:24px;line-height:28px;letter-spacing:-.5px;color:" + INK + ';">Vellum</div><div style="text-align:center;margin-top:5px;font-family:' + SANS + ";font-size:12px;line-height:18px;color:" + MUTED + ';">A weekly letter from your second brain.<br>Happy reading, ' + e(name) + ".</div>", "padding:27px 12px 4px;");

  const textLines = ["Vellum · Weekly recap", data.range, "", "The thoughts you stopped for.", "", data.intro, ""];
  for (const n of [...notes, ...(data.revisit ? [{ ...data.revisit, revisit: true }] : [])]) {
    textLines.push(n.n + ". " + n.title + (n.meta ? " · " + n.meta : "") + " · " + n.date);
    if (!n.chapterNote && n.quote) textLines.push("  “" + n.quote.trim() + "”");
    for (const c of n.comments) textLines.push("  " + c.label + ": " + c.text);
    if (n.followUp) textLines.push("  You followed up: " + n.followUp);
    textLines.push("");
  }
  textLines.push("Reply with 1: your comment to add a comment to note 1, or delete 2 to move note 2 to Recently deleted.", "Everything else stays. These numbers refer to this email only.");
  return { subject: WEEKLY_SUBJECT, html: doc("Vellum — Your week in reading", b, data.preheader || ""), text: textLines.join("\n") };
}

export type ConfirmResult = { n: number; kind: "comment" | "delete" | "unchanged"; title: string; snippet: string; text?: string; detail?: string };

function shell(inner: string, heading: string, sub: string): string {
  const head = '<div style="font-family:' + SERIF + ';font-size:27px;line-height:30px;letter-spacing:-.8px;color:#fffaf0;">Vellum</div>' +
    '<div style="margin-top:20px;font-family:' + SANS + ';font-size:13px;line-height:18px;color:#e8ded2;">Re: ' + e(WEEKLY_SUBJECT) + "</div>" +
    '<h2 style="margin:5px 0 8px;font-family:' + SERIF + ';font-size:35px;line-height:37px;letter-spacing:-.8px;font-weight:400;color:#fffaf0;">' + heading + "</h2>" +
    '<div style="font-family:' + SANS + ';font-size:15px;line-height:22px;color:#f1e9df;">' + e(sub) + "</div>";
  const b = row(table(row(head, "padding:22px 20px 21px;background:#2d2822;border-radius:16px 16px 0 0;") + row(inner, "padding:5px 20px 20px;"), "background:" + CARD + ";border:1px solid #e7d9cf;border-radius:16px;overflow:hidden;", 'bgcolor="' + CARD + '"'), "padding:12px 0 0;");
  return doc("Vellum — " + WEEKLY_SUBJECT, b);
}

export function renderConfirmation(results: ConfirmResult[], name = "Rohit"): { subject: string; html: string; text: string } {
  const rowsHtml = results.map((r, i) => {
    const last = i === results.length - 1;
    const title = r.kind === "delete" ? "Moved to Recently deleted" : r.kind === "comment" ? "Comment added" : "No change";
    const detail = r.kind === "delete" ? e(r.title) + " · “" + e(r.snippet) + "”" : e(r.detail || "");
    const added = r.kind === "comment" && r.text ? '<div style="margin-top:10px;border-top:1px solid ' + LINE + ";padding-top:10px;font-family:" + SANS + ";font-size:14px;line-height:21px;color:" + INK + ';">“' + nl(r.text) + "”</div>" : "";
    return '<tr><td width="48" valign="top" style="width:48px;padding:15px 0;' + (last ? "" : "border-bottom:1px solid " + LINE + ";") + "font-family:" + SERIF + ";font-size:23px;line-height:25px;color:" + INK + ';font-weight:500;">' + r.n + "</td>" +
      '<td valign="top" style="padding:15px 0;' + (last ? "" : "border-bottom:1px solid " + LINE + ";") + '"><div style="font-family:' + SANS + ";font-size:15px;line-height:21px;font-weight:600;color:" + INK + ';">' + title + '</div><div style="font-family:' + SANS + ";font-size:14px;line-height:20px;color:" + MUTED + ';margin-top:2px;">' + detail + "</div>" + added + "</td></tr>";
  }).join("");
  const deleted = results.filter((r) => r.kind === "delete").map((r) => r.n);
  const foot = "All your other items remain in your Vault." + (deleted.length ? "<br>Changed your mind about " + deleted.join(", ") + "? You can restore " + (deleted.length === 1 ? "it" : "them") + " from Recently deleted for 30 days." : "");
  const inner = table(rowsHtml) + '<div style="margin-top:3px;padding:13px 14px;background:#f5ede5;border-radius:10px;font-family:' + SANS + ";font-size:13px;line-height:20px;color:" + MUTED + ';">' + foot + "</div>";
  const text = ["All done, " + name + ".", "", ...results.map((r) => r.n + ". " + (r.kind === "delete" ? "Moved to Recently deleted: " + r.title + " · “" + r.snippet + "”" : r.kind === "comment" ? "Comment added: “" + (r.text || "") + "”" : "No change: " + (r.detail || ""))), "", "All your other items remain in your Vault."].join("\n");
  return { subject: "Re: " + WEEKLY_SUBJECT, html: shell(inner, "All done, " + e(name) + ".", "Your second brain is up to date."), text };
}

export function renderHelp(reason: string, noteCount: number, name = "Rohit"): { subject: string; html: string; text: string } {
  const why = reason === "out-of-range" ? "One of the numbers isn’t in this email, which has notes 1 to " + noteCount + "."
    : reason === "comment-and-delete" ? "One note was both commented on and deleted in the same reply."
    : reason === "empty-comment" ? "A note number had no comment after the colon."
    : reason === "empty" ? "There was no command in the reply."
    : reason === "unmatched" ? "I couldn’t tell which weekly email this reply belongs to."
    : "I couldn’t read one of the lines.";
  const lines = [
    why + " Nothing was changed.",
    "",
    "To add a comment, write the note’s number, a colon, then your comment, for example:",
    "1: this reminds me of…",
    "",
    "To delete a note, write delete and its number, for example:",
    "delete 2",
    "",
    "Each command goes on its own line. Please reply to the weekly email itself, so the numbers match that email.",
  ];
  const inner = '<div style="padding:15px 0 5px;font-family:' + SANS + ";font-size:15px;line-height:22px;color:" + INK + ';">' + lines.map((l) => (l ? e(l) : "&nbsp;")).join("<br>") + "</div>";
  return { subject: "Re: " + WEEKLY_SUBJECT, html: shell(inner, "Nothing changed, " + e(name) + ".", "I couldn’t apply that reply."), text: ["Nothing changed, " + name + ".", "", ...lines].join("\n") };
}
