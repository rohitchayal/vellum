import { describe, expect, it } from "vitest";
import { DEFAULT_WPM, EMPTY_SPEED, addSample, nextMode, timeLeftLabel, type Speed } from "../shared/readingTime";

describe("reading time: speed estimate", () => {
  it("starts at about 250 wpm and moves toward the measured speed", () => {
    expect(EMPTY_SPEED.wpm).toBe(DEFAULT_WPM);
    // 300 words in 60 s = 300 wpm.
    const one = addSample(EMPTY_SPEED, 300, 60_000);
    expect(one.samples).toBe(1);
    expect(one.wpm).toBeGreaterThan(250);
    expect(one.wpm).toBeLessThan(300);
    let speed: Speed = EMPTY_SPEED;
    for (let i = 0; i < 10; i++) speed = addSample(speed, 150, 30_000);
    expect(speed.wpm).toBe(300);
  });
  it("ignores idle gaps, fast flips, going back and tiny stays", () => {
    const base = addSample(EMPTY_SPEED, 250, 60_000);
    expect(addSample(base, 250, 4 * 60_000)).toBe(base); // idle over 3 minutes
    expect(addSample(base, 250, 1_000)).toBe(base); // flip
    expect(addSample(base, 2000, 10_000)).toBe(base); // far too fast to be reading
    expect(addSample(base, -200, 30_000)).toBe(base); // went back
    expect(addSample(base, 0, 30_000)).toBe(base);
  });
});

describe("reading time: wording and cycle", () => {
  it("formats like Kindle", () => {
    expect(timeLeftLabel(100, 250, "chapter")).toBe("Less than a minute left in chapter");
    expect(timeLeftLabel(1000, 250, "chapter")).toBe("4 min left in chapter");
    expect(timeLeftLabel(250 * 135, 250, "book")).toBe("2 h 15 min left in book");
    expect(timeLeftLabel(250 * 60, 250, "book")).toBe("1 h left in book");
  });
  it("cycles hidden, chapter, book, hidden (book straight away when there is no chapter)", () => {
    expect(nextMode("hidden", true)).toBe("chapter");
    expect(nextMode("chapter", true)).toBe("book");
    expect(nextMode("book", true)).toBe("hidden");
    expect(nextMode("hidden", false)).toBe("book");
  });
});
