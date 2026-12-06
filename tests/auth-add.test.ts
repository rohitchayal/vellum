import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The gate reads VELLUM_PASSWORD at import time, so these tests load it in isolation.
 * The password used here is only for the test and is not a real secret.
 */
const PASS = "vellum-test-password";

afterEach(() => {
  delete process.env.VELLUM_PASSWORD;
  vi.resetModules();
});

async function appWithGate() {
  process.env.VELLUM_PASSWORD = PASS;
  vi.resetModules();
  const { gate, safeNext } = await import("../server/auth");
  const app = new Hono();
  app.use("*", gate);
  app.get("/add", (c) => c.text("add-shell"));
  app.get("/", (c) => c.text("library"));
  return { app, safeNext };
}

describe("safeNext", () => {
  it("only allows the /add handoff path", async () => {
    const { safeNext } = await appWithGate();
    expect(safeNext("/add?url=https%3A%2F%2Fexample.com%2Fa")).toBe("/add?url=https%3A%2F%2Fexample.com%2Fa");
    expect(safeNext("/add?title=Still%20Born&author=Nettel")).toBe("/add?title=Still%20Born&author=Nettel");
    expect(safeNext("/")).toBe("/");
    expect(safeNext("/read/x")).toBe("/");
    expect(safeNext("https://evil.example/add")).toBe("/");
    expect(safeNext("//evil.example")).toBe("/");
    expect(safeNext("/add/../login")).toBe("/");
    expect(safeNext("/add\nLocation: https://evil.example")).toBe("/");
  });
});

describe("sign-in continues to /add", () => {
  it("shows the login page for an unauthenticated /add visit, then returns there after a correct password", async () => {
    const { app } = await appWithGate();
    const next = "/add?url=" + encodeURIComponent("https://example.com/essay");
    const shown = await app.request(next, { headers: { accept: "text/html" } });
    expect(shown.status).toBe(401);
    const html = await shown.text();
    expect(html).toContain("Private preview");
    expect(html).toContain(`name="next"`);
    expect(html).toContain(next.replace(/&/g, "&amp;"));
    expect(html).not.toContain("add-shell");

    const body = new URLSearchParams({ password: PASS, next });
    const opened = await app.request("/login", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
    expect(opened.status).toBe(303);
    expect(opened.headers.get("location")).toBe(next);
    const cookie = opened.headers.get("set-cookie") || "";
    expect(cookie).toMatch(/vellum_session=/);
    expect(cookie).toMatch(/HttpOnly/i);

    const again = await app.request(next, { headers: { accept: "text/html", cookie: cookie.split(";")[0]! } });
    expect(again.status).toBe(200);
    expect(await again.text()).toBe("add-shell");
  });

  it("ignores an unsafe next and does not leak the form onto a foreign site", async () => {
    const { app } = await appWithGate();
    const body = new URLSearchParams({ password: PASS, next: "https://evil.example/phish" });
    const opened = await app.request("/login", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
    expect(opened.status).toBe(303);
    expect(opened.headers.get("location")).toBe("/");
  });

  it("keeps the next path when the password is wrong", async () => {
    const { app } = await appWithGate();
    const next = "/add?title=Still%20Born&author=Nettel";
    const body = new URLSearchParams({ password: "nope", next });
    const failed = await app.request("/login", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
    expect(failed.status).toBe(401);
    const html = await failed.text();
    expect(html).toContain("That is not the password.");
    expect(html).toContain(next.replace(/&/g, "&amp;"));
  });
});
