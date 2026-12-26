import React from "react";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));

import {
  NextAppProvider,
  normalizeSafeRouteHref,
  useNextApp,
} from "./provider";

function Trigger({ hrefs }: { hrefs: string[] }) {
  const { navigate } = useNextApp();
  React.useEffect(() => {
    for (const href of hrefs) navigate(href);
  }, [hrefs, navigate]);
  return null;
}

describe("NextAppProvider navigation safety", () => {
  it("normalizes same-origin routes and rejects unsafe schemes and origins", () => {
    expect(normalizeSafeRouteHref("/about")).toBe("/about");
    expect(normalizeSafeRouteHref("  /blog/1?tab=a#top  ")).toBe(
      "/blog/1?tab=a#top",
    );
    expect(normalizeSafeRouteHref("/a/../b")).toBe("/b");
    expect(normalizeSafeRouteHref("?page=2")).toBe("?page=2");
    expect(normalizeSafeRouteHref("#section")).toBe("#section");

    const unsafe = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "java\tscript:alert(1)",
      "\u0000javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "https://evil.com/phish",
      "//evil.com/phish",
      "/\\evil.com",
      "///evil.com",
      "   ",
    ];
    for (const href of unsafe) {
      expect(normalizeSafeRouteHref(href)).toBeNull();
    }
  });

  it("only calls router.push with normalized safe routes", () => {
    push.mockClear();
    render(
      <NextAppProvider registry={{}}>
        <Trigger
          hrefs={[
            "javascript:alert(1)",
            "//evil.com",
            "/\\evil.com",
            "/docs/../about?x=1",
          ]}
        />
      </NextAppProvider>,
    );
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/about?x=1");
  });
});
