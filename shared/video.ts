/** YouTube links: the video id, an optional start time, and the first YouTube link inside some text. */

export function youtubeId(raw: string): string | null {
  let url: URL;
  try { url = new URL(String(raw).trim()); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  let id = "";
  if (host === "youtu.be") id = url.pathname.slice(1).split("/")[0];
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (url.pathname === "/watch") id = url.searchParams.get("v") || "";
    else id = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?]+)/)?.[1] || "";
  }
  return /^[\w-]{11}$/.test(id) ? id : null;
}

/** Seconds from "t=90", "t=1m30s" or "start=90"; 0 when none. */
export function youtubeStart(raw: string): number {
  let url: URL;
  try { url = new URL(String(raw).trim()); } catch { return 0; }
  const value = url.searchParams.get("t") || url.searchParams.get("start") || "";
  if (/^\d+$/.test(value)) return Math.min(Number(value), 86400);
  const parts = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
  if (!parts || !value) return 0;
  return Math.min(Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0), 86400);
}

/** The first YouTube link written in a piece of text, or null. */
export function youtubeUrlIn(text: string): string | null {
  for (const match of String(text).matchAll(/https?:\/\/[^\s<>"')]+/g)) if (youtubeId(match[0])) return match[0];
  return null;
}
