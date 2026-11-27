import { describe, expect, it } from "vitest";
import { formatBytes, formatDuration, formatRate, plural, RateMeter } from "./format.ts";

describe("format", () => {
  it.each([
    [0, "0 B"],
    [999, "999 B"],
    [1000, "1.00 KB"],
    [1536, "1.54 KB"],
    [12_345_678, "12.3 MB"],
    [2_000_000_000, "2.00 GB"],
    [-1, "–"],
  ])("formatBytes(%d) = %s", (n, s) => expect(formatBytes(n)).toBe(s));

  it("formats rates and durations", () => {
    expect(formatRate(0)).toBe("–");
    expect(formatRate(25_000_000)).toBe("25.0 MB/s");
    expect(formatDuration(0.2)).toBe("1 s");
    expect(formatDuration(45)).toBe("45 s");
    expect(formatDuration(150)).toBe("3 min");
    expect(formatDuration(3900)).toBe("1 h 5 min");
    expect(formatDuration(Number.NaN)).toBe("–");
  });

  it("pluralises", () => {
    expect(plural(1, "file")).toBe("1 file");
    expect(plural(3, "file")).toBe("3 files");
  });
});

describe("RateMeter", () => {
  it("smooths samples", () => {
    const m = new RateMeter(0.5);
    expect(m.sample(0, 0)).toBe(0);
    expect(m.sample(1000, 1000)).toBe(1000);
    expect(m.sample(2000, 4000)).toBe(2000); // 1000 + 0.5 * (3000 - 1000)
  });

  it("restarts when the counter goes backwards (a new transfer)", () => {
    const m = new RateMeter();
    m.sample(0, 0);
    m.sample(1000, 5000);
    const before = m.sample(2000, 100);
    expect(before).toBeGreaterThan(0);
  });
});

describe("RateMeter stalls", () => {
  it("drops to 0 when no bytes arrive for 2 s, then restarts from the new rate", () => {
    const m = new RateMeter(0.3, 2000);
    m.sample(0, 0);
    expect(m.sample(1000, 10_000_000)).toBeCloseTo(10_000_000);
    expect(m.sample(2000, 10_000_000)).toBeGreaterThan(0); // brief pause: keep the estimate
    expect(m.sample(3500, 10_000_000)).toBe(0); // stalled
    expect(m.sample(4500, 15_000_000)).toBeCloseTo(5_000_000); // fresh, not a decayed average
  });
});

