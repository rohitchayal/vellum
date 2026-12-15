import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { decodeStroke, strokePath, strokeWidth, type Ink } from "../../shared/ink";
import { groupBySource, vaultMarkdownFiles, type VaultItem } from "../../shared/vault";
import { materialize, type SyncRecord } from "../../shared/sync";
import { getFigureInk, getHighlightRaw, getMarginInk, getPage, getSettings, listAllHighlights, listPages, putPage, listAllInk, listBooks, putBook, putFigureInk, putHighlight, putMarginInk, stamp, type BookRecord } from "../storage/db";
import type { FigureInk } from "../../shared/figures";
import type { MarginInk } from "../../shared/margins";
import type { PageRecord } from "../../shared/tagPages";

/**
 * Export: a zip with one Markdown page per book (Logseq and Obsidian friendly), PNGs of handwriting,
 * and the whole Vault as JSON. Import takes that JSON (or the server's store export) back.
 */

export const EXPORT_FORMAT = "vellum-vault-1";

export type VaultExport = {
  format: typeof EXPORT_FORMAT;
  exportedAt: string;
  origin: string;
  books: BookRecord[];
  highlights: VaultItem[];
  settings: Record<string, unknown>;
  /** Pencil ink: drawn on figures, and written in margin mode (raw strokes; older exports have neither). */
  figureInk?: FigureInk[];
  marginInk?: MarginInk[];
  /** Tag pages: writing, placed cards, hidden and dismissed notes (older exports have none). */
  tagPages?: PageRecord[];
};

/** A handwritten note drawn on a canvas, as PNG bytes. */
export async function renderInkPng(ink: Ink): Promise<Uint8Array | null> {
  if (!ink.strokes.length || typeof document === "undefined") return null;
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(8, Math.ceil(ink.w * scale));
  canvas.height = Math.max(8, Math.ceil(ink.h * scale));
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = "#1f2430";
  context.lineCap = "round";
  context.lineJoin = "round";
  for (const encoded of ink.strokes) {
    const points = decodeStroke(encoded);
    if (!points.length) continue;
    context.lineWidth = strokeWidth(points) * scale;
    context.stroke(new Path2D(strokePath(points, scale)));
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

export async function collectVault(): Promise<VaultExport> {
  const [books, highlights, settings, ink] = await Promise.all([listBooks(), listAllHighlights(), getSettings(), listAllInk()]);
  return { format: EXPORT_FORMAT, exportedAt: new Date().toISOString(), origin: window.location.origin, books, highlights, settings: settings as never, figureInk: ink.figures, marginInk: ink.margins, tagPages: await listPages() };
}

export async function buildVaultZip(data?: VaultExport): Promise<{ bytes: Uint8Array; name: string; pages: number; images: number }> {
  const vault = data || (await collectVault());
  const titles = new Map(vault.books.map((book) => [book.id, { title: book.title, author: book.author, kind: book.kind || "book", url: book.url }] as const));
  const sources = groupBySource(vault.highlights, titles);
  const files: Record<string, Uint8Array> = {};
  const inkImages = new Map<string, string>();
  for (const item of vault.highlights) {
    if (!item.ink?.strokes.length) continue;
    const png = await renderInkPng(item.ink);
    if (png) {
      files[`assets/${item.id}.png`] = png;
      inkImages.set(item.id, `../assets/${item.id}.png`);
    }
  }
  const pages = vaultMarkdownFiles(sources, vault.origin, { inkImages });
  for (const [name, text] of Object.entries(pages)) files[`pages/${name}`] = strToU8(text);
  files["vellum-vault.json"] = strToU8(JSON.stringify(vault, null, 2));
  files["README.txt"] = strToU8("Vellum Vault export.\n\npages/   one Markdown page per book or article (Logseq or Obsidian: open this folder as a vault/graph)\nassets/  PNGs of handwritten notes, linked from the pages\nvellum-vault.json  everything, for restoring with Import in Vellum\n");
  const day = new Date().toISOString().slice(0, 10);
  return { bytes: zipSync(files, { level: 6 }), name: `vellum-vault-${day}.zip`, pages: Object.keys(pages).length, images: inkImages.size };
}

export function saveFile(name: string, data: Blob) {
  const url = URL.createObjectURL(data);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function exportVault(): Promise<{ pages: number; images: number; entries: number }> {
  const vault = await collectVault();
  const { bytes, name, pages, images } = await buildVaultZip(vault);
  saveFile(name, new Blob([bytes as BlobPart], { type: "application/zip" }));
  return { pages, images, entries: vault.highlights.length };
}

type Parsed = { books: BookRecord[]; highlights: VaultItem[]; settings?: Record<string, unknown>; figureInk?: FigureInk[]; marginInk?: MarginInk[]; tagPages?: PageRecord[] };

/** Accepts Vellum's own export (.json or the .zip) and the server's store export. */
export function parseImport(text: string): Parsed {
  const data = JSON.parse(text) as Record<string, unknown>;
  if (data.format === EXPORT_FORMAT) return { books: (data.books as BookRecord[]) || [], highlights: (data.highlights as VaultItem[]) || [], settings: data.settings as Record<string, unknown>, figureInk: (data.figureInk as FigureInk[]) || [], marginInk: (data.marginInk as MarginInk[]) || [], tagPages: (data.tagPages as PageRecord[]) || [] };
  if (data.format === "vellum-store-1") {
    const records = (data.records as SyncRecord[]) || [];
    const books: BookRecord[] = [];
    const highlights: VaultItem[] = [];
    const figureInk: FigureInk[] = [];
    const marginInk: MarginInk[] = [];
    const tagPages: PageRecord[] = [];
    let settings: Record<string, unknown> | undefined;
    for (const record of records) {
      const row = materialize<Record<string, unknown>>(record.id, record.f);
      if (record.kind === "book") books.push(row as never);
      else if (record.kind === "highlight" && !row.deleted) highlights.push(row as never);
      else if (record.kind === "settings") { delete row.id; settings = row; }
      else if (record.kind === "figure-ink" && !row.deleted) figureInk.push(row as never);
      else if (record.kind === "margin-ink" && !row.deleted) marginInk.push(row as never);
      else if (record.kind === "page" && !row.deleted) tagPages.push(row as never);
    }
    return { books, highlights, settings, figureInk, marginInk, tagPages };
  }
  throw new Error("That file is not a Vellum export.");
}

export async function readImportFile(file: File): Promise<Parsed> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const entries = unzipSync(bytes, { filter: (entry) => entry.name === "vellum-vault.json" });
    const json = entries["vellum-vault.json"];
    if (!json) throw new Error("This zip has no vellum-vault.json.");
    return parseImport(strFromU8(json));
  }
  return parseImport(strFromU8(bytes));
}

/**
 * Restore. An entry that is missing here, or was deleted here, comes back; one that exists is replaced only if the file's copy
 * is newer. Books are added if absent. Everything goes through the normal write path, so it syncs to the other devices.
 */
export async function importVault(parsed: Parsed): Promise<{ restored: number; updated: number; skipped: number; books: number }> {
  const out = { restored: 0, updated: 0, skipped: 0, books: 0 };
  const have = new Set((await listBooks()).map((book) => book.id));
  for (const book of parsed.books) {
    if (!book?.id || have.has(book.id)) continue;
    await putBook(book);
    out.books++;
  }
  for (const entry of parsed.highlights) {
    if (!entry?.id || !entry.bookId) continue;
    const existing = await getHighlightRaw(entry.id);
    const { deleted: _gone, ...clean } = entry;
    void _gone;
    if (!existing || existing.deleted) {
      await putHighlight({ ...clean, updatedAt: stamp() });
      out.restored++;
    } else if ((entry.updatedAt || entry.createdAt || 0) > (existing.updatedAt || existing.createdAt || 0)) {
      await putHighlight({ ...clean });
      out.updated++;
    } else out.skipped++;
  }
  // Ink comes back the same way: missing or older here, the file's copy wins.
  const newer = (a?: { updatedAt?: number; createdAt?: number; deleted?: boolean }, b?: { updatedAt?: number; createdAt?: number }) => !a || a.deleted || (b?.updatedAt || b?.createdAt || 0) > (a.updatedAt || a.createdAt || 0);
  for (const ink of parsed.figureInk || []) {
    if (!ink?.id || !ink.bookId || !Array.isArray(ink.strokes)) continue;
    if (newer(await getFigureInk(ink.id), ink)) await putFigureInk({ ...ink, deleted: undefined, updatedAt: stamp() });
  }
  for (const ink of parsed.marginInk || []) {
    if (!ink?.id || !ink.bookId || !Array.isArray(ink.strokes)) continue;
    if (newer(await getMarginInk(ink.id), ink)) await putMarginInk({ ...ink, deleted: undefined, updatedAt: stamp() });
  }
  for (const page of parsed.tagPages || []) {
    if (!page?.id || !page.key) continue;
    if (newer(await getPage(page.id), page)) await putPage({ ...page, deleted: undefined, updatedAt: stamp() });
  }
  if (parsed.figureInk?.length) window.dispatchEvent(new CustomEvent("vellum:figures"));
  if (parsed.marginInk?.length) window.dispatchEvent(new CustomEvent("vellum:margins"));
  // Screens listen for this to reload (the same signal as changes arriving from another device).
  window.dispatchEvent(new CustomEvent("vellum:synced", { detail: { books: out.books > 0, highlights: out.restored + out.updated > 0, pages: Boolean(parsed.tagPages?.length) } }));
  return out;
}
