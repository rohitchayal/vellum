import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/store";
import { backfillYouTubeTitles, isYouTube } from "../server/youtube";
import { materialize } from "../shared/sync";

describe("small fixes", () => {
  it("knows YouTube links", () => {
    expect(isYouTube("https://youtu.be/abc")).toBe(true);
    expect(isYouTube("https://www.youtube.com/watch?v=abc")).toBe(true);
    expect(isYouTube("https://example.com/youtube.com")).toBe(false);
  });

  it("backfill fixes only '- YouTube' Inbox link titles, once", async () => {
    const s = new Store(mkdtempSync(join(tmpdir(), "vellum-yt-")));
    const t = Date.now();
    const put = (id: string, row: Record<string, unknown>) => s.apply([{ kind: "highlight", id, f: Object.fromEntries(Object.entries(row).map(([k, v]) => [k, [v, t]])) }], t);
    put("n-a", { bookId: "inbox", kind: "link", text: "- YouTube", url: "https://youtu.be/aaa" });
    put("n-b", { bookId: "inbox", kind: "link", text: "A real title", url: "https://youtu.be/bbb" });
    put("n-c", { bookId: "inbox", kind: "idea", text: "- YouTube" });
    let calls = 0;
    const lookup = async () => { calls++; return "Real video title"; };
    expect(await backfillYouTubeTitles(s, lookup)).toBe(1);
    const text = (id: string) => materialize<Record<string, unknown>>(id, (s.all().find((r) => r.id === id)!).f).text;
    expect(text("n-a")).toBe("Real video title");
    expect(text("n-b")).toBe("A real title");
    expect(text("n-c")).toBe("- YouTube");
    expect(await backfillYouTubeTitles(s, lookup)).toBe(0);
    expect(calls).toBe(1);
  });
});
