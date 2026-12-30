/** @vitest-environment jsdom */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import config from "../vite.config";
import { nextBuildVersion, readBuildVersion, stampServiceWorker } from "../scripts/build-version";
import { APP_VERSION } from "../src/version";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.innerHTML = "";
  delete document.documentElement.dataset.unsaved;
  sessionStorage.clear();
});

describe("automatic release versions", () => {
  it("starts with matching source versions and generates increasing numeric versions", () => {
    const source = readFileSync("public/sw.js", "utf8");
    expect(readBuildVersion("public")).toBe(APP_VERSION);
    const first = nextBuildVersion();
    expect(first).toBeGreaterThan(67);
    expect(Number.isSafeInteger(first)).toBe(true);
    expect(nextBuildVersion(first, first)).toBe(first + 1);
    expect(nextBuildVersion(first - 100, first)).toBe(first + 1);
    expect(stampServiceWorker(source, first)).toContain('const CACHE = "vellum-shell-v' + first + '";');
  });

  it.each(["dist", "dist-demo"])("stamps the app and service worker together in %s", async (name) => {
    const dir = mkdtempSync(join(tmpdir(), "vellum-version-"));
    dirs.push(dir);
    const out = join(dir, name);
    mkdirSync(out);
    const cfg: any = typeof config === "function" ? await (config as any)({ command: "build", mode: "production" }) : config;
    const plugin = cfg.plugins.flat().find((p: any) => p?.name === "vellum-release-version");
    expect(plugin).toBeTruthy();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-30T22:00:00Z"));
    const build = async () => {
      const result = await plugin.config({ build: { outDir: out } }, { command: "build", mode: "production" });
      plugin.configResolved({ root: dir, publicDir: resolve("public"), build: { outDir: out } });
      writeFileSync(join(out, "sw.js"), readFileSync("public/sw.js"));
      await plugin.closeBundle();
      return JSON.parse(result.define.__VELLUM_BUILD_VERSION__) as number;
    };
    const first = await build();
    expect(first).toBeGreaterThan(67);
    expect(readBuildVersion(out)).toBe(first);
    const second = await build();
    expect(second).toBeGreaterThan(first);
    expect(readBuildVersion(out)).toBe(second);
    const dev = await plugin.config({}, { command: "serve", mode: "development" });
    expect(JSON.parse(dev.define.__VELLUM_BUILD_VERSION__)).toBe(APP_VERSION);
  });
});

describe("automatic update reloads", () => {
  async function setup(initialController = true) {
    vi.useFakeTimers();
    const listeners = new Map<string, () => void>();
    const sw = {
      controller: initialController ? {} : null,
      addEventListener: (name: string, cb: () => void) => listeners.set(name, cb),
      getRegistration: async () => undefined,
    };
    vi.stubGlobal("navigator", { serviceWorker: sw });
    const reload = vi.fn();
    vi.stubGlobal("window", new Proxy(window, {
      get(target, key) {
        if (key === "location") return { reload };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" && /^(addEventListener|removeEventListener|setTimeout|setInterval|clearTimeout|clearInterval)$/.test(String(key)) ? value.bind(target) : value;
      },
    }));
    const { watchServiceWorkerUpdates } = await import("../src/swUpdate");
    watchServiceWorkerUpdates();
    return { reload, change: () => listeners.get("controllerchange")!() };
  }

  it("waits while typing, then reloads once and prevents a loop", async () => {
    const { reload, change } = await setup();
    const input = document.createElement("textarea");
    document.body.appendChild(input);
    input.focus();
    change();
    await vi.advanceTimersByTimeAsync(4000);
    expect(reload).not.toHaveBeenCalled();
    input.blur();
    await vi.advanceTimersByTimeAsync(2000);
    expect(reload).toHaveBeenCalledTimes(1);
    change();
    await vi.advanceTimersByTimeAsync(2000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("waits for unsaved edits and open handwriting cards", async () => {
    const { reload, change } = await setup();
    document.documentElement.dataset.unsaved = "1";
    const card = document.createElement("div");
    card.className = "pop note-card";
    document.body.appendChild(card);
    change();
    expect(reload).not.toHaveBeenCalled();
    delete document.documentElement.dataset.unsaved;
    await vi.advanceTimersByTimeAsync(2000);
    expect(reload).not.toHaveBeenCalled();
    card.remove();
    await vi.advanceTimersByTimeAsync(2000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload on first installation or immediately after another automatic reload", async () => {
    let state = await setup(false);
    state.change();
    expect(state.reload).not.toHaveBeenCalled();
    vi.clearAllTimers();
    vi.resetModules();
    sessionStorage.setItem("vellum-sw-reloaded", String(Date.now()));
    state = await setup(true);
    state.change();
    expect(state.reload).not.toHaveBeenCalled();
  });
});
