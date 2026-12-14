import { describe, expect, it } from "vitest";
import { jumpMaySave } from "../shared/jump";

describe("reading progress after a highlight jump", () => {
  it("never saves the jump, saves a move only once it reaches the saved place, and honours Continue here", () => {
    expect(jumpMaySave("jump", 0.8, 0.2)).toBe(false);
    expect(jumpMaySave("jump", 0.2, 0.9)).toBe(false);
    expect(jumpMaySave("move", 0.8, 0.25)).toBe(false);
    expect(jumpMaySave("move", 0.8, 0.79)).toBe(false);
    expect(jumpMaySave("move", 0.8, 0.8)).toBe(true);
    expect(jumpMaySave("move", 0.8, 0.85)).toBe(true);
    expect(jumpMaySave("continue", 0.8, 0.2)).toBe(true);
  });
});
