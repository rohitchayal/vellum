/**
 * Books resume at a character in the rendered text. A fraction of the page count is not
 * reliable: headings, pictures, short final pages and Margin Mode change how much text fits.
 */
export function locateReadingText(root: HTMLElement, offset: number): { offset: number; rect: DOMRect } | null {
  const doc = root.ownerDocument;
  const nodes: { node: Text; start: number }[] = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    nodes.push({ node, start: seen });
    seen += node.data.length;
  }
  if (!seen) return null;
  const target = Math.max(0, Math.min(seen - 1, Math.floor(offset)));
  let index = nodes.findIndex(({ node, start }) => target < start + node.data.length);
  if (index < 0) index = nodes.length - 1;
  const range = doc.createRange();
  const measure = (index: number, i: number): { offset: number; rect: DOMRect } | null => {
    const { node, start } = nodes[index];
    if (/\s/.test(node.data[i])) return null;
    const width = node.data.codePointAt(i)! > 0xffff ? 2 : 1;
    range.setStart(node, i);
    range.setEnd(node, Math.min(node.data.length, i + width));
    const rect = [...range.getClientRects()].find((r) => r.width > 0 && r.height > 0);
    return rect ? { offset: start + i, rect } : null;
  };
  for (let n = index; n < nodes.length; n++) {
    const from = n === index ? target - nodes[n].start : 0;
    for (let i = from; i < nodes[n].node.data.length; i++) {
      const found = measure(n, i);
      if (found) return found;
    }
  }
  for (let n = index; n >= 0; n--) {
    const from = n === index ? target - nodes[n].start - 1 : nodes[n].node.data.length - 1;
    for (let i = from; i >= 0; i--) {
      const found = measure(n, i);
      if (found) return found;
    }
  }
  return null;
}

/** Page holding the nearest visible character, or null for a window with no rendered text. */
export function pageAtReadingText(
  frame: HTMLIFrameElement,
  root: HTMLElement,
  offset: number,
  column: number,
  gap: number,
  pages: number,
): { page: number; offset: number } | null {
  const scroller = frame.contentDocument?.getElementById("scroller");
  if (!scroller) return null;
  const found = locateReadingText(root, offset);
  if (!found) return null;
  const x = found.rect.left + found.rect.width / 2 + scroller.scrollLeft;
  const page = Math.min(Math.max(0, pages - 1), Math.max(0, Math.floor(x / (column + gap))));
  return { page, offset: found.offset };
}

/** Where an element (a linked heading or anchor) sits in the window's text. */
export function textOffsetOfElement(root: HTMLElement, el: Element): number | null {
  if (!root.contains(el)) return null;
  const range = root.ownerDocument.createRange();
  range.setStart(root, 0);
  range.setEndBefore(el);
  return range.toString().length;
}
