import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { layoutFrame, showPage } from "../src/reader/engine";

function frameFor(width: number, height: number, side = 4) {
  const dom = new JSDOM('<!doctype html><style>#flow{padding-left:'+side+'px;padding-right:'+side+'px;font-size:18px}</style><div id="scroller"><div id="flow" data-measure="680"></div></div>');
  const doc = dom.window.document;
  const scroller = doc.getElementById("scroller")!;
  const flow = doc.getElementById("flow")!;
  Object.defineProperty(scroller, "clientWidth", { value: width });
  Object.defineProperty(scroller, "clientHeight", { value: height });
  Object.defineProperty(flow, "scrollWidth", { value: width * 4 });
  const frame = {
    contentDocument: doc,
    ownerDocument: { defaultView: { innerWidth: width, innerHeight: height } },
  } as unknown as HTMLIFrameElement;
  return { dom, frame, scroller, flow };
}

describe("reader page spacing", () => {
  it("keeps adjacent pages off screen when a single column is centred on an iPad", () => {
    const { frame, scroller, flow } = frameFor(942, 1270);
    const layout = layoutFrame(frame);
    expect(layout.column).toBe(680);
    expect(layout.gap).toBe(262);
    expect(flow.style.columnGap).toBe("262px");
    showPage(frame, 3, layout.column, layout.gap);
    expect(scroller.scrollLeft).toBe(3 * 942);
    const left = parseFloat(flow.style.paddingLeft);
    const previousEnd = 2 * (layout.column + layout.gap) + left + layout.column - scroller.scrollLeft;
    const nextStart = 4 * (layout.column + layout.gap) + left - scroller.scrollLeft;
    expect(previousEnd).toBeLessThanOrEqual(0);
    expect(nextStart).toBeGreaterThanOrEqual(942);
  });

  it("keeps neighboring pages hidden with wide margins on a phone", () => {
    const { frame } = frameFor(390, 844, 26);
    const layout = layoutFrame(frame);
    expect(layout.column + layout.gap).toBe(390);
  });

  it("preserves phone and landscape spread spacing", () => {
    const phone = layoutFrame(frameFor(390, 844).frame);
    expect(phone.gap).toBe(28);
    const landscape = layoutFrame(frameFor(1257, 928).frame);
    expect(landscape.spread).toBe(true);
    expect(landscape.gap).toBe(64);
  });

  it("restores the correct spacing after switching between Margin Mode and normal mode", () => {
    const { frame, flow } = frameFor(942, 1270);
    for (let i = 0; i < 3; i++) {
      flow.dataset.margin = "1";
      const margin = layoutFrame(frame);
      expect(margin.column + margin.gap).toBe(942);
      delete flow.dataset.margin;
      const normal = layoutFrame(frame);
      expect(normal.column).toBe(680);
      expect(normal.column + normal.gap).toBe(942);
    }
  });
});
