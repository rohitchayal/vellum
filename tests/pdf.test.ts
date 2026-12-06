import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PDF_FILE, isPdfBytes, pdfIdFromDigest } from "../shared/pdfDoc";
import { cleanPdfAuthor, cleanPdfTitle, pdfInfo, titleFromFilename } from "../shared/pdfMeta";
import { importPdfBook } from "../server/pdf";
import { Store, StoreError } from "../server/store";
import { mergeRects, pdfProgress } from "../src/pdf/place";
import { contentNames, mainFile } from "../src/library/importArticle";

const harbour = new Uint8Array(readFileSync("e2e/pdf/harbour.pdf"));
const mixed = new Uint8Array(readFileSync("e2e/pdf/mixed.pdf"));
const dirs: string[] = [];
function store() {
  const dir = mkdtempSync(join(tmpdir(), "vellum-pdf-"));
  dirs.push(dir);
  return new Store(dir);
}
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe("PDF bytes and names", () => {
  it("recognises a PDF by its header, even after a little junk", () => {
    expect(isPdfBytes(harbour)).toBe(true);
    expect(isPdfBytes(new TextEncoder().encode("\n\n%PDF-1.7\n"))).toBe(true);
    expect(isPdfBytes(new TextEncoder().encode("PK\u0003\u0004 an epub"))).toBe(false);
    expect(isPdfBytes(new Uint8Array())).toBe(false);
  });

  it("makes a readable title from a file name", () => {
    expect(titleFromFilename("Deep_Work-notes (1).pdf")).toBe("Deep Work-notes");
    expect(titleFromFilename("/tmp/x/Report.PDF")).toBe("Report");
    expect(titleFromFilename("")).toBe("Untitled PDF");
  });

  it("keeps a real title and drops exporter junk", () => {
    expect(cleanPdfTitle("The Harbour Ledger", "x.pdf")).toBe("The Harbour Ledger");
    expect(cleanPdfTitle("Microsoft Word - Quarterly plan.docx", "plan_v2.pdf")).toBe("plan v2");
    expect(cleanPdfTitle("Microsoft Word - Quarterly plan", "plan_v2.pdf")).toBe("Quarterly plan");
    expect(cleanPdfTitle("untitled", "Notes.pdf")).toBe("Notes");
    expect(cleanPdfTitle("main.tex", "paper.pdf")).toBe("paper");
    expect(cleanPdfTitle(undefined, "paper.pdf")).toBe("paper");
    expect(cleanPdfAuthor("  Ada  Testwright ")).toBe("Ada Testwright");
    expect(cleanPdfAuthor("Administrator")).toBe("");
  });

  it("reads title, author and pages without a PDF engine", () => {
    expect(pdfInfo(harbour)).toMatchObject({ title: "The Harbour Ledger", pages: 13 });
    expect(pdfInfo(mixed)).toEqual({ title: "Mixed Sizes", author: "Vellum Tests", pages: 3 });
    // UTF-16 hex and escaped literal strings, as some exporters write them.
    const hex = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Title <FEFF00480069> /Author (O\\(K\\) \\303\\251) >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 7 >> endobj");
    expect(pdfInfo(hex)).toEqual({ title: "Hi", author: "O(K) é", pages: 7 });
    expect(pdfInfo(new TextEncoder().encode("%PDF-1.5 compressed everything"))).toEqual({ title: undefined, author: undefined, pages: undefined });
  });

  it("names the files of each kind of library item", () => {
    expect(mainFile({ kind: "pdf" })).toBe(PDF_FILE);
    expect(mainFile({ kind: "book" })).toBe("book.epub");
    expect(mainFile({ kind: "article" })).toBe("article.html");
    expect(contentNames({ kind: "pdf", coverMime: "image/jpeg" })).toEqual([PDF_FILE, "cover"]);
    expect(contentNames({ kind: "pdf" })).toEqual([PDF_FILE]);
  });
});

describe("importPdfBook (Share sheet / server side)", () => {
  it("stores the file and a synced book record, with the same id the app uses", () => {
    const db = store();
    const result = importPdfBook(db, harbour, "harbour.pdf", 1000);
    const id = pdfIdFromDigest(createHash("sha256").update(harbour).digest("hex"));
    expect(result).toEqual({ id, title: "The Harbour Ledger", author: "", existed: false, pages: 13 });
    expect(db.fileInfo(id, PDF_FILE)?.size).toBe(harbour.byteLength);
    const record = db.all().find((row) => row.kind === "book" && row.id === id)!;
    const value = (name: string) => record.f[name]?.[0];
    expect(value("kind")).toBe("pdf");
    expect(value("title")).toBe("The Harbour Ledger");
    expect(value("pages")).toBe(13);
    expect(value("fileSize")).toBe(harbour.byteLength);
    expect(value("metaFrom")).toBe("server");
    expect(value("progress")).toBe(0);
  });

  it("keeps one book when the same PDF is shared twice", () => {
    const db = store();
    const first = importPdfBook(db, mixed, "a.pdf", 1000);
    const again = importPdfBook(db, mixed, "b.pdf", 2000);
    expect(again).toMatchObject({ id: first.id, existed: true });
    expect(db.counts().book).toBe(1);
  });

  it("brings a removed PDF back instead of making a second one", () => {
    const db = store();
    const first = importPdfBook(db, mixed, "a.pdf", 1000);
    db.apply([{ kind: "book", id: first.id, f: { deleted: [true, 1500] } }], 1500);
    const back = importPdfBook(db, mixed, "a.pdf", 2000);
    expect(back.existed).toBe(false);
    const record = db.all().find((row) => row.id === first.id)!;
    expect(record.f.deleted?.[0]).toBe(false);
  });

  it("falls back to the file name, and turns away what is not a PDF", () => {
    const db = store();
    const bare = new TextEncoder().encode("%PDF-1.7\n% nothing readable here\n");
    expect(importPdfBook(db, bare, "My_Scanned Notes.pdf").title).toBe("My Scanned Notes");
    expect(() => importPdfBook(db, new TextEncoder().encode("hello"), "x.pdf")).toThrow(StoreError);
  });
});

describe("PDF reading place", () => {
  it("counts the last page as finished and never leaves 0–1", () => {
    expect(pdfProgress(0, 0, 10)).toBe(0);
    expect(pdfProgress(9, 0, 10)).toBe(1);
    expect(pdfProgress(4, 0.5, 10)).toBeCloseTo(0.5);
    expect(pdfProgress(0, 0.4, 1)).toBeCloseTo(0.4);
    expect(pdfProgress(20, 0, 10)).toBe(1);
  });

  it("joins the boxes of one line into one bar", () => {
    const rects = mergeRects([
      { left: 10, top: 100, width: 50, height: 12 },
      { left: 62, top: 101, width: 40, height: 11 },
      { left: 10, top: 118, width: 30, height: 12 },
    ]);
    expect(rects).toEqual([{ left: 10, top: 100, width: 92, height: 12 }, { left: 10, top: 118, width: 30, height: 12 }]);
  });
});

describe("Share sheet hook", () => {
  it("server/pdf sets the capture hook, so a shared PDF becomes a Library book with its title and author", async () => {
    const { pdfImporter } = await import("../server/books");
    const db = store();
    const made = await pdfImporter.current!(db, mixed, "scan.pdf", 1000);
    expect(made).toMatchObject({ title: "Mixed Sizes", author: "Vellum Tests", existed: false });
    expect(made.id).toMatch(/^p-[a-f0-9]{20}$/);
    expect(db.fileInfo(made.id, PDF_FILE)?.size).toBe(mixed.length);
    const again = await pdfImporter.current!(db, mixed, "scan.pdf", 2000);
    expect(again).toMatchObject({ id: made.id, existed: true, author: "Vellum Tests" });
  });
});
