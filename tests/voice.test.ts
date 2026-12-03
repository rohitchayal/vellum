import { describe, expect, it } from "vitest";
import { duration, tagsOf } from "../shared/vault";
import { transcribeAudio, VOICE_TYPES } from "../server/gemini";

describe("voice notes", () => {
  it("shows lengths as m:ss and never a zero for a real note", () => {
    expect(duration(0)).toBe("0:00");
    expect(duration(300)).toBe("0:01");
    expect(duration(61_400)).toBe("1:01");
    expect(duration(300_000)).toBe("5:00");
  });

  it("tags in a transcript count like tags in a comment", () => {
    expect(tagsOf("a comment #irony", undefined, "Margins argue back. #attention")).toEqual(expect.arrayContaining(["irony", "attention"]));
  });

  it("sends iPhone MP4 as m4a and laptop WebM as webm", () => {
    expect(VOICE_TYPES["audio/mp4"]).toBe("audio/m4a");
    expect(VOICE_TYPES["audio/webm"]).toBe("audio/webm");
  });

  it("refuses unknown, empty and oversized audio, and never calls out without the key", async () => {
    const saved = process.env.VELLUM_GEMINI_API_KEY;
    delete process.env.VELLUM_GEMINI_API_KEY;
    try {
      expect((await transcribeAudio(new Uint8Array([1]), "video/quicktime")).status).toBe(415);
      expect((await transcribeAudio(new Uint8Array(0), "audio/mp4")).status).toBe(400);
      expect((await transcribeAudio(new Uint8Array(13 * 1024 * 1024), "audio/webm;codecs=opus")).status).toBe(413);
      expect((await transcribeAudio(new Uint8Array([1, 2, 3]), "audio/mp4")).status).toBe(503);
    } finally {
      if (saved !== undefined) process.env.VELLUM_GEMINI_API_KEY = saved;
    }
  });
});
