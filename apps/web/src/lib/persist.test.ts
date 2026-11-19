import { describe, expect, it } from "vitest";
import { deviceName } from "./persist.ts";

describe("deviceName", () => {
  it.each([
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15", false, "iPhone"],
    ["Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)", true, "iPad"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15", true, "iPad"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15", false, "phone"],
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36", true, "Android phone"],
    ["Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/120 Safari/537.36", true, "Android tablet"],
  ])("%s → %s", (ua, touch, expected) => {
    expect(deviceName(ua, touch)).toBe(expected);
  });
});

import { isApple } from "./persist.ts";

describe("isApple", () => {
  it("detects iPhone/iPad, not Android", () => {
    expect(isApple("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", true)).toBe(true);
    expect(isApple("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", true)).toBe(true);
    expect(isApple("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile", true)).toBe(false);
  });
});
