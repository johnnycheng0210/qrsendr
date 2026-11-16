import { describe, expect, it } from "vitest";
import { sanitizeFileName, splitExtension, uniqueName } from "./names.ts";

describe("sanitizeFileName", () => {
  it.each([
    ["IMG_0001.HEIC", "IMG_0001.HEIC"],
    ["résumé.pdf", "résumé.pdf"],
    ["a/b\\c.txt", "c.txt"],
    ["../../etc/passwd", "passwd"],
    ['what?<>:"|*.jpg', "what_______.jpg"],
    ["trailing. . ", "trailing"],
    ["CON.txt", "_CON.txt"],
    ["lpt1", "_lpt1"],
    ["", "file"],
    ["...", "file"],
    [".hidden", "hidden"],
    ["tab\there", "tab_here"],
  ])("%j → %j", (input, expected) => {
    expect(sanitizeFileName(input)).toBe(expected);
  });

  it("caps very long names but keeps the extension", () => {
    const out = sanitizeFileName(`${"x".repeat(500)}.mov`);
    expect(out.length).toBe(200);
    expect(out.endsWith(".mov")).toBe(true);
  });

  it("normalises Unicode to NFC (iOS hands out NFD names)", () => {
    expect(sanitizeFileName("Café.jpg")).toBe("Café.jpg");
  });
});

describe("splitExtension", () => {
  it("splits on the last dot, not a leading one", () => {
    expect(splitExtension("a.tar.gz")).toEqual(["a.tar", ".gz"]);
    expect(splitExtension(".env")).toEqual([".env", ""]);
    expect(splitExtension("noext")).toEqual(["noext", ""]);
  });
});

describe("uniqueName", () => {
  it("numbers duplicates before the extension", async () => {
    const taken = new Set(["photo.jpg", "photo (1).jpg"]);
    expect(await uniqueName("photo.jpg", (n) => taken.has(n))).toBe("photo (2).jpg");
    expect(await uniqueName("new.jpg", (n) => taken.has(n))).toBe("new.jpg");
  });

  it("supports async checks", async () => {
    expect(await uniqueName("a", async (n) => n === "a")).toBe("a (1)");
  });
});
