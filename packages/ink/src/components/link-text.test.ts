import { describe, expect, it } from "vitest";
import { linkText } from "./link-text";

describe("linkText", () => {
  it("shows a label with its target", () => {
    expect(linkText({ url: "https://example.com/x", label: "Docs" })).toEqual({
      label: "Docs",
      suffix: " (https://example.com/x)",
    });
  });

  it("shows a bare URL as the label", () => {
    expect(linkText({ url: "https://example.com/x" })).toEqual({
      label: "https://example.com/x",
      suffix: "",
    });
  });

  it("strips control characters from the URL it prints", () => {
    expect(
      linkText({ url: "https://example.com/\u001b]0;pwned\u0007" }),
    ).toEqual({
      label: "https://example.com/]0;pwned",
      suffix: "",
    });
    expect(
      linkText({ url: "https://example.com/\u009b2J\r\n", label: "Docs" }),
    ).toEqual({
      label: "Docs",
      suffix: " (https://example.com/2J)",
    });
  });

  it("does not print an unsafe URL", () => {
    expect(linkText({ url: "javascript:alert(1)" })).toEqual({
      label: "",
      suffix: "",
    });
    expect(linkText({ url: "javascript:alert(1)", label: "Docs" })).toEqual({
      label: "Docs",
      suffix: "",
    });
  });
});
