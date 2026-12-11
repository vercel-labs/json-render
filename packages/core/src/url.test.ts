import { describe, expect, it } from "vitest";
import {
  decodeEntities,
  isSafeUrl,
  sanitizeTerminalUrl,
  sanitizeUrl,
  SAFE_URL_SCHEMES,
} from "./url";

describe("sanitizeUrl", () => {
  it("keeps the default safe schemes", () => {
    for (const url of [
      "https://example.com/a?b=c#d",
      "http://example.com",
      "mailto:hi@example.com",
      "tel:+15551234",
      "HTTPS://EXAMPLE.COM",
      "MailTo:hi@example.com",
    ]) {
      expect(sanitizeUrl(url)).toBe(url);
    }
    expect(SAFE_URL_SCHEMES).toEqual(["http", "https", "mailto", "tel"]);
  });

  it("keeps relative URLs", () => {
    for (const url of [
      "/path",
      "/path/to/page",
      "./path",
      "../up",
      "#hash",
      "#section",
      "?query",
      "?next=/home",
      "page.html",
      "docs/intro",
      "//cdn.example.com/x",
    ]) {
      expect(sanitizeUrl(url)).toBe(url);
    }
  });

  it("trims surrounding whitespace", () => {
    expect(sanitizeUrl("  https://example.com  ")).toBe("https://example.com");
    expect(sanitizeUrl("\n\t/path\t")).toBe("/path");
  });

  it("rejects executable and other unsafe schemes", () => {
    for (const url of [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "JaVaScRiPt:alert(1)",
      "javascript:",
      "vbscript:msgbox(1)",
      "VBSCRIPT:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "DATA:TEXT/HTML,hello",
      "file:///etc/passwd",
      "blob:https://example.com/1",
      "about:blank",
      "chrome://settings",
      "ftp://example.com",
    ]) {
      expect(sanitizeUrl(url)).toBeUndefined();
    }
  });

  it("rejects schemes hidden by whitespace and control characters", () => {
    for (const url of [
      " javascript:alert(1)",
      "\tjavascript:alert(1)",
      "\njavascript:alert(1)",
      "\u0000javascript:alert(1)",
      "\u0001JAVASCRIPT:alert(1)",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "java\rscript:alert(1)",
      "java script:alert(1)",
      "java\u0000script:alert(1)",
      "\u0000\u0001\u0002javascript:alert(1)",
    ]) {
      expect(sanitizeUrl(url)).toBeUndefined();
    }
  });

  it("rejects schemes hidden by HTML character references", () => {
    for (const url of [
      "&#106;avascript:alert(1)",
      "&#106avascript:alert(1)",
      "&#x6a;avascript:alert(1)",
      "&#X6A;avascript:alert(1)",
      "&#0000106;avascript:alert(1)",
      "jav&#x61;script:alert(1)",
      "javascript&colon;alert(1)",
      "&Tab;javascript:alert(1)",
      "java&Tab;script:alert(1)",
      "java&NewLine;script:alert(1)",
      "&#x0a;javascript:alert(1)",
      "&#x9;javascript:alert(1)",
    ]) {
      expect(sanitizeUrl(url)).toBeUndefined();
    }
  });

  it("rejects empty and non-string values", () => {
    expect(sanitizeUrl("")).toBeUndefined();
    expect(sanitizeUrl("   ")).toBeUndefined();
    expect(sanitizeUrl(null)).toBeUndefined();
    expect(sanitizeUrl(undefined)).toBeUndefined();
    expect(sanitizeUrl(42)).toBeUndefined();
    expect(sanitizeUrl({ href: "/" })).toBeUndefined();
  });

  it("lets callers add schemes explicitly", () => {
    expect(sanitizeUrl("sms:+15551234")).toBeUndefined();
    expect(sanitizeUrl("sms:+15551234", { additionalSchemes: ["sms"] })).toBe(
      "sms:+15551234",
    );
    expect(sanitizeUrl("SMS:+15551234", { additionalSchemes: ["SMS"] })).toBe(
      "SMS:+15551234",
    );
    expect(
      sanitizeUrl("data:image/png;base64,abc", {
        additionalSchemes: ["data"],
      }),
    ).toBe("data:image/png;base64,abc");
    // The defaults still apply to everything not added.
    expect(
      sanitizeUrl("javascript:alert(1)", { additionalSchemes: ["sms"] }),
    ).toBeUndefined();
  });

  it("reports safety with isSafeUrl", () => {
    expect(isSafeUrl("https://example.com")).toBe(true);
    expect(isSafeUrl("/relative")).toBe(true);
    expect(isSafeUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeUrl("sms:+15551234")).toBe(false);
    expect(isSafeUrl("sms:+15551234", { additionalSchemes: ["sms"] })).toBe(
      true,
    );
  });
});

describe("decodeEntities", () => {
  it("decodes character references once", () => {
    expect(decodeEntities("&#106;avascript&colon;")).toBe("javascript:");
    expect(decodeEntities("&Tab;x&NewLine;")).toBe("\tx\n");
    expect(decodeEntities("&amp;#106;")).toBe("&#106;");
  });

  it("leaves unknown and inherited object keys alone", () => {
    expect(decodeEntities("&nope;")).toBe("&nope;");
    expect(decodeEntities("&constructor;")).toBe("&constructor;");
    expect(decodeEntities("&toString;")).toBe("&toString;");
    expect(decodeEntities("&hasOwnProperty;")).toBe("&hasOwnProperty;");
  });
});

describe("sanitizeTerminalUrl", () => {
  it("keeps safe and relative URLs", () => {
    expect(sanitizeTerminalUrl("https://example.com/a?b=c#d")).toBe(
      "https://example.com/a?b=c#d",
    );
    expect(sanitizeTerminalUrl("  /path  ")).toBe("/path");
    expect(
      sanitizeTerminalUrl("sms:+15551234", { additionalSchemes: ["sms"] }),
    ).toBe("sms:+15551234");
  });

  it("strips control characters a terminal would interpret", () => {
    expect(sanitizeTerminalUrl("https://example.com/\u001b]0;pwned\u0007")).toBe(
      "https://example.com/]0;pwned",
    );
    expect(sanitizeTerminalUrl("https://example.com/\u009b2J\r\n")).toBe(
      "https://example.com/2J",
    );
  });

  it("rejects unsafe schemes", () => {
    expect(sanitizeTerminalUrl("javascript:alert(1)")).toBeUndefined();
    expect(sanitizeTerminalUrl(" JaVaScRiPt:alert(1)")).toBeUndefined();
    expect(
      sanitizeTerminalUrl("data:text/html,<script>alert(1)</script>"),
    ).toBeUndefined();
  });

  it("rejects a value that is only control characters", () => {
    expect(sanitizeTerminalUrl("\u0000\u001b\u009f")).toBeUndefined();
  });
});
