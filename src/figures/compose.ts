import { compositeSvg, type FigureInk } from "../../shared/figures";

/** Figures big enough to draw on (icons, drop caps and rules are left alone). */
export const MIN_FIGURE = 64;

const dataUrls = new Map<string, Promise<string>>();
const composed = new Map<string, string>();

async function dataUrlOf(src: string): Promise<string> {
  let hit = dataUrls.get(src);
  if (!hit) {
    hit = fetch(src).then((response) => response.blob()).then((blob) => new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    }));
    dataUrls.set(src, hit);
    hit.catch(() => dataUrls.delete(src));
  }
  return hit;
}

/** The picture with its ink drawn on, as an image URL of the same size (so the page layout does not move). */
export async function inkedUrl(src: string, ink: FigureInk): Promise<string> {
  const key = `${src}|${ink.id}|${ink.updatedAt}|${ink.strokes.length}`;
  const hit = composed.get(key);
  if (hit) return hit;
  const svg = compositeSvg(await dataUrlOf(src), ink.w, ink.h, ink.strokes);
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  composed.set(key, url);
  return url;
}
