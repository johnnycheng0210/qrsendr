import { describe, expect, it } from "vitest";
import { deviceName } from "./persist.ts";

describe("deviceName", () => {
  it.each([
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15", false, "iPhone"],
    ["Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)", true, "iPad"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15", true, "iPad"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15", false, "Mac"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36", false, "Windows PC"],
    ["Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/120 Safari/537.36", false, "Chromebook"],
    ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36", false, "computer"],
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36", true, "Android phone"],
    ["Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/120 Safari/537.36", true, "Android tablet"],
  ])("%s → %s", (ua, touch, expected) => {
    expect(deviceName(ua, touch)).toBe(expected);
  });
});

import { isApple, isHandheld } from "./persist.ts";

describe("isHandheld", () => {
  it("phones and tablets, not computers", () => {
    expect(isHandheld("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", true)).toBe(true);
    expect(isHandheld("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile", true)).toBe(true);
    expect(isHandheld("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", true)).toBe(true); // iPad
    expect(isHandheld("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", false)).toBe(false);
    expect(isHandheld("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", false)).toBe(false);
  });
});

describe("isApple", () => {
  it("detects iPhone/iPad, not Android", () => {
    expect(isApple("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", true)).toBe(true);
    expect(isApple("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", true)).toBe(true);
    expect(isApple("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile", true)).toBe(false);
  });
});
