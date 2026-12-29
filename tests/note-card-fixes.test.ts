/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeStroke } from "../shared/ink";
import { MARGIN_LAYOUT, type MarginInk } from "../shared/margins";
import { extractPageStrokes, groupUnderlines, hasUnderlineCrossingColumn, marginHighlightId } from "../shared/marginConvert";
import { savedVoiceTranscript } from "../shared/voiceTranscript";
import { convertMarginInkToVault, repairMarginUnderlineRanges, type ConvertContext } from "../src/margins/convert";
import { attachPalmGuard, onPalmCancel, PALM_GRACE_MS, palmSuppressed, resetPalmGuard } from "../src/ink/palm";
import { getHighlightRaw, getMeta, listHighlights, putHighlight, setMeta, type Highlight } from "../src/storage/db";

const lines = [
  [["In", 50, 75], ["theory,", 80, 140], ["your", 145, 200], ["life.", 205, 260]],
  [["life", 1, 60], ["isn’t", 65, 120], ["yours.", 125, 200]],
  [["What", 0, 25], ["I", 28, 34], ["mean.”", 37, 90]],
] as const;

let serial = 0;
function fixture() {
  const bookId = "repair-book-" + (++serial);
  const doc = document.implementation.createHTMLDocument("book");
  doc.body.innerHTML = '<div id="scroller"><div id="flow"><p></p></div></div>';
  const root = doc.getElementById("flow")!;
  const scroller = doc.getElementById("scroller")!;
  const p = root.querySelector("p")!;
  const rects = new Map<number, DOMRect>();
  let text = "";
  lines.forEach((line, li) => {
    line.forEach(([word, x0, x1]) => {
      if (text) text += " ";
      const top = 100 + li * 31;
      rects.set(text.length, { left: x0, right: x1, top, bottom: top + 18, width: x1 - x0, height: 18, x: x0, y: top } as DOMRect);
      text += word;
    });
  });
  p.textContent = text;
  const rangeRect = (start: number, end: number): DOMRect[] => {
    const found = [...rects].filter(([s]) => s >= start && s < end).map(([, r]) => r);
    return found.length ? [found[0]] : [];
  };
  doc.createRange = () => {
    const r = document.createRange();
    r.getClientRects = () => {
      const node = r.startContainer;
      const list = node === p.firstChild ? rangeRect(r.startOffset, r.endOffset) : [];
      return Object.assign(list, { item: (i: number) => list[i] || null }) as unknown as DOMRectList;
    };
    return r;
  };
  scroller.getBoundingClientRect = () => ({ left: 0, top: 0, right: 700, bottom: 900, width: 700, height: 900, x: 0, y: 0, toJSON() {} }) as DOMRect;

  const line = (a: [number, number], b: [number, number]) => ({ p: encodeStroke([[a[0], a[1], .5], [b[0], b[1], .5]]), t: "pen" as const, c: undefined as never });
  const note = {
    id: bookId + ".m0.n", bookId, spineIndex: 0, anchor: { start: 0, prefix: "" }, layout: MARGIN_LAYOUT,
    createdAt: 1, updatedAt: 1,
    strokes: [
      line([50, 121], [260, 121]),
      line([-4, 152], [260, 153]),
      line([0, 183], [90, 183]),
    ],
  } as MarginInk;
  const ctx = {
    book: { id: bookId, spine: [] }, spineIndex: 0, chapterTitle: "XIII", chunkTextStart: 0, fullText: text,
    doc, root, scroller, box: scroller.getBoundingClientRect(),
    geo: { step: 700, side: 0, scale: 1 },
    placed: [{ note, at: { x: 0, y: 0, page: 0 } }],
  } as unknown as ConvertContext;
  const a = text.indexOf("In"), b = text.indexOf(" life.");
  const parts = [
    [a, b + " life.".length],
    [text.indexOf("What"), text.length],
  ] as const;
  const old: Highlight[] = parts.map(([start, end], i) => ({
    id: marginHighlightId(bookId, 0, start, end), bookId, spineIndex: 0, start, end,
    text: text.slice(start, end), source: "margin", createdAt: 1, updatedAt: 1,
    ...(i === 0 ? {
      note: "My comment",
      ink: { w: 100, h: 100, strokes: [encodeStroke([[1, 1, .5], [8, 8, .5]])], createdAt: 1 },
      noteInk: [{ id: "comment-ink", w: 20, h: 20, strokes: [encodeStroke([[2, 2, .5], [9, 9, .5]])], createdAt: 1, closed: true, transcribed: true }],
      voice: { audio: "voice.m4a", mime: "audio/mp4", ms: 1000, transcript: "Spoken comment", state: "done", at: 1 },
    } : { deleted: true, deletedAt: 2 }),
  })) as Highlight[];
  return { ctx, note, text, old, bookId };
}

describe("underlines that start or end just outside the text column", () => {
  it("keeps a horizontal underline and still treats a diagonal arrow as a connector", () => {
    const f = fixture();
    const words: { text: string; x0: number; x1: number; y0: number; y1: number; cy: number }[] = [];
    lines.forEach((l, li) => l.forEach(([text, x0, x1]) => words.push({ text, x0, x1, y0: 100 + li * 31, y1: 118 + li * 31, cy: 109 + li * 31 })));
    const arrow = {
      p: encodeStroke([[300, 115, .5], [390, 180, .5], [520, 250, .5]]), t: "pen",
    };
    const note = { ...f.note, strokes: [...f.note.strokes, arrow] } as MarginInk;
    const before = JSON.stringify(note);
    expect(hasUnderlineCrossingColumn(note)).toBe(true);
    const strokes = extractPageStrokes([{ note, originYUnits: 0 }], words, 24);
    expect(strokes.map((s) => s.kind)).toEqual(["underline", "underline", "underline", "connector"]);
    expect(strokes[1].crossesMargin).toBe(true);
    expect(groupUnderlines(strokes.filter((s) => s.kind === "underline"), 24)).toHaveLength(1);
    expect(JSON.stringify(note)).toBe(before);
  });

  it("leaves a horizontal connector that mostly lies in the margin as a connector", () => {
    const f = fixture();
    const words = [{ text: "yours.", x0: 390, x1: 440, y0: 100, y1: 118, cy: 109 }];
    const note = { ...f.note, strokes: [{ p: encodeStroke([[430, 110, .5], [600, 110, .5]]), t: "pen" }] } as unknown as MarginInk;
    expect(extractPageStrokes([{ note, originYUnits: 0 }], words, 24)[0].kind).toBe("connector");
  });

  it("repairs a saved range once, preserving comments, handwriting, voice and deleted fragments", async () => {
    const f = fixture();
    for (const h of f.old) await putHighlight(h, { silent: true });
    const ink = JSON.stringify(f.note);
    expect(await repairMarginUnderlineRanges(f.ctx)).toBe(1);
    const fixed = (await getHighlightRaw(f.old[0].id))!;
    expect(fixed).toMatchObject({
      start: 0, end: f.text.length, text: f.text,
      note: f.old[0].note, ink: f.old[0].ink, noteInk: f.old[0].noteInk, voice: f.old[0].voice,
    });
    expect((await getHighlightRaw(f.old[1].id))!.deleted).toBe(true);
    expect(await listHighlights(f.bookId)).toHaveLength(1);
    expect(await repairMarginUnderlineRanges(f.ctx)).toBe(0);
    expect(await getHighlightRaw(fixed.id)).toEqual(fixed);
    expect(JSON.stringify(f.note)).toBe(ink);
  });

  it("does not restore a deleted highlight or overwrite a range the reader changed", async () => {
    const deleted = fixture();
    await putHighlight({ ...deleted.old[0], deleted: true }, { silent: true });
    await putHighlight({ ...deleted.old[1], deleted: undefined }, { silent: true });
    expect(await repairMarginUnderlineRanges(deleted.ctx)).toBe(0);
    expect((await getHighlightRaw(deleted.old[0].id))!.deleted).toBe(true);

    const edited = fixture();
    const changed = { ...edited.old[0], start: 3, text: edited.text.slice(3, edited.old[0].end) };
    await putHighlight(changed, { silent: true });
    expect(await repairMarginUnderlineRanges(edited.ctx)).toBe(0);
    expect((await getHighlightRaw(changed.id))!.start).toBe(3);
  });

  it("keeps existing ink when leaving Margin Mode after the repair", async () => {
    const f = fixture();
    for (const h of f.old) await putHighlight(h, { silent: true });
    const key = "margin-converted:" + f.bookId + ":0";
    await setMeta(key, {
      marks: {
        [f.old[0].id]: "u:" + f.note.id + ":0|c:|h:",
        [f.old[1].id]: "u:" + f.note.id + ":2|c:|h:",
      },
      ocr: {},
    });
    await convertMarginInkToVault(f.ctx);
    const fixed = (await getHighlightRaw(f.old[0].id))!;
    expect(fixed.text).toBe(f.text);
    expect(fixed.ink).toEqual(f.old[0].ink);
    expect(fixed.note).toBe("My comment");
    expect(await listHighlights(f.bookId)).toHaveLength(1);
    expect((await getMeta<{ marks: Record<string, string> }>(key))!.marks[fixed.id]).toContain(f.note.id + ":1");
  });
});

describe("saved voice transcripts", () => {
  const voice = { audio: "v.m4a", mime: "audio/mp4", ms: 1000, transcript: "They know [[the right thing|what to do]].", state: "done" as const, at: 1 };
  it("reads the original transcript without changing or repeating it", () => {
    const item = { kind: "highlight", text: "passage", voice };
    const before = JSON.stringify(item);
    expect(savedVoiceTranscript(item, "")).toBe("They know what to do.");
    expect(savedVoiceTranscript(item, "Another comment")).toBe("They know what to do.");
    expect(savedVoiceTranscript(item, "Another comment\nThey know what to do.")).toBe("");
    expect(savedVoiceTranscript({ kind: "voice", text: voice.transcript, voice }, "")).toBe("");
    expect(savedVoiceTranscript({}, "")).toBe("");
    expect(JSON.stringify(item)).toBe(before);
  });
});

describe("palm rejection", () => {
  let book: Document;
  let off: () => void;
  const received: string[] = [];
  function pointer(doc: Document, type: string, pointerType: string, pointerId: number) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { pointerType, pointerId });
    doc.body.dispatchEvent(event);
  }
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    resetPalmGuard();
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    book = frame.contentDocument!;
    attachPalmGuard(document);
    attachPalmGuard(book);
    received.length = 0;
    for (const type of ["pointerdown", "pointermove", "pointerup", "click"]) {
      book.body.addEventListener(type, (e) => received.push(type + ":" + ((e as PointerEvent).pointerType || "")));
    }
  });
  afterEach(() => {
    off?.();
    resetPalmGuard();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("cancels a palm that landed before the Pencil and ignores it until it lifts", () => {
    const cancelled: number[] = [];
    off = onPalmCancel(book, (ids) => cancelled.push(...ids));
    pointer(book, "pointerdown", "touch", 1);
    pointer(book, "pointerdown", "pen", 2);
    expect(cancelled).toEqual([1]);
    pointer(book, "pointermove", "touch", 1);
    pointer(book, "pointerup", "pen", 2);
    vi.advanceTimersByTime(PALM_GRACE_MS + 100);
    pointer(book, "pointerup", "touch", 1);
    book.body.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    expect(received).toEqual(["pointerdown:touch", "pointerdown:pen", "pointerup:pen"]);
  });

  it("blocks touches across frames during a short grace period, then allows normal finger input", () => {
    pointer(document, "pointerdown", "pen", 2);
    vi.advanceTimersByTime(3000);
    expect(palmSuppressed()).toBe(true);
    pointer(document, "pointerup", "pen", 2);
    vi.advanceTimersByTime(PALM_GRACE_MS - 50);
    pointer(book, "pointerdown", "touch", 3);
    pointer(book, "pointerup", "touch", 3);
    expect(received).toEqual([]);
    const select = new Event("selectstart", { bubbles: true, cancelable: true });
    book.body.dispatchEvent(select);
    expect(select.defaultPrevented).toBe(true);

    vi.advanceTimersByTime(PALM_GRACE_MS + 50);
    expect(palmSuppressed()).toBe(false);
    pointer(book, "pointerdown", "touch", 4);
    pointer(book, "pointerup", "touch", 4);
    book.body.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    expect(received).toEqual(["pointerdown:touch", "pointerup:touch", "click:"]);
  });
});
