import { describe, it, expect } from "vitest";
import { sanitizeHref } from "./href";

describe("sanitizeHref", () => {
  it("keeps safe absolute URLs", () => {
    const safe = [
      "https://example.com/a?b=c#d",
      "http://example.com",
      "mailto:hi@example.com",
      "tel:+15551234",
      "sms:+15551234",
      "HTTPS://EXAMPLE.COM",
    ];
    for (const href of safe) {
      expect(sanitizeHref(href)).toBe(href);
    }
  });

  it("keeps relative URLs and fragments", () => {
    const safe = [
      "/promo",
      "#section",
      "?q=1",
      "page.html",
      "../up",
      "//cdn.example.com/x",
    ];
    for (const href of safe) {
      expect(sanitizeHref(href)).toBe(href);
    }
  });

  it("trims surrounding whitespace", () => {
    expect(sanitizeHref("  https://example.com  ")).toBe("https://example.com");
  });

  it("rejects unsafe and obfuscated schemes", () => {
    const unsafe = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      " JAVASCRIPT:alert(1)",
      "javascript:alert(1)   ",
      "\u0000javascript:alert(1)",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "java script:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "DATA:text/html,hello",
      "&#106;avascript:alert(1)",
      "javascript&colon;alert(1)",
      "java&Tab;script:alert(1)",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "blob:https://example.com/1",
      "about:blank",
    ];
    for (const href of unsafe) {
      expect(sanitizeHref(href)).toBeUndefined();
    }
  });

  it("rejects empty values", () => {
    expect(sanitizeHref("")).toBeUndefined();
    expect(sanitizeHref("   ")).toBeUndefined();
    expect(sanitizeHref(null)).toBeUndefined();
    expect(sanitizeHref(undefined)).toBeUndefined();
  });
});
