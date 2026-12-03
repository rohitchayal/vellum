import { describe, expect, it } from "vitest";
import { offerResume, percentLabel } from "../shared/resume";
import { deviceName } from "../src/sync/device";

const here = { place: { spineIndex: 2, charOffset: 100, at: 1000, deviceId: "mac" }, progress: 0.3 };

describe("reading position across devices", () => {
  it("offers a newer place from another device when it differs a lot", () => {
    expect(offerResume(here, { place: { spineIndex: 4, charOffset: 0, at: 2000, deviceId: "phone" }, progress: 0.5 }, "mac")).toBe(true);
    expect(offerResume(here, { place: { spineIndex: 2, charOffset: 900, at: 2000, deviceId: "phone" }, progress: 0.35 }, "mac")).toBe(true);
  });
  it("stays quiet for small moves, own writes, older places and dismissed ones", () => {
    expect(offerResume(here, { place: { spineIndex: 2, charOffset: 120, at: 2000, deviceId: "phone" }, progress: 0.305 }, "mac")).toBe(false);
    expect(offerResume(here, { place: { spineIndex: 5, charOffset: 0, at: 2000, deviceId: "mac" }, progress: 0.6 }, "mac")).toBe(false);
    expect(offerResume(here, { place: { spineIndex: 5, charOffset: 0, at: 900, deviceId: "phone" }, progress: 0.6 }, "mac")).toBe(false);
    expect(offerResume(here, { place: { spineIndex: 5, charOffset: 0, at: 2000, deviceId: "phone" }, progress: 0.6 }, "mac", 2000)).toBe(false);
    expect(offerResume(here, { place: { spineIndex: 5, charOffset: 0 }, progress: 0.6 }, "mac")).toBe(false);
  });
  it("labels percent and devices plainly", () => {
    expect(percentLabel(0.704)).toBe("70%");
    expect(percentLabel(1.2)).toBe("100%");
    expect(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", 5)).toBe("iPhone");
    expect(deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5)).toBe("iPad");
    expect(deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0)).toBe("Mac");
    expect(deviceName("Mozilla/5.0 (X11; Linux x86_64)", 0)).toBe("laptop");
  });
});
