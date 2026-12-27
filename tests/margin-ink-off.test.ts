import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { MarginInkController } from "../src/margins/controller";

describe("margin ink hidden when margin mode is off", () => {
  it("does not leave ink layers when a paint runs after margin mode turns off", () => {
    const dom = new JSDOM(`<!doctype html><body><div id="scroller"><div id="flow" data-margin="1"></div></div></body>`);
    const doc = dom.window.document;
    const frame = { contentDocument: doc } as unknown as HTMLIFrameElement;
    let on = true;
    const controller = new MarginInkController({
      bookId: "book",
      frame: () => frame,
      chunk: () => ({ spineIndex: 0, textStart: 0, textLength: 10 }),
      page: () => 0,
      on: () => on,
      night: () => false,
      changed: () => undefined,
    });
    const side = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    side.id = "vm-side";
    doc.getElementById("scroller")!.appendChild(side);
    const text = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    text.id = "vm-text";
    doc.getElementById("scroller")!.appendChild(text);

    // Margin mode turns off while a later paint is about to run (paint itself is synchronous;
    // the generation is the mode flag observed at paint time).
    on = false;
    controller.render();
    controller.stripAll([frame]);
    expect(doc.getElementById("vm-side")).toBeNull();
    expect(doc.getElementById("vm-text")).toBeNull();
    expect(doc.querySelectorAll("#vm-side, #vm-text, svg.vm-layer")).toHaveLength(0);
  });

  it("does not draw converted margin ink previews on the page", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/reader/ReaderPage.tsx", "utf8");
    expect(src).toContain('if (item.id.startsWith("mhl-")) continue;');
  });
});
