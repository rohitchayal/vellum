const PALETTE = ["#6c3838", "#234036", "#3c342c", "#1a3044", "#443952", "#6a4f2e", "#4b3e39", "#1b3a30", "#5c3d49", "#24312e", "#3a4558", "#3e4c38", "#722f3e", "#2a3d49"];

export function hashColor(seed: string): { color: string; ink: string } {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const color = PALETTE[(hash >>> 0) % PALETTE.length];
  return { color, ink: inkFor(color) };
}

export function isCloth(hex: string): boolean {
  const { r, g, b } = rgb(hex);
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance > 0.14 && luminance < 0.84;
}

export function inkFor(hex: string): string {
  const { r, g, b } = rgb(hex);
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance > 0.62 ? "#241c16" : "#f4efe6";
}

export async function colorFromBlob(blob: Blob): Promise<{ color: string; ink: string } | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = 24;
    canvas.height = 24;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, 24, 24);
    const data = context.getImageData(0, 0, 24, 24).data;
    let r = 0, g = 0, b = 0, weight = 0;
    for (let i = 0; i < data.length; i += 16) {
      if (data[i + 3] < 200) continue;
      const red = data[i], green = data[i + 1], blue = data[i + 2];
      const max = Math.max(red, green, blue);
      const min = Math.min(red, green, blue);
      const luminance = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
      if (luminance > 0.92 || luminance < 0.05) continue;
      const saturation = max === 0 ? 0 : (max - min) / max;
      const sample = 0.2 + saturation * saturation;
      r += red * sample;
      g += green * sample;
      b += blue * sample;
      weight += sample;
    }
    bitmap.close();
    if (!weight) return null;
    return clothColor(Math.round(r / weight), Math.round(g / weight), Math.round(b / weight));
  } catch {
    return null;
  }
}

export function clothColor(r: number, g: number, b: number): { color: string; ink: string } {
  let { h, s, l } = hsl(r, g, b);
  if (s < 0.08) {
    l = l > 0.7 ? 0.78 : 0.32;
    s = 0.04;
  } else {
    s = Math.min(0.62, Math.max(0.38, s));
    l = l > 0.72 ? 0.62 : Math.min(0.46, Math.max(0.28, l));
  }
  const color = hex(hslToRgb(h, s, l));
  return { color, ink: inkFor(color) };
}

function rgb(hex: string) {
  const value = hex.replace("#", "");
  return { r: parseInt(value.slice(0, 2), 16), g: parseInt(value.slice(2, 4), 16), b: parseInt(value.slice(4, 6), 16) };
}

function hsl(r: number, g: number, b: number) {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max === R) h = ((G - B) / d) % 6;
  else if (max === G) h = (B - R) / d + 2;
  else h = (R - G) / d + 4;
  return { h: h * 60, s, l };
}

function hslToRgb(h: number, s: number, l: number) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) };
}

function hex({ r, g, b }: { r: number; g: number; b: number }) {
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}

export function mix(hexColor: string, amount: number, toward: "white" | "black"): string {
  const { r, g, b } = rgb(hexColor);
  const target = toward === "white" ? 255 : 0;
  const blend = (channel: number) => Math.round(channel + (target - channel) * amount);
  return hex({ r: blend(r), g: blend(g), b: blend(b) });
}
