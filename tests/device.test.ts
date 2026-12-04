import { describe, expect, it } from "vitest";
import { detectIPad } from "../shared/device";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const OLD_IPAD = "Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1";
const CHROME_WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const ANDROID_TAB = "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

describe("detectIPad", () => {
  it("iPadOS Safari, which reports itself as a Mac with touch", () => {
    expect(detectIPad({ userAgent: MAC, platform: "MacIntel", maxTouchPoints: 5, coarse: true })).toBe(true);
    expect(detectIPad({ userAgent: MAC, platform: "MacIntel", maxTouchPoints: 5, coarse: false })).toBe(true); // keyboard/trackpad attached
  });
  it("an iPad user agent (older iPadOS, or a requested mobile site)", () => {
    expect(detectIPad({ userAgent: OLD_IPAD, platform: "iPad", maxTouchPoints: 5, coarse: true })).toBe(true);
  });
  it("a Mac laptop or desktop is not an iPad", () => {
    expect(detectIPad({ userAgent: MAC, platform: "MacIntel", maxTouchPoints: 0, coarse: false })).toBe(false);
  });
  it("iPhone, Windows/Linux laptops and Android tablets are not iPads", () => {
    expect(detectIPad({ userAgent: IPHONE, platform: "iPhone", maxTouchPoints: 5, coarse: true })).toBe(false);
    expect(detectIPad({ userAgent: CHROME_WIN, platform: "Win32", maxTouchPoints: 10, coarse: false })).toBe(false);
    expect(detectIPad({ userAgent: ANDROID_TAB, platform: "Linux armv8l", maxTouchPoints: 10, coarse: true })).toBe(false);
  });
  it("the Playwright iPad profile (Mac UA, touch, coarse pointer) counts as an iPad", () => {
    expect(detectIPad({ userAgent: MAC, platform: "Linux x86_64", maxTouchPoints: 0, coarse: true })).toBe(true);
  });
});
