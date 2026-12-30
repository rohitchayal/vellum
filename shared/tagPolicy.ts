import { pageKey } from "./tagPages";

/**
 * Personal working tags: only the reader adds these. Carrying only these tags leaves a highlight
 * without a topic, and deciding on one of them is not a decision about a topic.
 */
const COMPACT_MANUAL = new Set([
  "reel", "reels", "reelscontent", "reelcontent", "instagramreel", "instagramreels",
  "instareel", "instareels", "savedreels", "savedreel",
  "todo", "todos", "todolist", "todolists", "todofirst", "todolater", "todotoday",
  "done", "completed", "finished",
  "question", "questions",
  "idea1", "ideas1",
]);

export function isManualTag(name: string): boolean {
  return COMPACT_MANUAL.has(pageKey(name).replace(/[-_]/g, ""));
}

const GENERIC = new Set([
  "general", "generally", "generalities", "misc", "miscellaneous", "miscellany",
  "idea", "ideas", "note", "notes", "life", "thought", "thoughts",
  "other", "others", "random", "randoms", "stuff", "various",
  "uncategorized", "uncategorised", "unsorted", "untagged", "untitled",
  "thing", "things", "topic", "topics", "etc", "assorted",
  "général", "générale", "généraux", "divers", "diverses", "idée", "idées",
  "pensée", "pensées", "vie", "autre", "autres", "其他",
]);
const FILLER = new Set(["and", "or", "of", "the", "my", "some", "a", "an", "all", "et", "de", "la", "les"]);
const CONCATENATED = new Set([
  "generalideas", "generalidea", "generalnotes", "generalthoughts", "generallife",
  "generaltopics", "generalinfo", "generalinformation", "miscthoughts", "miscnotes",
  "miscideas", "miscellaneousnotes", "miscellaneousideas", "randomthoughts",
  "randomideas", "randomnotes", "randomstuff", "randomthings", "lifenotes",
  "lifethoughts", "lifeideas", "ideasandthoughts", "notesandideas", "thoughtsandideas",
  "ideasnotes", "otherstuff", "othertopics",
]);

/** Catch-all names the AI must never create or suggest. Specific compounds such as general-relativity remain valid. */
export function isCatchAllTag(name: string): boolean {
  const key = pageKey(name);
  if (!key) return false;
  const tokens = key.split("-").filter(Boolean);
  if (tokens.length === 1) return GENERIC.has(tokens[0]) || CONCATENATED.has(tokens[0]);
  const meaningful = tokens.filter((t) => !FILLER.has(t));
  return meaningful.length > 0 && meaningful.every((t) => GENERIC.has(t));
}

export function isForbiddenSuggestion(name: string): boolean {
  return isManualTag(name) || isCatchAllTag(name);
}
