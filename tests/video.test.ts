import { describe, expect, it } from "vitest";
import { youtubeId, youtubeStart, youtubeUrlIn } from "../shared/video";

describe("YouTube links", () => {
  it("finds the video id in every common link shape, and only for YouTube", () => {
    for (const url of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s", "https://youtu.be/dQw4w9WgXcQ?si=x", "https://m.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"]) expect(youtubeId(url)).toBe("dQw4w9WgXcQ");
    expect(youtubeId("https://example.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(youtubeId("https://www.youtube.com/@channel")).toBeNull();
    expect(youtubeId("javascript:alert(1)")).toBeNull();
  });
  it("reads a start time and picks the first YouTube link out of writing", () => {
    expect(youtubeStart("https://youtu.be/dQw4w9WgXcQ?t=90")).toBe(90);
    expect(youtubeStart("https://youtu.be/dQw4w9WgXcQ?t=1m30s")).toBe(90);
    expect(youtubeStart("https://youtu.be/dQw4w9WgXcQ")).toBe(0);
    expect(youtubeUrlIn("see https://example.com and https://youtu.be/dQw4w9WgXcQ today")).toBe("https://youtu.be/dQw4w9WgXcQ");
    expect(youtubeUrlIn("nothing here")).toBeNull();
  });
});
