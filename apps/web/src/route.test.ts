import { describe, expect, it } from "vitest";
import { route } from "./route.ts";

describe("route", () => {
  it("maps / to the PC page", () => {
    expect(route("/")).toEqual({ page: "receiver" });
  });
  it("maps /r/<32 hex> to the phone page", () => {
    const id = "0123456789abcdef0123456789ABCDEF";
    expect(route(`/r/${id}`)).toEqual({ page: "sender", roomId: id.toLowerCase() });
    expect(route(`/r/${id}/`)).toEqual({ page: "sender", roomId: id.toLowerCase() });
  });
  it("maps /privacy", () => {
    expect(route("/privacy")).toEqual({ page: "privacy" });
  });
  it("maps /lab to the picker lab", () => {
    expect(route("/lab")).toEqual({ page: "lab" });
  });
  it.each(["/r/short", "/r/", "/x", "/r/0123456789abcdef0123456789abcdefg"])("rejects %s", (path) => {
    expect(route(path)).toEqual({ page: "not-found" });
  });
});
