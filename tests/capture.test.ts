import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { checkToken, makeToken, mountCapture } from "../server/capture";
import { Store } from "../server/store";

const dirs: string[] = [];
function store() {
  const dir = mkdtempSync(join(tmpdir(), "vellum-capture-"));
  dirs.push(dir);
  return new Store(dir);
}
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe("capture keys", () => {
  it("keeps only a hash and checks the whole key", () => {
    const db = store();
    const { id, token } = makeToken(db, "iPhone");
    const row = db.db.prepare("SELECT * FROM capture_tokens WHERE id = ?").get(id) as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain(token.split(".")[1]);
    expect(checkToken(db, `Bearer ${token}`)?.label).toBe("iPhone");
    expect(checkToken(db, `Bearer ${token}x`)).toBeNull();
    expect(checkToken(db, token.replace(/^vc_[a-f0-9]{12}/, "vc_000000000000"))).toBeNull();
    expect(checkToken(db, "")).toBeNull();
  });

  it("turns shared text, links and images into inbox cards, and stops after revoking", async () => {
    const db = store();
    const app = new Hono();
    mountCapture(app, db);
    const { id, token } = makeToken(db, "iPad");
    const send = (body: BodyInit, type: string, key = token) => app.request("/api/capture", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": type }, body });
    const quote = await send("A room of one's own\n— Virginia Woolf", "text/plain");
    expect(quote.status).toBe(201);
    const idea = await send(JSON.stringify({ text: "Margins first", as: "idea" }), "application/json");
    expect((await idea.json()).kind).toBe("idea");
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
    const image = await send(png, "image/png");
    const made = await image.json();
    expect(made.kind).toBe("image");
    expect(db.fileInfo(made.id, "image.png")?.size).toBe(png.length);
    const cards = db.pull(0).records.filter((change) => change.kind === "highlight").map((change) => Object.fromEntries(Object.entries(change.f).map(([key, [value]]) => [key, value])));
    expect(cards.map((card) => card.kind).sort()).toEqual(["idea", "image", "quote"]);
    expect(cards.every((card) => card.bookId === "inbox" && card.capturedFrom === "iPad")).toBe(true);
    expect(cards.find((card) => card.kind === "quote")?.attribution).toBe("Virginia Woolf");
    expect((await send("x", "text/plain", "nope")).status).toBe(401);
    const off = await app.request(`/api/capture/tokens/${id}`, { method: "DELETE" });
    expect(off.status).toBe(200);
    expect((await send("x", "text/plain")).status).toBe(401);
  });
});
