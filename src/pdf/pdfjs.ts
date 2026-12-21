import { DEMO, demoRoot } from "../demo/demo";
/**
 * pdf.js, loaded only when a PDF is added or opened (never on the Library's first paint). The parser runs in its
 * own worker; fonts, CMaps and image decoders are fetched from /pdfjs/ only if a file needs them.
 */
import type { PDFDocumentProxy } from "pdfjs-dist";

type PdfJs = typeof import("pdfjs-dist");
let loading: Promise<PdfJs> | null = null;

export function loadPdfJs(): Promise<PdfJs> {
  if (!loading) {
    loading = Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]).then(([lib, worker]) => {
      lib.GlobalWorkerOptions.workerSrc = (worker as { default: string }).default;
      return lib;
    }).catch((error) => {
      loading = null;
      throw error;
    });
  }
  return loading;
}

/** Warm the code (and the service-worker cache) in idle time when the Library holds a PDF, so opening one is quick and works offline. */
export function prefetchPdfJs(): void {
  const run = () => void loadPdfJs().catch(() => undefined);
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout: 8000 });
  else setTimeout(run, 3000);
}

export class PdfOpenError extends Error {}

/** Open PDF bytes. The buffer is copied first: pdf.js transfers it to the worker. */
export async function openPdf(bytes: ArrayBuffer): Promise<PDFDocumentProxy> {
  const lib = await loadPdfJs();
  try {
    const task = lib.getDocument({
      data: new Uint8Array(bytes.slice(0)),
      cMapUrl: (DEMO ? demoRoot : "/") + "pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: (DEMO ? demoRoot : "/") + "pdfjs/standard_fonts/",
      wasmUrl: (DEMO ? demoRoot : "/") + "pdfjs/wasm/",
      iccUrl: (DEMO ? demoRoot : "/") + "pdfjs/iccs/",
      enableXfa: false,
      // Keep memory low on phones: decoded images are not cached across pages.
      maxImageSize: 64 * 1024 * 1024,
    });
    return await task.promise;
  } catch (error) {
    const name = (error as { name?: string })?.name || "";
    if (name === "PasswordException") throw new PdfOpenError("This PDF is protected with a password. Remove the password and add it again.");
    if (name === "InvalidPDFException") throw new PdfOpenError("This file isn't a valid PDF (it may be damaged).");
    throw new PdfOpenError("This PDF could not be opened.");
  }
}

export type PdfMeta = { title?: string; author?: string; pages: number };

export async function readMeta(doc: PDFDocumentProxy): Promise<PdfMeta> {
  let title: string | undefined;
  let author: string | undefined;
  try {
    const meta = await doc.getMetadata();
    const info = (meta.info || {}) as { Title?: string; Author?: string };
    title = meta.metadata?.get("dc:title") || info.Title;
    author = meta.metadata?.get("dc:creator") || info.Author;
    if (Array.isArray(author)) author = author.join(", ");
  } catch { /* no metadata */ }
  return { title: typeof title === "string" ? title : undefined, author: typeof author === "string" ? author : undefined, pages: doc.numPages };
}

/** Page 1 as a JPEG for the Library cover (about 2× a cover's on-screen width, so it is sharp on Retina). */
export async function renderCover(doc: PDFDocumentProxy, width = 440): Promise<Blob | null> {
  const page = await doc.getPage(1);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: width / base.width });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) return null;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, canvas, viewport }).promise;
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.84));
  canvas.width = 0;
  canvas.height = 0;
  page.cleanup();
  return blob;
}

export type OutlineEntry = { title: string; page: number; depth: number };

/** The PDF's bookmarks, flattened, each with its 0-based page. Entries that point nowhere are left out. */
export async function readOutline(doc: PDFDocumentProxy, maxEntries = 400): Promise<OutlineEntry[]> {
  const out: OutlineEntry[] = [];
  let outline: Awaited<ReturnType<PDFDocumentProxy["getOutline"]>> | null = null;
  try { outline = await doc.getOutline(); } catch { return out; }
  if (!outline) return out;
  const walk = async (items: NonNullable<typeof outline>, depth: number) => {
    for (const item of items) {
      if (out.length >= maxEntries) return;
      let page = -1;
      try {
        const dest = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
        if (Array.isArray(dest) && dest[0] != null) {
          page = typeof dest[0] === "number" ? dest[0] : await doc.getPageIndex(dest[0] as never);
        }
      } catch { /* broken bookmark */ }
      const title = (item.title || "").trim();
      if (page >= 0 && title) out.push({ title, page, depth });
      if (item.items?.length && depth < 3) await walk(item.items, depth + 1);
    }
  };
  await walk(outline, 0);
  return out;
}
