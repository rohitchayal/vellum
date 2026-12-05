import { useEffect, useMemo, useRef, useState } from "react";
import { MEANING_MAX, VectorMatrix, pickMeaning, worthEmbedding } from "../../shared/meaning";
import { ensureVectors, getMatrix, queryVector } from "../sync/vectors";

/**
 * Search by meaning for the Vault. Typing never waits on it: keyword results appear as before, and a beat after
 * the last keystroke (and only for a query worth sending) the query's vector is fetched once, cached, and ranked
 * against the vectors held on this device. Offline, or with no vectors yet, nothing changes except a small hint.
 */

export type MeaningState = "idle" | "waiting" | "ready" | "offline" | "off";

const DEBOUNCE_MS = 550;

export function useMeaning(text: string, ids: Map<string, unknown>): { matches: { id: string; score: number }[]; state: MeaningState; forText: string } {
  const query = text.trim();
  const [done, setDone] = useState<{ text: string; vector: Float32Array | null; matrix: VectorMatrix | null; state: MeaningState }>({ text: "", vector: null, matrix: null, state: "idle" });
  const [version, setVersion] = useState(0);
  const seen = useRef(0);

  // New vectors arrived from the server: rank again against them.
  useEffect(() => {
    const on = () => setVersion((value) => value + 1);
    window.addEventListener("vellum:vectors", on);
    return () => window.removeEventListener("vellum:vectors", on);
  }, []);

  useEffect(() => {
    if (!worthEmbedding(query)) { setDone((was) => (was.state === "idle" && !was.text ? was : { text: "", vector: null, matrix: null, state: "idle" })); return; }
    const run = ++seen.current;
    const timer = window.setTimeout(async () => {
      let matrix = await getMatrix();
      if (!matrix || !matrix.size) {
        await ensureVectors();
        matrix = await getMatrix();
      }
      if (run !== seen.current) return;
      if (!matrix || !matrix.size) { setDone({ text: query, vector: null, matrix: null, state: "off" }); return; }
      const out = await queryVector(query);
      if (run !== seen.current) return;
      if ("failed" in out) { setDone({ text: query, vector: null, matrix, state: out.failed === "offline" ? "offline" : "off" }); return; }
      setDone({ text: query, vector: out.vector, matrix, state: "ready" });
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, version]);

  const matches = useMemo(() => {
    if (done.state !== "ready" || !done.vector || !done.matrix || done.text !== query) return [];
    return pickMeaning(done.matrix.scores(done.vector, (id) => ids.has(id)), MEANING_MAX);
  }, [done, query, ids]);

  const state: MeaningState = !worthEmbedding(query) ? "idle" : done.text === query ? done.state : "waiting";
  return { matches, state, forText: done.text };
}
