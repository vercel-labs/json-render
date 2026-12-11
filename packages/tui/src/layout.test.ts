import { describe, expect, it } from "vitest";
import { resolveStyle } from "./layout";

const frame = { theme: {} } as never;

describe("resolveStyle link", () => {
  it("keeps a safe URL", () => {
    expect(resolveStyle(frame, { link: "https://example.com/x" })).toEqual({
      link: "https://example.com/x",
    });
  });

  it("strips control characters before the hyperlink sees them", () => {
    expect(
      resolveStyle(frame, { link: "https://example.com/\u001b]0;pwned\u0007" }),
    ).toEqual({ link: "https://example.com/]0;pwned" });
    expect(
      resolveStyle(frame, { link: "https://example.com/\u009b2J\r\n" }),
    ).toEqual({ link: "https://example.com/2J" });
  });

  it("drops an unsafe link", () => {
    expect(resolveStyle(frame, { link: "javascript:alert(1)" })).toEqual({});
    expect(
      resolveStyle(frame, { link: "data:text/html,<script>" }),
    ).toEqual({});
  });

  it("leaves no escape characters in a junk link", () => {
    expect(resolveStyle(frame, { link: "\u001b[2J\u0007" })).toEqual({
      link: "[2J",
    });
  });
});
