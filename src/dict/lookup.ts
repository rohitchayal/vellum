import { DEMO, demoRoot } from "../demo/demo";
export type DictEntry = { d: string; e?: string; p?: string; senses?: [string, string][]; syn?: string[] };
type Raw = DictEntry | { m: [string, string][]; s?: string[] };

const tables = new Map<string, Record<string, DictEntry>>();

const clean = (word: string) => word.toLowerCase().replace(/[\u2019]/g, "'").replace(/^[^a-z]+|[^a-z]+$/g, "");

function normalize(raw: Raw): DictEntry {
  if ("m" in raw) {
    const senses = raw.m || [];
    return { d: senses[0]?.[1] || "", p: senses[0]?.[0], senses, syn: raw.s || [] };
  }
  return raw;
}

const IRREGULAR: Record<string, string> = {
  better: "good", best: "good", worse: "bad", worst: "bad", went: "go", gone: "go", children: "child", men: "man", women: "woman",
  feet: "foot", teeth: "tooth", mice: "mouse", seen: "see", took: "take", taken: "take", made: "make", said: "say",
  thought: "think", brought: "bring", bought: "buy", caught: "catch", taught: "teach", felt: "feel", kept: "keep", meant: "mean",
  paid: "pay", ran: "run", stood: "stand", told: "tell", knew: "know", known: "know", wrote: "write", written: "write", spoke: "speak", spoken: "speak",
  gave: "give", given: "give", found: "find", held: "hold", heard: "hear", lost: "lose", led: "lead", rose: "rise",
  began: "begin", begun: "begin", broke: "break", broken: "break", chose: "choose", chosen: "choose", drove: "drive", ate: "eat", forgot: "forget",
  grew: "grow", hidden: "hide", sang: "sing", slept: "sleep", spent: "spend", threw: "throw", wore: "wear", won: "win", understood: "understand",
};

const undouble = (stem: string) => (/([^aeiou])\1$/.test(stem) && !/(ss|ll|ee|oo)$/.test(stem) ? stem.slice(0, -1) : stem);

/** Candidate base forms, most likely first. */
export function candidates(word: string): string[] {
  const w = clean(word);
  const list: string[] = [w];
  const add = (...xs: string[]) => { for (const x of xs) if (x.length >= 2 && !list.includes(x)) list.push(x); };
  if (IRREGULAR[w]) add(IRREGULAR[w]);
  if (w.endsWith("'s")) add(w.slice(0, -2));
  if (w.endsWith("ies") && w.length > 4) add(w.slice(0, -3) + "y");
  if (w.endsWith("ied") && w.length > 4) add(w.slice(0, -3) + "y");
  if (w.endsWith("ves") && w.length > 4) add(w.slice(0, -3) + "f", w.slice(0, -3) + "fe");
  if (w.endsWith("es") && w.length > 3) add(w.slice(0, -2), w.slice(0, -1));
  if (w.endsWith("s") && !w.endsWith("ss") && w.length > 3) add(w.slice(0, -1));
  if (w.endsWith("ed") && w.length > 3) {
    const base = w.slice(0, -2);
    add(base, base + "e", undouble(base));
    if (base.endsWith("i")) add(base.slice(0, -1) + "y");
  }
  if (w.endsWith("ing") && w.length > 4) {
    const base = w.slice(0, -3);
    add(base, base + "e", undouble(base));
    if (w.endsWith("ying")) add(w.slice(0, -4) + "ie");
  }
  if (w.endsWith("er") && w.length > 3) { const base = w.slice(0, -2); add(base, base + "e", undouble(base)); if (base.endsWith("i")) add(base.slice(0, -1) + "y"); }
  if (w.endsWith("est") && w.length > 4) { const base = w.slice(0, -3); add(base, base + "e", undouble(base)); if (base.endsWith("i")) add(base.slice(0, -1) + "y"); }
  if (w.endsWith("ily") && w.length > 4) add(w.slice(0, -3) + "y");
  if (w.endsWith("ly") && w.length > 3) add(w.slice(0, -2));
  if (w.includes("our")) add(w.replace("our", "or"));
  return list;
}

export function stem(word: string): string {
  return candidates(word)[1] || clean(word);
}

async function load(letter: string): Promise<Record<string, DictEntry> | null> {
  if (!/^[a-z]$/.test(letter)) return null;
  const cached = tables.get(letter);
  if (cached) return cached;
  try {
    const response = await fetch((DEMO ? demoRoot : "/") + "dict/" + letter + ".json");
    if (!response.ok) return null;
    const raw = (await response.json()) as Record<string, Raw>;
    const table: Record<string, DictEntry> = {};
    for (const [key, value] of Object.entries(raw)) table[key] = normalize(value);
    tables.set(letter, table);
    return table;
  } catch {
    return null;
  }
}

export async function lookup(word: string): Promise<DictEntry | null> {
  for (const candidate of candidates(word)) {
    const table = await load(candidate[0]);
    const hit = table?.[candidate];
    if (hit && hit.d) return hit;
  }
  return null;
}

export async function synonymsFor(word: string): Promise<string[]> {
  for (const candidate of candidates(word)) {
    const table = await load(candidate[0]);
    const hit = table?.[candidate];
    if (hit?.syn?.length) return hit.syn;
  }
  return [];
}

/** Warm the dictionary in the background, after the reader is idle, so the files are cached for offline use. */
export function warmDictionary(): void {
  const run = () => {
    for (const letter of "abcdefghijklmnopqrstuvwxyz") void load(letter);
  };
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  if (idle) idle(run, { timeout: 15000 });
  else window.setTimeout(run, 6000);
}
