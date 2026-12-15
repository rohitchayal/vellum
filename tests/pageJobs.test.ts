import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/store";
import { PageJobs } from "../server/pageJobs";

const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const fresh = () => new Store(mkdtempSync(join(tmpdir(), "vellum-pj-")));
const records = (s: Store) => s.db.prepare("SELECT f FROM records WHERE kind = 'highlight'").all() as { f: string }[];
const ok = (texts: string[]) => ({ status: 200, body: { highlights: texts.map((text, i) => ({ key: "u" + i, text, circled: [], margin: [], comment: "" })), title: "Deep Work", author: "Cal Newport" } });

describe("page photos read in the background", () => {
  it("success writes each underline as an Inbox quote note and deletes the photo", async () => {
    const s = fresh();
    const jobs = new PageJobs(s, async () => ok(["Read #slowly.", "Focus on one thing."]), 1);
    const job = jobs.add(jpg, "image/jpeg");
    expect(s.fileInfo(job.id, "page.jpg")).not.toBeNull();
    await jobs.run();
    expect(jobs.list()).toEqual([]);
    expect(s.fileInfo(job.id, "page.jpg")).toBeNull();
    const rows = records(s);
    expect(rows).toHaveLength(2);
    const fields = rows.map((r) => JSON.parse(r.f) as Record<string, [unknown, number]>);
    expect(fields.map((f) => f.text[0]).sort()).toEqual(["Focus on one thing.", "Read #slowly."]);
    expect(fields[0].bookId[0]).toBe("inbox");
    expect(fields[0].kind[0]).toBe("quote");
    expect(fields[0].work[0]).toBe("Deep Work");
    expect(fields[0].attribution[0]).toBe("Cal Newport");
  });

  it("failure keeps the photo and marks the job failed with a reason; retry reads it again", async () => {
    const s = fresh();
    let fail = true;
    let calls = 0;
    const jobs = new PageJobs(s, async () => { calls++; return fail ? { status: 415, body: { message: "Unreadable." } } : ok(["Kept."]); }, 1);
    const job = jobs.add(jpg, "image/jpeg");
    await jobs.run();
    expect(jobs.get(job.id)).toMatchObject({ state: "failed", attempts: 1, error: "Unreadable.", unreadable: 1 });
    expect(s.fileInfo(job.id, "page.jpg")).not.toBeNull();
    expect(records(s)).toHaveLength(0);
    fail = false;
    expect(jobs.retry(job.id)).toBe(true);
    await jobs.run();
    expect(calls).toBe(2);
    expect(jobs.list()).toEqual([]);
    expect(records(s)).toHaveLength(1);
  });

  it("retries a transient error once with backoff", async () => {
    const s = fresh();
    let calls = 0;
    const jobs = new PageJobs(s, async () => (++calls === 1 ? { status: 502, body: { message: "Busy." } } : ok(["After retry."])), 1);
    jobs.add(jpg, "image/jpeg");
    await jobs.run();
    expect(calls).toBe(2);
    expect(records(s)).toHaveLength(1);

    let always = 0;
    const s2 = fresh();
    const bad = new PageJobs(s2, async () => { always++; return { status: 503 - 1, body: { message: "Busy." } }; }, 1);
    const j2 = bad.add(jpg, "image/jpeg");
    await bad.run();
    expect(always).toBe(2);
    expect(bad.get(j2.id)).toMatchObject({ state: "failed", unreadable: 0 });
  });

  it("paste text instead saves an Inbox quote and removes the photo and job; dismiss does too", async () => {
    const s = fresh();
    const jobs = new PageJobs(s, async () => ({ status: 415, body: { message: "Unreadable." } }), 1);
    const a = jobs.add(jpg, "image/jpeg");
    const b = jobs.add(new Uint8Array([0xff, 0xd8, 9, 9]), "image/jpeg");
    await jobs.run();
    expect(jobs.paste(a.id, "Typed passage #focus")).not.toBeNull();
    expect(jobs.dismiss(b.id)).toBe(true);
    expect(jobs.list()).toEqual([]);
    expect(s.fileInfo(a.id, "page.jpg")).toBeNull();
    expect(s.fileInfo(b.id, "page.jpg")).toBeNull();
    const rows = records(s);
    expect(rows).toHaveLength(1);
    expect((JSON.parse(rows[0].f) as Record<string, [unknown, number]>).text[0]).toBe("Typed passage #focus");
  });

  it("a job left reading by a restart goes back in line", async () => {
    const s = fresh();
    const jobs = new PageJobs(s, async () => ok(["x"]), 1);
    const job = jobs.add(jpg, "image/jpeg");
    s.db.prepare("UPDATE page_jobs SET state = 'reading'").run();
    const again = new PageJobs(s, async () => ok(["x"]), 1);
    expect(again.get(job.id)?.state).toBe("queued");
  });
  it("no underlines: a handwritten notebook page is saved whole as one Inbox note, titled, and the photo goes", async () => {
    const s = fresh();
    const jobs = new PageJobs(s, async () => ({ status: 200, body: { highlights: [], title: "", author: "", wholePage: { title: "Morning pages", text: "Write every day.\nBuild #habits slowly." } } }), 1);
    const job = jobs.add(jpg, "image/jpeg");
    await jobs.run();
    expect(jobs.list()).toEqual([]);
    expect(s.fileInfo(job.id, "page.jpg")).toBeNull();
    const rows = records(s);
    expect(rows).toHaveLength(1);
    const f = JSON.parse(rows[0].f) as Record<string, [unknown, number]>;
    expect(f.text[0]).toBe("Write every day.\nBuild #habits slowly.");
    expect(f.work[0]).toBe("Morning pages");
    expect(f.bookId[0]).toBe("inbox");
  });

  it("nothing readable at all: the job fails and keeps the photo", async () => {
    const s = fresh();
    const jobs = new PageJobs(s, async () => ({ status: 200, body: { highlights: [], title: "", author: "", wholePage: null } }), 1);
    const job = jobs.add(jpg, "image/jpeg");
    await jobs.run();
    expect(jobs.get(job.id)).toMatchObject({ state: "failed", error: "Nothing could be read on this page" });
    expect(s.fileInfo(job.id, "page.jpg")).not.toBeNull();
  });
});
