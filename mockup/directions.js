const params = new URLSearchParams(location.search);
const dir = (params.get("dir") || "a").toLowerCase();
const phone = params.get("size") === "phone";

document.body.dataset.dir = dir;
document.body.dataset.size = phone ? "phone" : "desktop";

const CREAM = "#f4efe6";
const INK = "#241c16";

const piles = [
  {
    id: "long",
    books: [
      ["War and Peace", "Tolstoy", "#3c342c", CREAM, 108, 400, -6, -0.7, "foil"],
      ["Middlemarch", "Eliot", "#234036", CREAM, 92, 372, 8, 0.9, "deboss"],
      ["Anna Karenina", "Tolstoy", "#722f3e", CREAM, 80, 388, -2, -1.1, "foil"],
      ["Crime and Punishment", "", "#2c2e33", CREAM, 68, 354, 10, 0.6, "deboss"],
      ["Moby-Dick", "Melville", "#1a3044", CREAM, 56, 366, -8, -0.8, "plain"],
    ],
  },
  {
    id: "english",
    books: [
      ["Great Expectations", "Dickens", "#2a3d49", CREAM, 78, 360, 4, 0.8, "plain"],
      ["Jane Eyre", "C. Brontë", "#443952", CREAM, 66, 344, -6, -1.0, "foil"],
      ["Pride and Prejudice", "Austen", "#6c3838", CREAM, 58, 352, 2, 0.5, "deboss"],
      ["The Odyssey", "Homer", "#6a4f2e", CREAM, 50, 330, -4, -0.9, "foil"],
      ["Wuthering Heights", "E. Brontë", "#4b3e39", CREAM, 44, 338, 6, 1.2, "plain"],
    ],
  },
  {
    id: "recent",
    books: [
      ["The Overstory", "Powers", "#1b3a30", CREAM, 74, 348, -4, 1.0, "deboss"],
      ["Tomorrow, and Tomorrow, and Tomorrow", "", "#5c3d49", CREAM, 56, 336, 6, -0.6, "plain"],
      ["Klara and the Sun", "Ishiguro", "#e4d7c2", INK, 50, 322, -8, 0.8, "deboss"],
      ["Frankenstein", "Shelley", "#24312e", CREAM, 44, 310, 3, -1.2, "foil"],
      ["Piranesi", "Clarke", "#3a4558", CREAM, 40, 300, -2, 0.7, "plain"],
      ["The Picture of Dorian Gray", "Wilde", "#3e4c38", CREAM, 38, 318, 5, -0.5, "foil"],
    ],
  },
];

const phoneScale = { long: 0.62, english: 0.78, recent: 0.72 };

const status = phone
  ? `<div class="status"><span>9:41</span><span class="status-icons" aria-hidden="true">
      <svg width="17" height="12" viewBox="0 0 17 12"><rect x="0" y="7" width="3" height="5" rx=".5" fill="currentColor"/><rect x="4.5" y="5" width="3" height="7" rx=".5" fill="currentColor"/><rect x="9" y="2.5" width="3" height="9.5" rx=".5" fill="currentColor"/><rect x="13.5" y="0" width="3" height="12" rx=".5" fill="currentColor" opacity=".35"/></svg>
      <svg width="15" height="12" viewBox="0 0 15 12"><path d="M7.5 9.2a1.15 1.15 0 1 1 0 2.3 1.15 1.15 0 0 1 0-2.3Z" fill="currentColor"/><path d="M4.2 7.3a4.6 4.6 0 0 1 6.6 0M1.8 4.8a8 8 0 0 1 11.4 0M.4 2.4a11 11 0 0 1 14.2 0" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
      <svg width="25" height="12" viewBox="0 0 25 12"><rect x=".7" y=".7" width="20.4" height="10.6" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="2.2" y="2.2" width="15.2" height="7.6" rx="1" fill="currentColor"/><path d="M22.6 4.1v3.8a1.7 1.7 0 0 0 0-3.8Z" fill="currentColor" opacity=".5"/></svg>
    </span></div>`
  : "";

function book(row, scale) {
  const [title, author, color, ink, h, w, shift, tilt, stamp] = row;
  const height = Math.round(h * scale);
  const light = ink === INK ? " light" : "";
  const long = title.length > 26 ? " long" : "";
  const by = author ? `<span class="by">${author}</span>` : "";
  return `<article class="vol ${stamp}${light}" style="--c:${color};--ink:${ink};--h:${height}px;--w:${w};--shift:${shift}px;--tilt:${tilt}deg">
    <div class="lid"></div>
    <div class="front">
      <div class="spine"><span class="title${long}">${title}</span>${by}</div>
      <div class="end"><i class="pages"></i></div>
    </div>
  </article>`;
}

function pile(group) {
  const scale = phone ? phoneScale[group.id] : 1;
  return `<div class="pile">${group.books.map((row) => book(row, scale)).join("")}</div>`;
}

const shown = phone ? [piles[2], piles[1]] : piles;

document.getElementById("root").innerHTML = `${status}
  <header class="bar">
    <div class="brand-lock"><div class="brand">Vellum</div><div class="count">16 books</div></div>
    <div class="tools"><div class="seg"><span class="on">Piles</span><span>Covers</span></div><div class="add">Add</div></div>
  </header>
  <div class="stage"><div class="table">${shown.map(pile).join("")}</div></div>
  ${phone ? `<div class="home"></div>` : ""}`;

document.body.dataset.ready = "1";
