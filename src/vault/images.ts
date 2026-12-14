import type { Highlight } from "../storage/db";
import type { PhotoHighlight } from "../../shared/pagePhotos";

export type Scan = { text: string; title: string; author: string; kind: string };

export const fileUrl = (id: string, name: string) => `/api/files/${encodeURIComponent(id)}/${encodeURIComponent(name)}`;
/** What to show for an image card: the JPEG copy when there is one (a HEIC original shows only on Apple devices). */
export const shownImage = (item: Highlight) => fileUrl(item.id, item.preview || item.image || "");
export const isHeic = (mime?: string) => /image\/hei[cf]/i.test(mime || "");

async function decode(blob: Blob): Promise<HTMLImageElement | ImageBitmap | null> {
  try {
    if ("createImageBitmap" in window) return await createImageBitmap(blob);
  } catch {
    /* fall back to an <img> (Safari decodes HEIC there) */
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } catch {
    return null;
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/** A JPEG no larger than `max` px on its long edge, or null when this browser cannot decode the image (HEIC on Chrome). */
export async function toJpeg(source: Blob | HTMLImageElement, max = 2400, quality = 0.86): Promise<Blob | null> {
  const image = source instanceof Blob ? await decode(source) : source;
  if (!image) return null;
  const width = "naturalWidth" in image ? image.naturalWidth : image.width;
  const height = "naturalHeight" in image ? image.naturalHeight : image.height;
  if (!width || !height) return null;
  const scale = Math.min(1, max / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  try {
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
  } catch {
    return null;
  }
  return await new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), "image/jpeg", quality));
}

/** Keep a pasted or picked image as an Inbox card on the server. A HEIC photo becomes a JPEG where the browser can read it. */
export async function keepImage(picked: Blob, note: string): Promise<{ id: string; image: string; mime: string }> {
  // Some browsers leave a HEIC file's type empty.
  const name = (picked as File).name || "";
  const file = picked.type ? picked : new Blob([picked], { type: /\.heif$/i.test(name) ? "image/heif" : /\.hei[cf]$/i.test(name) ? "image/heic" : "image/jpeg" });
  const keepsAsIs = file.type === "image/gif";
  const jpeg = keepsAsIs ? null : await toJpeg(file);
  const body = jpeg || file;
  const mime = body.type || "image/jpeg";
  let response: Response;
  try {
    response = await fetch(`/api/inbox/image${note.trim() ? `?note=${encodeURIComponent(note.trim())}` : ""}`, { method: "POST", headers: { "content-type": mime }, body });
  } catch {
    throw new Error("Images need a connection. Try again when you are online.");
  }
  const data = (await response.json().catch(() => ({}))) as { id?: string; image?: string; message?: string };
  if (!response.ok || !data.id || !data.image) throw new Error(data.message || "The image could not be kept.");
  return { id: data.id, image: data.image, mime };
}

/** Read the text on a kept image (one Flash-Lite call, on tap). */
export async function readImage(item: Highlight): Promise<Scan> {
  let response: Response;
  try {
    response = await fetch("/api/scan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: item.id, name: item.image }) });
  } catch {
    throw new Error("Reading the text needs a connection.");
  }
  const data = (await response.json().catch(() => ({}))) as Partial<Scan> & { message?: string };
  if (!response.ok) throw new Error(data.message || "The text could not be read.");
  return { text: data.text || "", title: data.title || "", author: data.author || "", kind: data.kind || "other" };
}

/** Underlines and circled words on a kept photo of a paper page (one call): one highlight per underline. */
export async function readMarks(item: Highlight): Promise<{ highlights: PhotoHighlight[]; title: string; author: string }> {
  let response: Response;
  try {
    response = await fetch("/api/scan-marks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: item.id, name: item.image }) });
  } catch {
    throw new Error("Reading the page needs a connection.");
  }
  const data = (await response.json().catch(() => ({}))) as { highlights?: PhotoHighlight[]; title?: string; author?: string; message?: string };
  if (!response.ok) throw new Error(data.message || "This page could not be read.");
  return { highlights: Array.isArray(data.highlights) ? data.highlights : [], title: data.title || "", author: data.author || "" };
}

/** A JPEG copy of a HEIC original, made on a device that can show it, so laptops can show it too. */
export async function uploadPreview(item: Highlight, img: HTMLImageElement): Promise<string | null> {
  const jpeg = await toJpeg(img, 2000, 0.84);
  if (!jpeg) return null;
  const response = await fetch(fileUrl(item.id, "view.jpg"), { method: "PUT", body: jpeg }).catch(() => null);
  return response?.ok ? "view.jpg" : null;
}
