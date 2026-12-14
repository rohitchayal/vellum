/**
 * Photos of paper pages, read in the background on the server (Rohit, 14 Dec): he picks photos, they upload, done.
 * The app then only learns about pages that could not be read, when it opens or comes back to the foreground.
 */
import { toJpeg } from "./images";

export type FailedPage = { id: string; attempts: number; error: string | null; unreadable: boolean; createdAt: number };

/** Uploads each photo as a background job. Returns how many reached the server. */
export async function uploadPagePhotos(files: File[], progress?: (done: number) => void): Promise<number> {
  let sent = 0;
  for (const file of files) {
    const jpeg = await toJpeg(file, 2400, 0.86).catch(() => null);
    const body: Blob = jpeg || file;
    const response = await fetch("/api/page-jobs", { method: "POST", headers: { "content-type": body.type || "image/jpeg" }, body }).catch(() => null);
    if (response?.ok) sent++;
    progress?.(sent);
  }
  return sent;
}

export async function failedPages(): Promise<FailedPage[]> {
  const response = await fetch("/api/page-jobs").catch(() => null);
  if (!response?.ok) return [];
  const data = (await response.json().catch(() => ({}))) as { jobs?: (FailedPage & { state: string })[] };
  return (data.jobs || []).filter((job) => job.state === "failed");
}

export const retryPage = (id: string) => fetch("/api/page-jobs/" + encodeURIComponent(id) + "/retry", { method: "POST" }).catch(() => null);
export const pastePage = (id: string, text: string) => fetch("/api/page-jobs/" + encodeURIComponent(id) + "/paste", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) }).catch(() => null);
export const dismissPage = (id: string) => fetch("/api/page-jobs/" + encodeURIComponent(id), { method: "DELETE" }).catch(() => null);
