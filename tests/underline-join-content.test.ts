/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { encodeStroke } from "../shared/ink";
import { MARGIN_LAYOUT, type MarginInk } from "../shared/margins";
import { marginHighlightId } from "../shared/marginConvert";
import { legacyShape } from "../shared/inkDeletion";
import { convertMarginInkToVault, enqueueMarginOcrJobs, processMarginOcrQueue, repairMarginUnderlineRanges, type ConvertContext } from "../src/margins/convert";
import { getHighlightRaw, listHighlights, putHighlight, restoreHighlight, type Highlight } from "../src/storage/db";

let serial = 0;
const stroke = (points: [number, number][]) => encodeStroke(points.map(([x, y]) => [x, y, .5]));

function fixture() {
  const bookId = "join-book-" + (++serial);
  const doc = document.implementation.createHTMLDocument("book");
  doc.body.innerHTML = '<div id="scroller"><div id="flow"><p></p></div></div>';
  const root = doc.getElementById("flow")!;
  const scroller = doc.getElementById("scroller")!;
  const p = root.querySelector("p")!;
  const words: [string, number, number, number][] = [
    ["First", 0, 20, 80], ["page.", 0, 90, 150],
    ["Next", 1, 20, 80], ["page.", 1, 90, 150],
    ["Unannotated", 2, 20, 150],
  ];
  const rects = new Map<number, DOMRect>();
  let text = "";
  for (const [word, page, x0, x1] of words) {
    if (text) text += " ";
    const left = page * 700 + x0, right = page * 700 + x1;
    rects.set(text.length, { left, right, top: 100, bottom: 118, width: right - left, height: 18, x: left, y: 100 } as DOMRect);
    text += word;
  }
  const unannotated = text.indexOf("Unannotated");
  const firstNode = doc.createTextNode(text.slice(0, unannotated));
  const last = doc.createElement("p");
  last.textContent = text.slice(unannotated);
  p.append(firstNode);
  root.append(last);
  const measured = new Set<number>();
  doc.createRange = () => {
    const r = document.createRange();
    r.getClientRects = () => {
      const node = r.startContainer;
      const base = node === last || node === last.firstChild ? unannotated : 0;
      const list = [...rects].filter(([s]) => {
        if (node === p) return s < unannotated;
        if (node === last) return s >= unannotated;
        const local = s - base;
        const own = base ? s >= unannotated : s < unannotated;
        return (node === firstNode || node === last.firstChild) && own && local >= r.startOffset && local < r.endOffset;
      }).map(([, rect]) => rect);
      if ((node === firstNode || node === last.firstChild) && !(r.startOffset === 0 && r.endOffset === node.textContent!.length)) for (const rect of list) measured.add(Math.floor(rect.left / 700));
      return Object.assign(list, { item: (i: number) => list[i] || null }) as unknown as DOMRectList;
    };
    return r;
  };
  scroller.getBoundingClientRect = () => ({ left: 0, top: 0, right: 700, bottom: 900, width: 700, height: 900, x: 0, y: 0, toJSON() {} }) as DOMRect;
  Object.defineProperty(scroller, "scrollWidth", { value: 2100 });

  const placed = [0, 1].map((page) => ({
    note: {
      id: bookId + ".m0.n" + page, bookId, spineIndex: 0, anchor: { start: 0, prefix: "" }, layout: MARGIN_LAYOUT,
      createdAt: 1, updatedAt: 1,
      strokes: [{ p: stroke([[20, 121], [150, 121]]), t: "pen" }],
    } as unknown as MarginInk,
    at: { x: 0, y: 0, page },
  }));
  const ctx = {
    book: { id: bookId, spine: [] }, spineIndex: 0, chapterTitle: "XIV", chunkTextStart: 0, fullText: text,
    doc, root, scroller, box: scroller.getBoundingClientRect(), geo: { step: 700, side: 0, scale: 1 }, placed,
  } as unknown as ConvertContext;
  const split = text.indexOf("Next");
  const end = text.indexOf(" Unannotated");
  const parts: Highlight[] = [[0, split - 1], [split, end]].map(([start, finish]) => ({
    id: marginHighlightId(bookId, 0, start, finish), bookId, spineIndex: 0, start, end: finish,
    text: text.slice(start, finish), chapterTitle: "XIV", source: "margin", createdAt: 1, updatedAt: 1,
  })) as Highlight[];

  Object.assign(parts[0], {
    note: "Important",
    tags: ["first-tag"],
    suggestedTags: [{ tag: "memory", score: .8 }],
    handledTagSuggestions: ["removed-one"],
    ink: { w: 100, h: 60, strokes: [stroke([[1, 1], [8, 8]])], text: "First handwriting", createdAt: 1 },
    noteInk: [{ id: "ink-one", w: 20, h: 20, strokes: [stroke([[2, 2], [9, 9]])], createdAt: 1, closed: true, transcribed: true }],
    answer: { intent: "explain", label: "Explain", text: "First answer" },
    thread: [{ q: "First question", a: "First reply" }],
    aiClips: [{ id: "clip-one", text: "First saved excerpt", createdAt: 1 }],
  });
  Object.assign(parts[1], {
    note: "Important detail",
    tags: ["second-tag"],
    suggestedTags: [{ tag: "change", score: .9 }],
    handledTagSuggestions: ["removed-two"],
    ink: { w: 100, h: 70, strokes: [stroke([[1, 1], [20, 30]])], text: "Second handwriting", createdAt: 2 },
    noteInk: [{ id: "ink-two", w: 20, h: 20, strokes: [stroke([[3, 3], [12, 9]])], createdAt: 2, closed: true, transcribed: true }],
    voice: { audio: "voice-second.m4a", mime: "audio/mp4", ms: 1000, transcript: "Spoken comment", state: "done", at: 2 },
    answer: { intent: "explain", label: "Explain more", text: "Second answer" },
    thread: [{ q: "Second question", a: "Second reply" }],
    aiClips: [{ id: "clip-two", text: "Second saved excerpt", createdAt: 2 }],
  });
  return { ctx, parts, bookId, measured };
}

describe("joining saved highlights across pages", () => {
  it("combines all content, keeps the recording with its card, soft-deletes the other piece, and does it once", async () => {
    const f = fixture();
    for (const h of f.parts) await putHighlight(h, { silent: true });
    await repairMarginUnderlineRanges(f.ctx);
    const live = await listHighlights(f.bookId);
    expect(live).toHaveLength(1);
    const kept = live[0];
    expect(kept.id).toBe(f.parts[1].id);
    expect(kept.voice).toEqual(f.parts[1].voice);
    expect(kept.text).toBe("First page. Next page.");
    for (const text of ["Important", "Important detail", "First handwriting", "Second handwriting", "Spoken comment"]) {
      expect(kept.note).toContain(text);
    }
    expect(kept.note!.split("\n")).toContain("Important");
    expect(kept.tags).toEqual(expect.arrayContaining(["first-tag", "second-tag"]));
    expect(kept.suggestedTags!.map((t) => t.tag)).toEqual(expect.arrayContaining(["memory", "change"]));
    expect(kept.handledTagSuggestions).toEqual(expect.arrayContaining(["removed-one", "removed-two"]));
    expect(kept.ink!.strokes.map(legacyShape)).toEqual([f.parts[1], f.parts[0]].flatMap((h) => h.ink!.strokes.map(legacyShape)));
    expect(kept.noteInk!.map((b) => b.id)).toEqual(["ink-one", "ink-two"]);
    expect(kept.aiClips!.map((c) => c.text)).toEqual(["First saved excerpt", "Second saved excerpt"]);
    const answers = [kept.answer!.text, ...(kept.thread || []).map((t) => t.a)];
    expect(answers).toEqual(expect.arrayContaining(["First answer", "First reply", "Second answer", "Second reply"]));

    const removed = (await getHighlightRaw(f.parts[0].id))!;
    expect(removed.deleted).toBe(true);
    expect(removed.deletedAt).toBeTypeOf("number");
    expect(removed.purged).toBeFalsy();
    expect(removed.note).toBe("Important");
    expect([...f.measured].sort()).toEqual([0, 1]);

    expect(await repairMarginUnderlineRanges(f.ctx)).toBe(0);
    expect(await getHighlightRaw(kept.id)).toEqual(kept);
    expect(await getHighlightRaw(removed.id)).toEqual(removed);

    await restoreHighlight(removed.id);
    await repairMarginUnderlineRanges(f.ctx);
    expect((await getHighlightRaw(removed.id))!.deleted).toBe(false);
    expect(await listHighlights(f.bookId)).toHaveLength(2);
  });

  it("leaves both highlights intact when two recordings cannot share one card", async () => {
    const f = fixture();
    f.parts[0].voice = { ...f.parts[1].voice!, audio: "voice-first.m4a" };
    for (const h of f.parts) await putHighlight(h, { silent: true });
    const before = await Promise.all(f.parts.map((h) => getHighlightRaw(h.id)));
    expect(await repairMarginUnderlineRanges(f.ctx)).toBe(0);
    expect(await Promise.all(f.parts.map((h) => getHighlightRaw(h.id)))).toEqual(before);
  });

  it("adds pending handwriting transcription to the kept highlight", async () => {
    const f = fixture();
    for (const h of f.parts) await putHighlight(h, { silent: true });
    await enqueueMarginOcrJobs([{ id: "pending-" + f.bookId, highlightId: f.parts[0].id, bookId: f.bookId, image: "image", clusterSig: "pending" }], f.bookId, 0);
    await repairMarginUnderlineRanges(f.ctx);
    await processMarginOcrQueue(async () => ({ text: "Late transcription" }));
    expect((await getHighlightRaw(f.parts[1].id))!.note).toContain("Late transcription");
  });

  it("keeps handwriting on the joined highlight when leaving Margin Mode", async () => {
    const f = fixture();
    for (const h of f.parts) await putHighlight(h, { silent: true });
    f.ctx.placed.forEach((item, page) => {
      const pts: [number, number][] = [[450, 100], [470, 110 + page * 10], [455, 130], [480, 140], [460, 150], [475, 120]];
      item.note.strokes.push({ p: stroke(pts), t: "pen" } as MarginInk["strokes"][number]);
    });
    await repairMarginUnderlineRanges(f.ctx);
    const kept = (await listHighlights(f.bookId))[0];
    const before = kept.ink!.strokes.map(legacyShape);
    await convertMarginInkToVault(f.ctx);
    const once = (await listHighlights(f.bookId)).filter((h) => h.start < h.end);
    expect(once).toHaveLength(1);
    expect(once[0].ink!.strokes.map(legacyShape)).toEqual(expect.arrayContaining(before));
    await convertMarginInkToVault(f.ctx);
    expect(await getHighlightRaw(once[0].id)).toEqual(once[0]);
  });
});
