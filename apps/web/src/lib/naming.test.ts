import { describe, expect, it } from "vitest";
import { mediaKind, mediaNames, timestamp } from "./naming.ts";

const at = (y: number, mo: number, d: number, h: number, mi: number, s: number) => new Date(y, mo - 1, d, h, mi, s).getTime();

describe("mediaNames", () => {
  it("names photos and videos by kind and time, keeping the extension", () => {
    const t = at(2026, 11, 18, 14, 32, 5);
    expect(
      mediaNames([
        { name: "IMG_2296.HEIC", type: "image/heic", lastModified: t },
        { name: "IMG_0420.MOV", type: "video/quicktime", lastModified: t + 1000 },
      ]),
    ).toEqual(["Photo_2026-11-18_14-32-05.heic", "Video_2026-11-18_14-32-06.mov"]);
  });

  it("numbers files from the same second", () => {
    const t = at(2026, 1, 2, 3, 4, 5);
    const names = mediaNames([0, 1, 2].map(() => ({ name: "image.jpg", type: "image/jpeg", lastModified: t })));
    expect(names).toEqual(["Photo_2026-01-02_03-04-05.jpg", "Photo_2026-01-02_03-04-05_2.jpg", "Photo_2026-01-02_03-04-05_3.jpg"]);
  });

  it("keeps the names of documents", () => {
    expect(mediaNames([{ name: "Tax return.pdf", type: "application/pdf", lastModified: 1 }])).toEqual(["Tax return.pdf"]);
  });

  it("falls back to now for missing or bogus timestamps", () => {
    const now = at(2026, 5, 6, 7, 8, 9);
    expect(mediaNames([{ name: "x.mov", type: "", lastModified: 0 }], now)).toEqual(["Video_2026-05-06_07-08-09.mov"]);
  });

  it("derives an extension from the type when the name has none", () => {
    const t = at(2026, 1, 1, 0, 0, 0);
    expect(mediaNames([{ name: "clip", type: "video/mp4", lastModified: t }])).toEqual(["Video_2026-01-01_00-00-00.mp4"]);
  });
});

describe("mediaKind / timestamp", () => {
  it("classifies by type or extension", () => {
    expect(mediaKind("a.HEIC", "")).toBe("photo");
    expect(mediaKind("a.bin", "video/mp4")).toBe("video");
    expect(mediaKind("a.zip", "application/zip")).toBeNull();
  });
  it("is filesystem-safe", () => {
    expect(timestamp(at(2026, 12, 31, 23, 59, 58))).toBe("2026-12-31_23-59-58");
  });
});
