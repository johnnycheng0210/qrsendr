import { describe, expect, it } from "vitest";
import { classifyPath } from "./peer.ts";

describe("classifyPath", () => {
  it.each([
    ["host", "host", undefined, "lan"],
    ["host", "prflx", "192.168.1.20", "lan"],
    ["prflx", "host", "abc.local", "lan"],
    ["host", "srflx", "203.0.113.9", "internet"],
    ["srflx", "host", undefined, "internet"],
    ["relay", "host", undefined, "relay"],
    ["prflx", "prflx", "8.8.8.8", "internet"],
    [undefined, undefined, undefined, "unknown"],
  ] as const)("%s ↔ %s (%s) → %s", (l, r, addr, expected) => {
    expect(classifyPath(l, r, addr)).toBe(expected);
  });
});
