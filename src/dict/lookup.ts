export type DictEntry = { d: string; e?: string; p?: string };

const tables = new Map<string, Record<string, DictEntry>>();

const SYNONYMS: Record<string, string[]> = {
  acknowledged: ["admitted", "accepted", "recognized", "granted"],
  acknowledge: ["admit", "accept", "recognize", "grant"],
  truth: ["fact", "reality", "verity"],
  fortune: ["wealth", "luck", "riches"],
  property: ["possession", "holdings"],
  universally: ["generally", "commonly", "everywhere"],
  universal: ["general", "common", "worldwide"],
  wife: ["spouse", "partner"],
  possession: ["ownership", "hold"],
  neighbourhood: ["vicinity", "district", "area"],
  neighborhood: ["vicinity", "district", "area"],
};

export async function lookup(word: string): Promise<DictEntry | null> {
  const cleaned = word.toLowerCase().replace(/[^a-z'-]/g, "");
  if (!cleaned) return null;
  for (const candidate of candidates(cleaned)) {
    const table = await load(candidate[0]);
    if (!table) continue;
    const hit = table[candidate];
    if (hit) return hit;
  }
  return null;
}

export function synonymsFor(word: string): string[] {
  const cleaned = word.toLowerCase().replace(/[^a-z'-]/g, "");
  return SYNONYMS[cleaned] || SYNONYMS[stem(cleaned)] || [];
}

export function candidates(word: string): string[] {
  const list = [word, stem(word)];
  if (word.endsWith("ed") && word.length > 4) list.push(word.slice(0, -1));
  // horses → horse, changes → change, making → make/mak, walking → walk
  if (word.endsWith("s") && word.length > 3) list.push(word.slice(0, -1));
  if (word.endsWith("ing") && word.length > 5) list.push(word.slice(0, -3), `${word.slice(0, -3)}e`);
  if (word.includes("our")) list.push(word.replaceAll("our", "or"));
  return [...new Set(list.filter(Boolean))];
}

export function stem(word: string): string {
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith("ied") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith("ed") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("es") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("ly") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("s") && word.length > 3) return word.slice(0, -1);
  return word;
}

async function load(letter: string): Promise<Record<string, DictEntry> | null> {
  if (!/^[a-z]$/.test(letter)) return null;
  const cached = tables.get(letter);
  if (cached) return cached;
  const response = await fetch(`/dict/${letter}.json`);
  if (!response.ok) return null;
  const table = (await response.json()) as Record<string, DictEntry>;
  tables.set(letter, table);
  return table;
}
