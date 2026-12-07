import { describe, expect, it } from "vitest";
import { pairingUrl } from "./pairing.ts";

describe("pairingUrl", () => {
  it("accepts QRsendr pairing links", () => {
    const id = "0123456789abcdef0123456789abcdef";
    expect(pairingUrl(`https://qrsendr.example/r/${id}`)?.pathname).toBe(`/r/${id}`);
    expect(pairingUrl(` http://192.168.1.5:8787/r/${id} `)?.host).toBe("192.168.1.5:8787");
  });
  it.each(["https://evil.example/login", "javascript:alert(1)", "not a url", "https://x/r/short", "ftp://x/r/0123456789abcdef0123456789abcdef"])(
    "rejects %s",
    (text) => expect(pairingUrl(text)).toBeNull(),
  );
});
