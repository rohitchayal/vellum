const params = new URLSearchParams(location.search);
const screen = params.get("screen") || "piles";
const size = params.get("size") === "phone" ? "phone" : "desktop";
const phone = size === "phone";

const theme =
  screen === "reader-sepia" ? "sepia" : screen === "reader-dark" ? "dark" : screen.startsWith("reader") || screen === "word" || screen === "passage" || screen === "ask" ? "light" : "room";

document.body.dataset.size = size;
document.body.dataset.screen = screen;
if (theme !== "room") document.body.dataset.theme = theme;

const CREAM = "#f4efe6";
const INK = "#241c16";

const piles = [
  {
    id: "long",
    phone: false,
    books: [
      ["War and Peace", "Tolstoy", "#3a322b", CREAM, 168, 2, false],
      ["Middlemarch", "Eliot", "#234036", CREAM, 148, -4, false],
      ["Anna Karenina", "Tolstoy", "#6e3140", CREAM, 130, 3, false],
      ["Crime and Punishment", "", "#2b2d32", CREAM, 110, -2, false],
      ["Moby-Dick", "Melville", "#1a3044", CREAM, 94, 4, false],
    ],
  },
  {
    id: "english",
    phone: true,
    books: [
      ["Great Expectations", "Dickens", "#2a3d49", CREAM, 118, -3, false],
      ["Jane Eyre", "C. Brontë", "#443952", CREAM, 104, 4, false],
      ["Pride and Prejudice", "Austen", "#6c3838", CREAM, 92, -2, false],
      ["The Odyssey", "Homer", "#6a4f2e", CREAM, 80, 3, false],
      ["Wuthering Heights", "E. Brontë", "#4b3e39", CREAM, 70, -4, true],
    ],
  },
  {
    id: "recent",
    phone: true,
    books: [
      ["The Overstory", "Powers", "#1b3a30", CREAM, 108, 3, false],
      ["Tomorrow, and Tomorrow, and Tomorrow", "", "#5c3d49", CREAM, 82, -3, true],
      ["Klara and the Sun", "Ishiguro", "#e4d7c2", INK, 76, 2, false],
      ["Frankenstein", "Shelley", "#24312e", CREAM, 64, -4, true],
      ["Piranesi", "Clarke", "#3a4558", CREAM, 58, 3, true],
      ["The Picture of Dorian Gray", "Wilde", "#3e4c38", CREAM, 58, -2, true],
    ],
  },
];

const phoneHeights = {
  english: [78, 70, 62, 54, 48],
  recent: [58, 48, 44, 38, 36, 36],
};

const tilts = {
  long: [0.7, -1.1, 1.3, -0.6, 0.9],
  english: [-0.8, 1.2, -0.5, 1.4, -1.0],
  recent: [1.1, -0.7, 0.6, -1.3, 0.9, -0.5],
};

const covers = [
  ["Pride and Prejudice", "Jane Austen", "1813", "#6c3838", CREAM, 18],
  ["Jane Eyre", "Charlotte Brontë", "1847", "#443952", CREAM, 46],
  ["War and Peace", "Leo Tolstoy", "1869", "#3a322b", CREAM, 63],
  ["The Overstory", "Richard Powers", "2018", "#1b3a30", CREAM, 8],
  ["Piranesi", "Susanna Clarke", "2020", "#3a4558", CREAM, 81],
  ["Middlemarch", "George Eliot", "1871", "#234036", CREAM, 0],
  ["Frankenstein", "Mary Shelley", "1818", "#24312e", CREAM, 22],
  ["Klara and the Sun", "Kazuo Ishiguro", "2021", "#e4d7c2", INK, 0],
  ["Moby-Dick", "Herman Melville", "1851", "#1a3044", CREAM, 5],
  ["Anna Karenina", "Leo Tolstoy", "1877", "#6e3140", CREAM, 12],
];

const toc = [
  ["I", "It is a truth universally acknowledged", true],
  ["II", "Mr. Bennet was among the earliest"],
  ["III", "Not all that Mrs. Bennet, however"],
  ["IV", "When Jane and Elizabeth were alone"],
  ["V", "Within a short walk of Longbourn"],
  ["VI", "The ladies of Longbourn soon waited"],
  ["VII", "Mr. Bennet’s property consisted"],
  ["VIII", "At five o’clock the two ladies"],
];

const highlights = [
  ["It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.", "Chapter I · Page 2"],
  ["He is considered the rightful property of some one or other of their daughters.", "Chapter I · Page 2"],
  ["“You want to tell me, and I have no objection to hearing it.”", "Chapter I · Page 3"],
  ["“She is tolerable, but not handsome enough to tempt me.”", "Chapter III · Page 14"],
];

const chev = `<svg class="chev" width="8" height="12" viewBox="0 0 8 12" aria-hidden="true"><path d="M6.5 1.2 1.6 6 6.5 10.8" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const status = phone
  ? `<div class="status"><span>9:41</span><span class="status-icons">
      <svg width="17" height="12" viewBox="0 0 17 12" aria-hidden="true"><rect x="0" y="7" width="3" height="5" rx=".5" fill="currentColor"/><rect x="4.5" y="5" width="3" height="7" rx=".5" fill="currentColor"/><rect x="9" y="2.5" width="3" height="9.5" rx=".5" fill="currentColor"/><rect x="13.5" y="0" width="3" height="12" rx=".5" fill="currentColor" opacity=".35"/></svg>
      <svg width="15" height="12" viewBox="0 0 15 12" aria-hidden="true"><path d="M7.5 9.2a1.15 1.15 0 1 1 0 2.3 1.15 1.15 0 0 1 0-2.3Z" fill="currentColor"/><path d="M4.2 7.3a4.6 4.6 0 0 1 6.6 0" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path d="M1.8 4.8a8 8 0 0 1 11.4 0" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path d="M.4 2.4a11 11 0 0 1 14.2 0" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
      <svg width="25" height="12" viewBox="0 0 25 12" aria-hidden="true"><rect x=".7" y=".7" width="20.4" height="10.6" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="2.2" y="2.2" width="15.2" height="7.6" rx="1" fill="currentColor"/><path d="M22.6 4.1v3.8a1.7 1.7 0 0 0 0-3.8Z" fill="currentColor" opacity=".5"/></svg>
    </span></div>`
  : "";

const home = `<div class="home"></div>`;

function libraryBar(mode) {
  return `<header class="bar">
    <div class="brand-lock"><div class="brand">Vellum</div><div class="count">16 books</div></div>
    <div class="tools">
      <div class="seg" role="tablist">
        <span class="${mode === "piles" ? "on" : ""}">Piles</span>
        <span class="${mode === "grid" ? "on" : ""}">Covers</span>
      </div>
      <div class="add">Add</div>
    </div>
  </header>`;
}

function spine(book, height, tilt) {
  const [title, author, color, ink, , nudge, thin] = book;
  const light = ink === INK ? " light" : "";
  const authorHtml = author ? `<span class="spine-author">${author}</span>` : "";
  return `<div class="spine${thin ? " thin" : ""}${light}" style="--h:${height}px;--c:${color};--ink:${ink};--nudge:${nudge}px;--tilt:${tilt}deg">
    <span class="spine-title">${title}</span>${authorHtml}
  </div>`;
}

function renderPiles() {
  const shown = phone
    ? [piles.find((pile) => pile.id === "recent"), piles.find((pile) => pile.id === "english")]
    : piles;
  const html = shown
    .map((pile) => {
      const heights = phone ? phoneHeights[pile.id] : null;
      return `<div class="pile">${pile.books
        .map((book, i) => spine(book, heights ? heights[i] : book[4], tilts[pile.id][i]))
        .join("")}</div>`;
    })
    .join("");
  return `<div class="screen">${status}${libraryBar("piles")}<div class="piles"><div class="table">${html}</div></div>${home}</div>`;
}

function coverCard(book) {
  const [title, author, year, color, ink, progress] = book;
  const light = ink === INK ? " light" : "";
  const long = title.length > 22 ? " long" : "";
  const pct = progress ? `<span class="pct">${progress}%</span>` : `<span class="pct"></span>`;
  return `<article class="book-card">
    <div class="cover${light}${long}" style="--c:${color};--ink:${ink}">
      <div class="cover-year">${year}</div>
      <div>
        <div class="cover-title">${title}</div>
        <div class="cover-rule"></div>
        <div class="cover-author">${author}</div>
      </div>
    </div>
    <div class="under"><div class="track"><i style="width:${progress}%"></i></div>${pct}</div>
  </article>`;
}

function renderGrid() {
  const list = phone ? covers.slice(0, 4) : covers;
  return `<div class="screen">${status}${libraryBar("grid")}<div class="grid-wrap"><div class="grid">${list
    .map(coverCard)
    .join("")}</div></div>${home}</div>`;
}

function renderEmpty() {
  return `<div class="screen">${status}
    <header class="bar"><div class="brand">Vellum</div></header>
    <main class="empty">
      <div class="kicker">Library</div>
      <h1>No books yet</h1>
      <p class="lede">Drop an EPUB here.<br>It stays on this device.</p>
      <div class="btn">Choose files</div>
      <p class="hint">One file, or several at once.</p>
    </main>${home}</div>`;
}

function wordChips(active) {
  const items = ["Meaning", "Use in a sentence", "Synonyms"];
  return items
    .map((label) => `<div class="chip${label === active ? " on" : ""}">${label}</div>`)
    .join("");
}

function passageChips(active) {
  const items = [
    "What is the author trying to say?",
    "Explain simply",
    "Learn more",
    "Why does this matter?",
  ];
  return items
    .map((label) => `<div class="chip${label === active ? " on" : ""}">${label}</div>`)
    .join("");
}

function prose(kind, compact) {
  const acknowledged =
    kind === "word"
      ? `<span class="sel">acknowledged<i class="h h1"></i><i class="h h2"></i></span>`
      : "acknowledged";
  const property =
    kind === "passage"
      ? `<span class="sel">the rightful property of some one or other of their daughters</span>`
      : "the rightful property of some one or other of their daughters";
  const rest = compact
    ? ""
    : `<p>“But it is,” returned she, “for Mrs. Long has just been here, and she told me all about it.”</p>
       <p>Mr. Bennet made no answer.</p>
       <p>“Do you not want to know who has taken it?” cried his wife impatiently.</p>
       <p>“You want to tell me, and I have no objection to hearing it.”</p>`;
  const dialogue =
    compact && kind === "passage"
      ? ""
      : `<p>“My dear Mr. Bennet,” said his lady to him one day, “have you heard that Netherfield Park is let at last?”</p>
    <p>Mr. Bennet replied that he had not.</p>`;
  return `<article class="prose">
    <p class="lead"><span class="drop">I</span>t is a truth universally ${acknowledged}, that a single man in possession of a good fortune, must be in want of a wife.</p>
    <p>However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families, that he is considered ${property}.</p>
    ${dialogue}
    ${rest}
  </article>`;
}

const answers = {
  word: ["Meaning", "Accepted as true, or openly admitted. Austen lets the word do both at once: a neighbourhood habit is spoken of as though it were a fact no one needs to question."],
  passage: ["What is the author trying to say?", "She is not describing a man. She is describing a claim. The bachelor has barely arrived, and the families have already decided he belongs to one of their daughters. The joke is the word “rightful.”"],
  ask: ["", "Amused, and unwilling to give Mrs. Bennet the satisfaction of a straight answer. He toys with her excitement instead of sharing it. The wit is quick, and it keeps her at a distance."],
};

function answerBlock(kind) {
  const [kicker, text] = answers[kind];
  const lead = kind === "ask" ? "" : `<div class="kicker">${kicker}</div>`;
  const save = kind === "ask" ? "" : `<div class="save"><span class="mark"></span>Save highlight</div>`;
  return `${lead}<div class="answer"><p>${text}<span class="caret"></span></p></div>${save}`;
}

function composer(filled) {
  if (filled) {
    return `<div class="composer"><div class="text">Is Mr. Bennet amused or unkind here?<span class="caret"></span></div><div class="send">Send</div></div>`;
  }
  return `<div class="composer"><div class="text placeholder">Ask about this page</div><div class="send off">Send</div></div>`;
}

function popover(kind) {
  const chips = kind === "word" ? wordChips("Meaning") : passageChips("What is the author trying to say?");
  return `<div class="popover" id="popover">
    <i class="arrow" id="poparrow"></i>
    <div class="chips vertical">${chips}</div>
    <div class="pop-rule"></div>
    <div class="pop-save"><span class="mark"></span>Save highlight</div>
  </div>`;
}

function slider() {
  return `<div class="slider">
    <span class="a-small">A</span>
    <div class="slider-track">
      <div class="slider-fill" style="width:42%"></div>
      <div class="slider-knob" style="left:42%"></div>
    </div>
    <span class="a-big">A</span>
  </div>`;
}

function swatches(on) {
  return ["light", "sepia", "dark"]
    .map((name) => {
      const label = name[0].toUpperCase() + name.slice(1);
      return `<div class="swatch ${name}${name === on ? " on" : ""}"><i></i><span>${label}</span></div>`;
    })
    .join("");
}

function settingsCard(on) {
  return `<aside class="settings">
    <div class="kicker">Appearance</div>
    <div class="set-row"><span class="set-label">Size</span><span class="set-value">20</span></div>
    ${slider()}
    <div class="set-row"><span class="set-label">Paper</span></div>
    <div class="swatches">${swatches(on)}</div>
    <div class="set-row"><span class="set-label">Type</span></div>
    <div class="typeface">Newsreader</div>
  </aside>`;
}

function readerBar({ settings, companion }) {
  const contents = phone ? `<span>Contents</span>` : `<span>Contents</span>`;
  const companionBtn = phone ? "" : `<span class="${companion ? "on" : ""}">Companion</span>`;
  return `<header class="reader-bar">
    <div class="back">${chev} Library</div>
    <div class="chapter">Chapter I</div>
    <div class="reader-actions">${contents}<span class="aa ${settings ? "on" : ""}">Aa</span>${companionBtn}</div>
  </header>`;
}

function renderReader() {
  const settings = screen === "reader-sepia";
  const companion = screen === "word" || screen === "passage" || screen === "ask" ? screen : null;
  const showToc = !phone && screen === "reader-light";
  const kind = companion || "plain";
  let layout = "balanced";
  if (settings) layout = "with-settings";
  if (companion) layout = "with-panel";

  const tocHtml = showToc
    ? `<nav class="toc"><div class="kicker">Contents</div><ol>${toc
        .map(
          ([num, label, on]) =>
            `<li class="${on ? "on" : ""}"><em>${num}</em><span>${label}</span></li>`,
        )
        .join("")}</ol></nav>`
    : `<div></div>`;

  let side = `<div></div>`;
  if (!phone && settings) side = settingsCard("sepia");
  if (!phone && companion) {
    const filled = companion === "ask";
    const chips =
      companion === "word"
        ? `<div class="chips">${wordChips("Meaning")}</div>`
        : companion === "passage"
          ? `<div class="chips">${passageChips("What is the author trying to say?")}</div>`
          : "";
    side = `<aside class="panel">
      <div class="kicker">Companion</div>
      <h2>Pride and Prejudice</h2>
      <p class="where">Jane Austen · Chapter I</p>
      <div class="panel-body">${chips}${answerBlock(companion)}</div>
      ${composer(filled)}
    </aside>`;
  }

  const compact = phone && (settings || companion);
  const page = `<div class="prose-wrap">${prose(kind, compact)}</div>`;

  let columns;
  if (phone) columns = page;
  else if (layout === "with-panel") columns = page + side;
  else if (layout === "with-settings") columns = `<div></div>${page}${side}`;
  else columns = `${showToc ? tocHtml : "<div></div>"}${page}<div></div>`;

  let sheet = "";
  if (phone && settings) {
    sheet = `<div class="sheet">
      <div class="grab"></div>
      <div class="kicker">Appearance</div>
      <div class="set-row"><span class="set-label">Size</span><span class="set-value">20</span></div>
      ${slider()}
      <div class="set-row"><span class="set-label">Paper</span></div>
      <div class="swatches">${swatches("sepia")}</div>
      <div class="set-row"><span class="set-label">Type</span></div>
      <div class="typeface">Newsreader</div>
    </div>`;
  }
  if (phone && companion) {
    const chips =
      companion === "word"
        ? `<div class="chips">${wordChips("Meaning")}</div>`
        : companion === "passage"
          ? `<div class="chips">${passageChips("What is the author trying to say?")}</div>`
          : "";
    sheet = `<div class="sheet">
      <div class="grab"></div>
      <div class="kicker">Companion</div>
      <p class="where">Pride and Prejudice · Chapter I</p>
      ${chips}
      ${answerBlock(companion)}
      ${composer(companion === "ask")}
    </div>`;
  }

  const foot = sheet
    ? ""
    : `<footer class="foot"><div class="meter"><i style="width:14%"></i></div><div class="foot-label">Page 2</div></footer>`;

  return `<div class="screen reader">${status}
    ${readerBar({ settings, companion })}
    <div class="reader-body ${layout}">${columns}</div>
    ${foot}${sheet}${home}</div>`;
}

function renderHighlights() {
  const quotes = highlights
    .map(
      ([text, meta]) =>
        `<blockquote><p>${text}</p><footer>${meta}</footer></blockquote>`,
    )
    .join("");
  return `<div class="screen">${status}
    <main class="hl">
      <div class="back">${chev} Pride and Prejudice</div>
      <div class="kicker">This book</div>
      <h1>Highlights</h1>
      <p class="deck">Four passages kept from the pages.</p>
      ${quotes}
    </main>${home}</div>`;
}

const views = {
  empty: renderEmpty,
  piles: renderPiles,
  grid: renderGrid,
  "reader-light": renderReader,
  "reader-sepia": renderReader,
  "reader-dark": renderReader,
  word: renderReader,
  passage: renderReader,
  ask: renderReader,
  highlights: renderHighlights,
};

document.getElementById("root").innerHTML = (views[screen] || renderPiles)();

function placePopover() {
  const pop = document.getElementById("popover");
  const sel = document.querySelector(".sel");
  if (!pop || !sel) {
    document.body.dataset.ready = "1";
    return;
  }
  const r = sel.getBoundingClientRect();
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  let left = r.left + r.width / 2 - w / 2;
  left = Math.max(12, Math.min(left, window.innerWidth - w - 12));
  let top = r.bottom + 16;
  if (top + h > window.innerHeight - 12) top = Math.max(12, r.top - h - 16);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  const arrow = document.getElementById("poparrow");
  arrow.style.left = `${Math.max(18, Math.min(r.left + r.width / 2 - left, w - 18))}px`;
  document.body.dataset.ready = "1";
}

window.placePopover = placePopover;
document.fonts.ready.then(() => {
  requestAnimationFrame(() => requestAnimationFrame(placePopover));
});
