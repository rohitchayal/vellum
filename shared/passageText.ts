/**
 * Text of a selection, keeping paragraph breaks between block elements.
 * Horizontal whitespace inside a paragraph becomes one space. Offsets used to
 * paint the highlight are unchanged: they still count DOM text, not these breaks.
 */
const BLOCKS = new Set(["P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "BLOCKQUOTE", "SECTION", "ARTICLE", "PRE", "TR", "FIGCAPTION", "DD", "DT"]);

function blockOf(node: Node, root: Node): Node {
  let el: Element | null = node.nodeType === 1 ? (node as Element) : node.parentElement;
  while (el && el !== root) {
    if (BLOCKS.has(el.tagName)) return el;
    el = el.parentElement;
  }
  return root;
}

function sliceText(node: Text, range: Range): string {
  let start = 0;
  let end = node.data.length;
  if (node === range.startContainer) start = range.startOffset;
  if (node === range.endContainer) end = range.endOffset;
  return node.data.slice(start, end);
}

export function passageText(range: Range): string {
  const doc = range.startContainer.ownerDocument;
  if (!doc) return "";
  const root = range.commonAncestorContainer;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const parts: string[] = [];
  let prevBlock: Node | null = null;
  let pendingBreak = false;
  const pushBreak = () => {
    if (parts.length) pendingBreak = true;
  };
  const visit = (node: Node) => {
    if (node.nodeType === 1 && (node as Element).tagName === "BR") {
      if (range.intersectsNode(node)) pushBreak();
      return;
    }
    if (node.nodeType !== 3) return;
    if (!range.intersectsNode(node)) return;
    const raw = sliceText(node as Text, range);
    const piece = raw.replace(/[\s\u00a0]+/g, " ");
    if (!piece.trim() && !piece.includes(" ")) return;
    const block = blockOf(node, root);
    if (prevBlock && block !== prevBlock) pushBreak();
    if (pendingBreak) {
      parts.push("\n\n");
      pendingBreak = false;
    }
    parts.push(piece);
    prevBlock = block;
  };
  if (root.nodeType === 3 || (root.nodeType === 1 && (root as Element).tagName === "BR")) visit(root);
  let current = walker.nextNode();
  while (current) {
    visit(current);
    current = walker.nextNode();
  }
  return parts.join("").replace(/ *\n\n */g, "\n\n").replace(/ {2,}/g, " ").replace(/^(?:\n\n)+|(?:\n\n)+$/g, "").trim();
}

/** Paragraphs of a saved passage. Existing highlights may use single newlines. */
export function passageParagraphs(text: string): string[] {
  return text.split(/\n+/).map((part) => part.replace(/[ \t\r\u00a0]+/g, " ").trim()).filter(Boolean);
}
