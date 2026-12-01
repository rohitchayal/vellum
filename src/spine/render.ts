import { hashString, rng } from "./layout";
import type { Material } from "./palette";
import { mix } from "./color";

/**
 * Photoreal hardcover sprites, drawn once into a canvas and cached.
 * A book is a box seen a little from above and from the left: the spine faces the
 * viewer, the top board shows as a thin strip, and the head of the page block
 * shows on the left end. Every texture is generated, so nothing is downloaded.
 */

export type Finish = "foil" | "ink" | "deboss";
export type BookSpec = {
  key: string;
  title: string;
  author: string;
  color: string;
  ink: string;
  material: Material;
  finish: Finish;
  deco: number;
  font: number;
  w: number; // spine length, css px
  h: number; // thickness, css px
  ex: number; // left end, projected depth (x)
  ey: number; // top board, projected depth (y)
};

export const PAD = 14;

/** Where the title sits on each sprite (css px from the sprite's left edge), for the loupe. */
export const titleBoxes = new Map<string, { cx: number; width: number }>();

export function spriteSize(spec: BookSpec) {
  return { width: Math.ceil(spec.w + spec.ex + PAD * 2), height: Math.ceil(spec.h + spec.ey + PAD * 2) };
}

/** Title used on the spine: the part before a subtitle. */
export function spineTitle(title: string): string {
  const main = title.split(/\s*[:;]\s*|,\s+or,?\s+|\s+\(|\s+or,\s+/i)[0].trim();
  return main || title.trim();
}

export function surname(author: string): string {
  const parts = author.replace(/\(.*?\)/g, "").trim().split(/\s+/).filter(Boolean);
  return (parts[parts.length - 1] || "").replace(/[,.;]$/, "").toUpperCase();
}

// ---------------------------------------------------------------- fonts

export const FONTS = [
  { family: "'Newsreader Variable', Newsreader, Georgia, serif", weight: 600, style: "normal", caps: false, track: -0.01, scale: 1 },
  { family: "'Playfair Display Variable', 'Playfair Display', Georgia, serif", weight: 700, style: "normal", caps: false, track: 0, scale: 0.98 },
  { family: "'Newsreader Variable', Newsreader, Georgia, serif", weight: 500, style: "italic", caps: false, track: 0, scale: 1.04 },
  { family: "Outfit Variable, Outfit, 'Helvetica Neue', sans-serif", weight: 600, style: "normal", caps: true, track: 0.12, scale: 0.78 },
  { family: "'Playfair Display Variable', 'Playfair Display', Georgia, serif", weight: 600, style: "normal", caps: true, track: 0.05, scale: 0.86 },
  { family: "UnifrakturMaguntia, 'Old English Text MT', serif", weight: 400, style: "normal", caps: false, track: 0, scale: 1.08 },
] as const;

let fontsReady: Promise<void> | null = null;
export function loadSpineFonts(): Promise<void> {
  if (fontsReady) return fontsReady;
  if (typeof document === "undefined" || !document.fonts) return (fontsReady = Promise.resolve());
  const loads = [
    "600 20px 'Newsreader Variable'",
    "italic 500 20px 'Newsreader Variable'",
    "700 20px 'Playfair Display Variable'",
    "600 20px 'Outfit Variable'",
    "400 20px UnifrakturMaguntia",
  ].map((font) => document.fonts.load(font, "Aa").catch(() => []));
  const timeout = new Promise((resolve) => setTimeout(resolve, 900));
  fontsReady = Promise.race([Promise.all(loads), timeout]).then(() => undefined);
  return fontsReady;
}

// ---------------------------------------------------------------- textures

const tiles = new Map<string, HTMLCanvasElement>();

function tile(name: string, size: number, paint: (ctx: CanvasRenderingContext2D, random: () => number) => void) {
  let canvas = tiles.get(name);
  if (canvas) return canvas;
  canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  paint(ctx, rng(hashString(name)));
  tiles.set(name, canvas);
  return canvas;
}

/** A fine woven bookcloth: warp and weft threads with slubs, centred on mid grey for overlay blending. */
function weave(fine: boolean) {
  return tile(fine ? "weave-fine" : "weave-linen", 96, (ctx, random) => {
    ctx.fillStyle = "#808080";
    ctx.fillRect(0, 0, 96, 96);
    const step = fine ? 1.5 : 2;
    for (let y = 0; y < 96; y += step) {
      const v = 128 + (random() - 0.5) * (fine ? 50 : 80);
      ctx.fillStyle = `rgba(${v},${v},${v},0.55)`;
      ctx.fillRect(0, y, 96, step * 0.55);
    }
    for (let x = 0; x < 96; x += step) {
      const v = 128 + (random() - 0.5) * (fine ? 46 : 70);
      ctx.fillStyle = `rgba(${v},${v},${v},0.45)`;
      ctx.fillRect(x, 0, step * 0.5, 96);
    }
    if (!fine) {
      for (let i = 0; i < 46; i++) {
        const v = random() > 0.5 ? 200 : 60;
        ctx.fillStyle = `rgba(${v},${v},${v},0.35)`;
        ctx.fillRect(random() * 96, random() * 96, 3 + random() * 9, 0.9);
      }
    }
  });
}

function grain() {
  return tile("grain", 128, (ctx, random) => {
    const image = ctx.createImageData(128, 128);
    for (let i = 0; i < image.data.length; i += 4) {
      const v = 128 + (random() - 0.5) * 90;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = v;
      image.data[i + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
  });
}

function pebble() {
  return tile("pebble", 128, (ctx, random) => {
    ctx.fillStyle = "#808080";
    ctx.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 900; i++) {
      const x = random() * 128, y = random() * 128, r = 0.8 + random() * 2.6;
      const light = random() > 0.5;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, light ? "rgba(190,190,190,0.55)" : "rgba(60,60,60,0.5)");
      g.addColorStop(1, "rgba(128,128,128,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
  });
}

function pattern(ctx: CanvasRenderingContext2D, source: HTMLCanvasElement, scale: number) {
  const p = ctx.createPattern(source, "repeat")!;
  if (scale !== 1 && p.setTransform && typeof DOMMatrix !== "undefined") p.setTransform(new DOMMatrix().scaleSelf(scale, scale));
  return p;
}

// ---------------------------------------------------------------- drawing helpers

type Pt = [number, number];
function poly(ctx: CanvasRenderingContext2D, pts: Pt[]) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function overlay(ctx: CanvasRenderingContext2D, source: HTMLCanvasElement, alpha: number, scale: number, mode: GlobalCompositeOperation, x: number, y: number, w: number, h: number) {
  ctx.save();
  ctx.globalCompositeOperation = mode;
  ctx.globalAlpha = alpha;
  ctx.fillStyle = pattern(ctx, source, scale);
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

/**
 * The colour and its weave baked together into one small tile, so a face is a single
 * plain pattern fill instead of several blended passes. Cheap on every engine.
 */
function cloth(ctx: CanvasRenderingContext2D, material: Material, color: string) {
  const source = tile(`cloth|${material}|${color}`, 128, (t) => {
    t.fillStyle = color;
    t.fillRect(0, 0, 128, 128);
    if (material !== "marble") texture(t, material, 0, 0, 128, 128);
    else overlay(t, grain(), 0.12, 1, "overlay", 0, 0, 128, 128);
  });
  return pattern(ctx, source, 0.75);
}

/** A soft, blurred rounded block: stretched under each book as its shadow. */
function softShadow() {
  return tile("shadow", 128, (ctx) => {
    ctx.shadowColor = "rgba(24,15,6,1)";
    ctx.shadowBlur = 22;
    ctx.shadowOffsetX = 400;
    ctx.fillStyle = "#000";
    ctx.beginPath();
    ctx.rect(26 - 400, 40, 76, 48);
    ctx.fill();
  });
}

function speckle() {
  return tile("speckle", 128, (ctx, random) => {
    for (let i = 0; i < 1400; i++) {
      const light = random() > 0.5;
      ctx.fillStyle = light ? `rgba(255,255,255,${random() * 0.12})` : `rgba(0,0,0,${random() * 0.14})`;
      ctx.fillRect(random() * 128, random() * 128, 0.7, 0.7);
    }
  });
}

function texture(ctx: CanvasRenderingContext2D, material: Material, x: number, y: number, w: number, h: number, strength = 1) {
  if (material === "cloth") overlay(ctx, weave(true), 0.38 * strength, 0.7, "overlay", x, y, w, h);
  if (material === "linen") overlay(ctx, weave(false), 0.5 * strength, 0.75, "overlay", x, y, w, h);
  if (material === "leather") overlay(ctx, pebble(), 0.55 * strength, 0.6, "overlay", x, y, w, h);
  overlay(ctx, grain(), (material === "paper" ? 0.1 : 0.16) * strength, 0.5, "overlay", x, y, w, h);
}

function marble(ctx: CanvasRenderingContext2D, seed: number, x: number, y: number, w: number, h: number) {
  const random = rng(seed);
  ctx.save();
  // cloudy base
  for (let i = 0; i < 18; i++) {
    const cx = x + random() * w, cy = y + random() * h, r = Math.max(w, h) * (0.08 + random() * 0.16);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    const v = random() > 0.5 ? "255,255,255" : "90,88,84";
    g.addColorStop(0, `rgba(${v},${0.06 + random() * 0.1})`);
    g.addColorStop(1, `rgba(${v},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  }
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (let i = 0; i < 9; i++) {
    const dark = random() > 0.35;
    ctx.strokeStyle = dark ? `rgba(78,76,72,${0.16 + random() * 0.2})` : `rgba(255,255,255,${0.3 + random() * 0.3})`;
    ctx.lineWidth = 0.35 + random() * 0.8;
    ctx.beginPath();
    let px = x - w * 0.1 + random() * w * 0.5, py = y + random() * h;
    ctx.moveTo(px, py);
    for (let k = 0; k < 5; k++) {
      const nx = px + w * (0.08 + random() * 0.18), ny = py + (random() - 0.5) * h * 0.7;
      ctx.bezierCurveTo(px + (nx - px) * 0.4, py + (random() - 0.5) * h * 0.4, nx - (nx - px) * 0.3, ny + (random() - 0.5) * h * 0.4, nx, ny);
      px = nx; py = ny;
    }
    ctx.stroke();
  }
  ctx.restore();
}

function leaf(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, flip: boolean) {
  ctx.save();
  ctx.translate(x, y);
  if (flip) ctx.scale(-1, 1);
  ctx.lineWidth = Math.max(0.6, size * 0.07);
  ctx.beginPath();
  ctx.moveTo(-size * 0.9, size * 0.15);
  ctx.quadraticCurveTo(0, 0, size * 0.9, -size * 0.1);
  ctx.stroke();
  for (let i = 0; i < 3; i++) {
    const t = -0.5 + i * 0.5;
    const bx = t * size * 0.9, by = size * 0.05 - t * size * 0.1;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.quadraticCurveTo(bx + size * 0.15, by + side * size * 0.45, bx + size * 0.42, by + side * size * 0.34);
      ctx.quadraticCurveTo(bx + size * 0.25, by + side * size * 0.08, bx, by);
      ctx.fill();
    }
  }
  ctx.restore();
}

function foilFill(ctx: CanvasRenderingContext2D, top: number, bottom: number) {
  const g = ctx.createLinearGradient(0, top, 0, bottom);
  g.addColorStop(0, "#fff2c4");
  g.addColorStop(0.38, "#e2bd62");
  g.addColorStop(0.62, "#a77a2c");
  g.addColorStop(1, "#f1d98e");
  return g;
}


function wear(ctx: CanvasRenderingContext2D, random: () => number, x: number, y: number, w: number, h: number, light: boolean) {
  ctx.save();
  // rubbed sheen along the head of the spine, where a real book catches the light
  const sheen = ctx.createLinearGradient(0, y, 0, y + h * 0.18);
  sheen.addColorStop(0, light ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.1)");
  sheen.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = sheen;
  ctx.fillRect(x, y, w, h * 0.18);
  // slightly worn, darker corners
  for (const [cx, cy] of [[x + 1, y + 1], [x + w - 1, y + 1], [x + 1, y + h - 1], [x + w - 1, y + h - 1]]) {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(3, h * 0.18));
    g.addColorStop(0, "rgba(0,0,0,0.16)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(cx - 8, cy - 8, 16, 16);
  }
  // a few tiny scuffs
  ctx.globalAlpha = light ? 0.18 : 0.14;
  for (let i = 0; i < 5; i++) {
    const sx = x + w * (0.08 + random() * 0.84);
    const sy = y + h * (0.15 + random() * 0.7);
    ctx.strokeStyle = random() > 0.5 ? "rgba(255,255,255,0.7)" : "rgba(0,0,0,0.6)";
    ctx.lineWidth = 0.4 + random() * 0.5;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + (random() - 0.5) * 7, sy + (random() - 0.5) * 1.6);
    ctx.stroke();
  }
  ctx.restore();
}

// ---------------------------------------------------------------- the book

export function drawBook(ctx: CanvasRenderingContext2D, s: BookSpec) {
  const random = rng(hashString(s.key));
  const { w: W, h: H, ex, ey } = s;
  const fx = PAD + ex;
  const fy = PAD + ey;
  const light = s.ink !== "#f6efe2" && s.ink !== "#f4efe6";
  const board = Math.max(1.0, Math.min(2.2, H * 0.055));

  // Soft contact shadow under the book (lands on the book below or the table).
  // A blurred tile baked once and stretched, rather than a per-book canvas blur.
  const drop = Math.max(6, H * 0.42);
  ctx.globalAlpha = 0.56;
  ctx.drawImage(softShadow(), fx - ex - drop * 0.6, fy + H - ey * 0.5 - drop * 0.75, W + ex + drop * 1.2, ey * 0.5 + drop * 1.7);
  ctx.globalAlpha = 1;

  // Left end: board edges with the head of the page block between them.
  const end: Pt[] = [[fx, fy], [fx, fy + H], [fx - ex, fy + H - ey], [fx - ex, fy - ey]];
  poly(ctx, end);
  ctx.fillStyle = mix(s.color, 0.28, "black");
  ctx.fill();
  if (s.material === "marble") { ctx.save(); poly(ctx, end); ctx.clip(); ctx.fillStyle = "rgba(40,38,34,0.25)"; ctx.fill(); ctx.restore(); }
  const t0 = 0.05, t1 = 0.93;
  const pages: Pt[] = [
    [fx - t0 * ex, fy - t0 * ey + board],
    [fx - t0 * ex, fy - t0 * ey + H - board],
    [fx - t1 * ex, fy - t1 * ey + H - board],
    [fx - t1 * ex, fy - t1 * ey + board],
  ];
  ctx.save();
  poly(ctx, pages);
  ctx.clip();
  const paper = ctx.createLinearGradient(fx - ex, 0, fx, 0);
  paper.addColorStop(0, "#e6dcc6");
  paper.addColorStop(0.7, "#f4ecdb");
  paper.addColorStop(1, "#ddd1b8");
  ctx.fillStyle = paper;
  ctx.fillRect(fx - ex - 1, fy - ey - 1, ex + 2, H + ey + 2);
  // individual leaves, running front to back
  const sheets = Math.max(8, Math.floor((H - board * 2) / 0.8));
  for (let i = 0; i < sheets; i++) {
    const yy = fy + board + ((H - board * 2) * (i + 0.5)) / sheets;
    ctx.strokeStyle = `rgba(150,124,90,${0.06 + random() * 0.11})`;
    ctx.lineWidth = 0.22 + random() * 0.18;
    ctx.beginPath();
    ctx.moveTo(fx - t0 * ex, yy - t0 * ey);
    ctx.lineTo(fx - t1 * ex, yy - t1 * ey);
    ctx.stroke();
  }
  // shadow under the top board and light at the bottom
  const shade = ctx.createLinearGradient(0, fy - ey + board, 0, fy + H);
  shade.addColorStop(0, "rgba(60,40,15,0.22)");
  shade.addColorStop(0.18, "rgba(60,40,15,0.05)");
  shade.addColorStop(0.85, "rgba(60,40,15,0.0)");
  shade.addColorStop(1, "rgba(60,40,15,0.12)");
  ctx.fillStyle = shade;
  ctx.fillRect(fx - ex - 1, fy - ey - 1, ex + 2, H + ey + 2);
  ctx.restore();
  // rim light on the board edges
  ctx.strokeStyle = "rgba(255,255,255,0.18)";
  ctx.lineWidth = 0.6;
  ctx.beginPath();
  ctx.moveTo(fx, fy + 0.3);
  ctx.lineTo(fx - ex, fy - ey + 0.3);
  ctx.stroke();

  // Top board.
  const top: Pt[] = [[fx, fy], [fx + W, fy], [fx + W - ex, fy - ey], [fx - ex, fy - ey]];
  ctx.save();
  poly(ctx, top);
  ctx.clip();
  ctx.fillStyle = cloth(ctx, s.material, mix(s.color, light ? 0.04 : 0.1, "white"));
  ctx.fillRect(fx - ex, fy - ey, W + ex, ey);
  if (s.material === "marble") marble(ctx, hashString(s.key + "top"), fx - ex, fy - ey, W + ex, ey + 1);
  const sheen = ctx.createLinearGradient(fx - ex, fy - ey, fx + W * 0.7, fy);
  sheen.addColorStop(0, "rgba(255,255,255,0.22)");
  sheen.addColorStop(0.5, "rgba(255,255,255,0.06)");
  sheen.addColorStop(1, "rgba(0,0,0,0.08)");
  ctx.fillStyle = sheen;
  ctx.fillRect(fx - ex, fy - ey, W + ex, ey);
  const back = ctx.createLinearGradient(0, fy - ey, 0, fy);
  back.addColorStop(0, "rgba(0,0,0,0.16)");
  back.addColorStop(0.4, "rgba(0,0,0,0)");
  ctx.fillStyle = back;
  ctx.fillRect(fx - ex, fy - ey, W + ex, ey);
  ctx.restore();

  // Spine.
  roundRect(ctx, fx, fy, W, H, Math.min(1.25, H * 0.05));
  ctx.save();
  ctx.clip();
  ctx.fillStyle = cloth(ctx, s.material, s.color);
  ctx.fillRect(fx, fy, W, H);
  if (s.material === "marble") marble(ctx, hashString(s.key), fx, fy, W, H);
  // curvature of a rounded spine: lit from above, with a slight per-book bias
  const lift = 0.04 + random() * 0.08;
  const curve = ctx.createLinearGradient(0, fy, 0, fy + H);
  const gloss = s.material === "paper" ? 1.35 : 1;
  curve.addColorStop(0, "rgba(0,0,0,0.16)");
  curve.addColorStop(Math.min(0.12, lift), `rgba(255,255,255,${0.08 * gloss})`);
  curve.addColorStop(Math.min(0.36, lift + 0.22), `rgba(255,255,255,${0.14 * gloss})`);
  curve.addColorStop(0.55, "rgba(255,255,255,0.02)");
  curve.addColorStop(0.86, "rgba(0,0,0,0.05)");
  curve.addColorStop(1, "rgba(0,0,0,0.22)");
  ctx.fillStyle = curve;
  ctx.fillRect(fx, fy, W, H);
  // the hinges: the spine turns away at both ends
  const ends = ctx.createLinearGradient(fx, 0, fx + W, 0);
  const k = Math.min(0.06, 14 / W);
  ends.addColorStop(0, "rgba(0,0,0,0.16)");
  ends.addColorStop(k * 0.5, "rgba(0,0,0,0.06)");
  ends.addColorStop(k, "rgba(255,255,255,0.03)");
  ends.addColorStop(0.4, "rgba(255,255,255,0.02)");
  ends.addColorStop(1 - k, "rgba(0,0,0,0.03)");
  ends.addColorStop(1 - k * 0.4, "rgba(0,0,0,0.08)");
  ends.addColorStop(1, "rgba(0,0,0,0.16)");
  ctx.fillStyle = ends;
  ctx.fillRect(fx, fy, W, H);
  // a soft specular streak on glossy jackets and leather
  if (s.material === "paper" || s.material === "leather") {
    const spec = ctx.createLinearGradient(0, fy, 0, fy + H);
    spec.addColorStop(0.16, "rgba(255,255,255,0)");
    spec.addColorStop(0.24, `rgba(255,255,255,${s.material === "paper" ? 0.2 : 0.12})`);
    spec.addColorStop(0.34, "rgba(255,255,255,0)");
    ctx.fillStyle = spec;
    ctx.fillRect(fx, fy, W, H);
  }
  // wear along the edges
  ctx.fillStyle = "rgba(255,255,255,0.10)";
  ctx.fillRect(fx, fy, W, 0.5);
  ctx.restore();

  // Leather books get raised bands.
  if (s.material === "leather" && s.deco % 2 === 0) {
    for (const t of [0.14, 0.86]) {
      const bx = fx + W * t;
      const bw = Math.max(1.2, Math.min(2.2, H * 0.12));
      const band = ctx.createLinearGradient(bx - bw, 0, bx + bw, 0);
      band.addColorStop(0, "rgba(0,0,0,0.22)");
      band.addColorStop(0.45, "rgba(255,255,255,0.14)");
      band.addColorStop(1, "rgba(0,0,0,0.2)");
      ctx.fillStyle = band;
      ctx.fillRect(bx - bw, fy + 1, bw * 2, H - 2);
    }
  }

  // Decoration.
  // Gold only reads on dark cloth; pale books are printed in ink instead.
  const finish: Finish = (s.finish === "deboss" && luminance(s.color) > 0.3) || (s.finish === "foil" && luminance(s.color) > 0.42) ? "ink" : s.finish;
  const foil = finish === "foil";
  const inkColor = finish === "deboss" ? (light ? "rgba(35,26,18,0.86)" : "rgba(246,239,226,0.9)") : s.ink;
  const decoColor = foil ? foilFill(ctx, fy, fy + H) : light ? "rgba(35,26,18,0.75)" : "rgba(246,239,226,0.8)";
  let left = fx + W * 0.07;
  let right = fx + W * 0.86;
  if (s.deco === 1) {
    ctx.fillStyle = decoColor;
    const lw = Math.max(0.6, W * 0.003);
    for (const t of [0.04, 0.055]) ctx.fillRect(fx + W * t, fy + H * 0.12, lw, H * 0.76);
    const tail = fx + W - Math.max(7, W * 0.04) - Math.max(4.5, Math.min(8, H * 0.15)) * 1.1;
    for (const d of [0, W * 0.015]) ctx.fillRect(tail - d, fy + H * 0.12, lw, H * 0.76);
    left = fx + W * 0.08;
    right = tail - W * 0.03;
  } else if (s.deco === 2) {
    // a contrasting label at the head end, like a publisher's band
    const lw = Math.max(8, W * 0.05);
    ctx.fillStyle = s.color === "#b4262b" || s.color === "#8f1f2a" || s.color === "#de5a1c" ? "#1b1a19" : "#a8232b";
    ctx.fillRect(fx + W * 0.035, fy + H * 0.14, lw, H * 0.72);
    const lab = ctx.createLinearGradient(0, fy, 0, fy + H);
    lab.addColorStop(0, "rgba(255,255,255,0.18)");
    lab.addColorStop(0.5, "rgba(255,255,255,0)");
    lab.addColorStop(1, "rgba(0,0,0,0.3)");
    ctx.fillStyle = lab;
    ctx.fillRect(fx + W * 0.035, fy + H * 0.14, lw, H * 0.72);
    ctx.fillStyle = foil ? foilFill(ctx, fy, fy + H) : "rgba(240,220,170,0.85)";
    ctx.fillRect(fx + W * 0.035 + 1.2, fy + H * 0.14 + 2, lw - 2.4, 0.7);
    ctx.fillRect(fx + W * 0.035 + 1.2, fy + H * 0.86 - 2.7, lw - 2.4, 0.7);
    left = fx + W * 0.035 + lw + W * 0.03;
  }

  // Publisher's mark and author at the tail end, set vertically.
  const name = surname(s.author);
  const markSize = Math.max(3.0, Math.min(6, H * 0.18));
  ctx.save();
  ctx.translate(fx + W - Math.max(7, W * 0.04), fy + H / 2);
  ctx.rotate(Math.PI / 2);
  ctx.fillStyle = foil ? foilFill(ctx, -4, 4) : light ? "rgba(35,26,18,0.7)" : "rgba(246,239,226,0.72)";
  ctx.font = `600 ${markSize}px Outfit Variable, Outfit, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const label = name.length > 12 ? name.slice(0, 12) : name;
  if (label) {
    const spaced = label.split("").join(String.fromCharCode(8202));
    const widthMax = H * 0.8;
    const m = ctx.measureText(spaced).width;
    if (m > widthMax) ctx.font = `600 ${(markSize * widthMax) / m}px Outfit Variable, Outfit, sans-serif`;
    ctx.fillText(spaced, 0, 0);
  }
  ctx.restore();
  if (s.deco === 3 || s.deco === 0) {
    // small round emblem before the author
    const cx = fx + W - Math.max(7, W * 0.04) - markSize * 1.9;
    ctx.beginPath();
    ctx.arc(cx, fy + H / 2, markSize * 0.62, 0, Math.PI * 2);
    ctx.fillStyle = foil ? foilFill(ctx, fy + H / 2 - 4, fy + H / 2 + 4) : light ? "rgba(140,30,30,0.85)" : "rgba(246,239,226,0.55)";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, fy + H / 2, markSize * 0.3, 0, Math.PI * 2);
    ctx.fillStyle = s.color;
    ctx.fill();
    right = Math.min(right, cx - markSize * 1.4);
  } else {
    right = Math.min(right, fx + W - Math.max(7, W * 0.04) - markSize * 1.6);
  }

  // Title.
  const title = spineTitle(s.title);
  let fontIndex = s.font % FONTS.length;
  if (fontIndex === 5 && (title.length > 12 || /\s/.test(title) || light || s.finish !== "ink")) fontIndex = 0;
  const ideal = (i: number) => Math.min(H * 0.52 * FONTS[i].scale, 24);
  const fontAt = (i: number, px: number) => `${FONTS[i].style} ${FONTS[i].weight} ${px}px ${FONTS[i].family}`;
  const textOf = (i: number) => (FONTS[i].caps ? title.toUpperCase() : title);
  const measure = (i: number, px: number) => {
    ctx.font = fontAt(i, px);
    const t = textOf(i);
    return ctx.measureText(t).width + FONTS[i].track * px * Math.max(0, t.length - 1);
  };
  const fit = (i: number, room: number) => {
    let px = ideal(i);
    let wide = measure(i, px);
    if (wide > room) { px = Math.max(6, (px * room) / wide); wide = measure(i, px); }
    return { px, wide };
  };
  // Leaves only when the title still sets large beside them; otherwise drop them.
  let leaves = s.deco === 3;
  let room = right - left - (leaves ? H * 1.0 : 0);
  let set = fit(fontIndex, room);
  if (leaves && set.px < ideal(fontIndex) * 0.8) { leaves = false; room = right - left; set = fit(fontIndex, room); }
  // A title that would set small switches to the compact serif, which carries long names best.
  if (set.px < H * 0.34 && fontIndex !== 0) {
    const plain = fit(0, room);
    if (plain.px > set.px) { fontIndex = 0; set = plain; }
  }
  const font = FONTS[fontIndex];
  const text = textOf(fontIndex);
  const size = set.px;
  const width = set.wide;
  const tracking = (px: number) => font.track * px;
  const cx = (left + right) / 2;
  const baseY = fy + H * 0.53;
  titleBoxes.set(s.key, { cx, width: width + (leaves ? H * 1.1 : 0) });
  ctx.save();
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.font = fontAt(fontIndex, size);
  const drawText = (dx: number, dy: number) => {
    if (font.track) {
      let x = cx - width / 2 + dx;
      for (const ch of text) {
        ctx.fillText(ch, x, baseY + dy);
        x += ctx.measureText(ch).width + tracking(size);
      }
    } else ctx.fillText(text, cx - width / 2 + dx, baseY + dy);
  };
  if (finish === "deboss") {
    ctx.fillStyle = light ? "rgba(255,255,255,0.6)" : "rgba(255,255,255,0.2)";
    drawText(0, 0.9);
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    drawText(0, -0.7);
  } else {
    ctx.fillStyle = light ? "rgba(255,255,255,0.45)" : "rgba(0,0,0,0.42)";
    drawText(0, light ? 0.7 : 0.9);
  }
  ctx.fillStyle = foil ? foilFill(ctx, baseY - size / 2, baseY + size / 2) : inkColor;
  drawText(0, 0);
  ctx.restore();
  if (leaves) {
    ctx.save();
    ctx.fillStyle = ctx.strokeStyle = foil ? foilFill(ctx, baseY - H * 0.3, baseY + H * 0.3) : light ? "rgba(35,26,18,0.75)" : "rgba(222,200,140,0.9)";
    const ls = H * 0.26;
    leaf(ctx, cx - width / 2 - ls * 1.4, baseY, ls, true);
    leaf(ctx, cx + width / 2 + ls * 1.4, baseY, ls, false);
    ctx.restore();
  }

  // Final grain over the type so print sits in the cloth.
  ctx.save();
  roundRect(ctx, fx, fy, W, H, Math.min(1.25, H * 0.05));
  ctx.clip();
  ctx.fillStyle = pattern(ctx, speckle(), 0.6);
  ctx.fillRect(fx, fy, W, H);
  // Subtle wear: scuffed corners, a rubbed highlight along the top, a few edge nicks.
  wear(ctx, random, fx, fy, W, H, light);
  ctx.restore();
}

function luminance(hex: string) {
  const v = hex.replace("#", "");
  const r = parseInt(v.slice(0, 2), 16), g = parseInt(v.slice(2, 4), 16), b = parseInt(v.slice(4, 6), 16);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

// ---------------------------------------------------------------- tight phone loupe

/**
 * Paint a close-up of one spine that fills the round phone lens, like the
 * approved mockup: cloth + title, no neighbours, no empty bands.
 */
export function paintTightLoupe(ctx: CanvasRenderingContext2D, spec: BookSpec, size: number, tilt = 0) {
  const light = luminance(spec.color) > 0.55;
  ctx.save();
  ctx.fillStyle = spec.color;
  ctx.fillRect(0, 0, size, size);
  ctx.translate(size / 2, size / 2);
  // The mockup lens shows the spine at a slight casual clockwise tilt.
  ctx.rotate(((tilt || 0) + 8) * Math.PI / 180);
  ctx.translate(-size / 2, -size / 2);
  const pad = size * 0.24;
  const x = -pad, y = -pad, w = size + pad * 2, h = size + pad * 2;
  ctx.fillStyle = cloth(ctx, spec.material, spec.color);
  ctx.fillRect(x, y, w, h);
  if (spec.material === "marble") marble(ctx, hashString(spec.key + "loupe"), x, y, w, h);
  const shade = ctx.createLinearGradient(0, 0, 0, size);
  shade.addColorStop(0, "rgba(0,0,0,0.22)");
  shade.addColorStop(0.2, "rgba(0,0,0,0.04)");
  shade.addColorStop(0.48, "rgba(255,255,255,0.07)");
  shade.addColorStop(0.82, "rgba(0,0,0,0.05)");
  shade.addColorStop(1, "rgba(0,0,0,0.24)");
  ctx.fillStyle = shade;
  ctx.fillRect(x, y, w, h);

  const title = spineTitle(spec.title);
  let fontIndex = spec.font % FONTS.length;
  if (fontIndex === 5 && (title.length > 12 || /\s/.test(title) || light || spec.finish !== "ink")) fontIndex = 0;
  const font = FONTS[fontIndex];
  const text = font.caps ? title.toUpperCase() : title;
  const room = size * 0.82;
  const fontAt = (px: number) => `${font.style} ${font.weight} ${px}px ${font.family}`;
  const measure = (px: number) => {
    ctx.font = fontAt(px);
    return ctx.measureText(text).width + font.track * px * Math.max(0, text.length - 1);
  };
  let px = Math.min(size * 0.175, 30);
  let wide = measure(px);
  if (wide > room) { px = Math.max(11, (px * room) / wide); wide = measure(px); }
  const cx = size / 2;
  const cy = size / 2 + size * 0.01;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.font = fontAt(px);
  const tracking = font.track * px;
  const drawText = (dx: number, dy: number) => {
    if (font.track) {
      let tx = cx - wide / 2 + dx;
      for (const ch of text) {
        ctx.fillText(ch, tx, cy + dy);
        tx += ctx.measureText(ch).width + tracking;
      }
    } else ctx.fillText(text, cx - wide / 2 + dx, cy + dy);
  };
  const foil = spec.finish === "foil";
  if (spec.finish === "deboss") {
    ctx.fillStyle = light ? "rgba(255,255,255,0.55)" : "rgba(255,255,255,0.18)";
    drawText(0, 1.1);
    ctx.fillStyle = "rgba(0,0,0,0.4)";
    drawText(0, -0.8);
  } else {
    ctx.fillStyle = light ? "rgba(255,255,255,0.4)" : "rgba(0,0,0,0.35)";
    drawText(0, light ? 0.9 : 1.1);
  }
  ctx.fillStyle = foil ? foilFill(ctx, cy - px / 2, cy + px / 2) : spec.ink;
  drawText(0, 0);

  ctx.fillStyle = pattern(ctx, speckle(), 0.7);
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

// ---------------------------------------------------------------- caching

const sprites = new Map<string, HTMLCanvasElement>();

/** A cached sprite of the book at a device scale. */
export function sprite(spec: BookSpec, scale: number): HTMLCanvasElement {
  const id = `${spec.key}|${spec.w}|${spec.h}|${scale}`;
  const cached = sprites.get(id);
  if (cached) return cached;
  const { width, height } = spriteSize(spec);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(scale, scale);
  drawBook(ctx, spec);
  if (sprites.size > 96) sprites.delete(sprites.keys().next().value as string);
  sprites.set(id, canvas);
  return canvas;
}

export function paintInto(canvas: HTMLCanvasElement, spec: BookSpec, scale: number) {
  const { width, height } = spriteSize(spec);
  const pw = Math.ceil(width * scale);
  const ph = Math.ceil(height * scale);
  if (canvas.width !== pw) canvas.width = pw;
  if (canvas.height !== ph) canvas.height = ph;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  // Draw straight into the visible canvas: copying a cached sprite costs more than drawing it.
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, pw, ph);
  ctx.scale(scale, scale);
  drawBook(ctx, spec);
}
