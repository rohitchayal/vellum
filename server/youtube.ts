/**
 * YouTube links saved to the Inbox: YouTube's page often gives only "- YouTube" as its title, so the real video
 * title comes from YouTube's oEmbed (no key). Existing cards titled "- YouTube" are fixed once at startup.
 */
import type { Store } from "./store";
import { materialize } from "../shared/sync";

const HOSTS = new Set(["youtube.com", "m.youtube.com", "youtu.be", "music.youtube.com", "youtube-nocookie.com"]);

export function isYouTube(url: string): boolean {
  try { return HOSTS.has(new URL(url).hostname.replace(/^www\./, "")); } catch { return false; }
}

export async function youtubeTitle(url: string): Promise<string | null> {
  if (!isYouTube(url)) return null;
  try {
    const response = await fetch("https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent(url), { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    const data = (await response.json()) as { title?: string };
    const title = (data.title || "").replace(/\s+/g, " ").trim();
    return title && title !== "- YouTube" ? title.slice(0, 300) : null;
  } catch {
    return null;
  }
}

const badTitle = (text: unknown) => typeof text === "string" && /^\s*-?\s*YouTube\s*$/i.test(text);

/** Only Inbox link cards whose title is "- YouTube" (or "YouTube") and whose URL is YouTube; only their text changes. Safe to run again. */
export async function backfillYouTubeTitles(store: Store, lookup: (url: string) => Promise<string | null> = youtubeTitle): Promise<number> {
  let fixed = 0;
  for (const record of store.all()) {
    if (record.kind !== "highlight") continue;
    const row = materialize<Record<string, unknown>>(record.id, record.f);
    if (row.deleted || row.kind !== "link" || !badTitle(row.text) || typeof row.url !== "string" || !isYouTube(row.url)) continue;
    const title = await lookup(row.url);
    if (!title) continue;
    const now = Date.now();
    store.apply([{ kind: "highlight", id: record.id, f: { text: [title, now], updatedAt: [now, now] } }], now);
    fixed++;
  }
  if (fixed) console.log("[youtube] fixed " + fixed + " Inbox YouTube title(s)");
  return fixed;
}
