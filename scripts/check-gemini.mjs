// Checks the Vellum Gemini key and model without printing the key.
// Usage: node scripts/check-gemini.mjs
try { process.loadEnvFile?.(".env"); } catch {}
const source = process.env.VELLUM_GEMINI_API_KEY ? "VELLUM_GEMINI_API_KEY" : process.env.GEMINI_API_KEY ? "GEMINI_API_KEY" : "";
const key = (process.env.VELLUM_GEMINI_API_KEY || process.env.GEMINI_API_KEY || "").trim();
const model = (process.env.VELLUM_GEMINI_MODEL || "gemini-3.8-flash").trim();
if (!key) {
  console.log("No key: set VELLUM_GEMINI_API_KEY.");
  process.exit(1);
}
const base = "https://generativelanguage.googleapis.com/v1beta";
const headers = { "x-goog-api-key": key, "content-type": "application/json" };
const list = await fetch(`${base}/models?pageSize=1000`, { headers });
const body = await list.json().catch(() => ({}));
const reason = body?.error?.details?.find?.((d) => d.reason)?.reason || "";
console.log(`key from ${source} (${key.length} chars, prefix ${key.slice(0, 3)}…): list models -> HTTP ${list.status}${reason ? ` ${reason}` : ""}`);
if (list.ok) {
  const flash = (body.models || []).map((m) => m.name.replace("models/", "")).filter((n) => /flash/.test(n) && !/tts|image|live|audio/.test(n));
  console.log(`flash text models: ${flash.join(", ")}`);
  console.log(`${model} listed: ${flash.includes(model) ? "yes" : "no"}`);
  const t0 = Date.now();
  const gen = await fetch(`${base}/models/${model}:generateContent`, { method: "POST", headers, body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Reply with the single word: ready" }] }] }) });
  const out = await gen.json().catch(() => ({}));
  console.log(`generate on ${model} -> HTTP ${gen.status} in ${Date.now() - t0} ms: ${(out?.candidates?.[0]?.content?.parts || []).map((p) => p.text).join("").trim() || out?.error?.message || ""}`);
}
process.exit(list.ok ? 0 : 1);
