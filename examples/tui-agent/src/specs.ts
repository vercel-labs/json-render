import type { JsonPatch, Spec } from "@json-render/core";

export const approvalSpec: Spec = {
  root: "screen",
  state: { note: "" },
  elements: {
    screen: {
      type: "Stack",
      props: {
        direction: "vertical",
        gap: 1,
        padding: 1,
        border: "rounded",
        title: "Production Deploy",
      },
      children: ["summary", "note", "actions"],
    },
    summary: {
      type: "Markdown",
      props: {
        content:
          "## Release v0.23.2\n\n- 12 commits since v0.23.1\n- 48 tests passed, 0 failed\n- Target: checkout-api in iad1",
      },
      children: [],
    },
    note: {
      type: "Input",
      props: {
        label: "Deploy note",
        placeholder: "Why this deploy goes out now",
        value: { $bindState: "/note" },
      },
      children: [],
    },
    actions: {
      type: "Stack",
      props: { direction: "horizontal", gap: 2 },
      children: ["approve", "reject"],
    },
    approve: {
      type: "Button",
      props: { label: "Approve", tone: "primary" },
      on: {
        press: {
          action: "exit",
          params: {
            result: { decision: "approved", note: { $state: "/note" } },
          },
          confirm: {
            title: "Approve production deploy?",
            message: "Release v0.23.2 goes to checkout-api in iad1.",
            variant: "danger",
          },
        },
      },
      children: [],
    },
    reject: {
      type: "Button",
      props: { label: "Reject", tone: "destructive" },
      on: {
        press: {
          action: "exit",
          params: {
            result: { decision: "rejected", note: { $state: "/note" } },
          },
        },
      },
      children: [],
    },
  },
};

export const diffSpec: Spec = {
  root: "screen",
  state: { tab: "hunks", selected: ["src/api/router.ts:12"] },
  elements: {
    screen: {
      type: "Stack",
      props: {
        direction: "vertical",
        gap: 1,
        padding: 1,
        border: "rounded",
        title: "Review Changes",
      },
      children: ["tabs", "actions"],
    },
    tabs: {
      type: "Tabs",
      props: {
        items: [
          { value: "hunks", label: "Hunks" },
          { value: "summary", label: "Summary" },
        ],
        value: { $bindState: "/tab" },
      },
      children: ["hunks", "summary"],
    },
    hunks: {
      type: "Stack",
      props: { direction: "vertical", gap: 1 },
      children: ["files", "diff"],
    },
    files: {
      type: "CheckboxGroup",
      props: {
        label: "Changed hunks",
        items: [
          {
            value: "src/api/router.ts:12",
            label: "src/api/router.ts lines 12-16",
          },
          {
            value: "src/api/router.ts:41",
            label: "src/api/router.ts lines 41-44",
          },
        ],
        value: { $bindState: "/selected" },
      },
      children: [],
    },
    diff: {
      type: "ScrollArea",
      props: {
        mode: "diff",
        lines: [
          "diff --git a/src/api/router.ts b/src/api/router.ts",
          "--- a/src/api/router.ts",
          "+++ b/src/api/router.ts",
          "@@ -12,5 +12,7 @@ export function createRouter() {",
          "   const router = new Router();",
          '   router.get("/health", health);',
          '+  router.get("/ready", ready);',
          '+  router.get("/version", version);',
          "   router.use(auth);",
          "   return router;",
          " }",
          "@@ -41,4 +43,5 @@ export function createRouter() {",
          '   router.post("/checkout", checkout);',
          '+  router.post("/checkout/retry", retryCheckout);',
          '   router.get("/orders/:id", order);',
          "   return router;",
          " }",
        ],
      },
      children: [],
    },
    summary: {
      type: "Markdown",
      props: {
        content:
          "## Diff summary\n\n- 1 file changed, 3 insertions\n- `src/api/router.ts` adds readiness, version, and checkout retry routes",
      },
      children: [],
    },
    actions: {
      type: "Stack",
      props: { direction: "horizontal", gap: 2 },
      children: ["returnSelected", "cancel"],
    },
    returnSelected: {
      type: "Button",
      props: { label: "Return Selected", tone: "primary" },
      on: {
        press: {
          action: "exit",
          params: { result: { selected: { $state: "/selected" } } },
        },
      },
      children: [],
    },
    cancel: {
      type: "Button",
      props: { label: "Cancel", tone: "muted" },
      on: { press: { action: "exit", params: { result: { selected: [] } } } },
      children: [],
    },
  },
};

export const tableSpec: Spec = {
  root: "screen",
  state: { selectedService: "checkout-api", inspectOpen: false },
  elements: {
    screen: {
      type: "Stack",
      props: {
        direction: "vertical",
        gap: 1,
        padding: [0, 1],
        border: "rounded",
        title: "Service Inspector",
      },
      children: ["services", "metrics", "actions", "inspect"],
    },
    services: {
      type: "Table",
      props: {
        label: "Services",
        columns: [
          { label: "Name", width: 22, align: "left" },
          { label: "Status", width: 10, align: "right" },
          { label: "Latency", width: 10, align: "right" },
          { label: "Region", width: 8, align: "right" },
        ],
        rows: [
          {
            value: "checkout-api",
            cells: ["checkout-api", "running", "182 ms", "iad1"],
          },
          {
            value: "payments-worker",
            cells: ["payments-worker", "running", "94 ms", "iad1"],
          },
          {
            value: "search-indexer",
            cells: ["search-indexer", "degraded", "1.4 s", "fra1"],
          },
          {
            value: "web-frontend",
            cells: ["web-frontend", "running", "96 ms", "iad1"],
          },
        ],
        value: { $bindState: "/selectedService" },
      },
      children: [],
    },
    metrics: {
      type: "Stack",
      props: {
        direction: "horizontal",
        gap: 2,
        padding: [0, 1],
        border: "single",
        title: "Metrics",
        size: 8,
      },
      children: ["latencyTrend", "errorBudget", "requestRate"],
    },
    latencyTrend: {
      type: "Sparkline",
      props: {
        values: [142, 151, 148, 173, 168, 182, 179, 182],
        label: "p95 latency",
        tone: "primary",
      },
      children: [],
    },
    errorBudget: {
      type: "Meter",
      props: {
        value: 0.82,
        label: "Error budget left",
        tone: "success",
        trackTone: "muted",
      },
      children: [],
    },
    requestRate: {
      type: "Chart",
      props: {
        series: [
          { values: [320, 344, 361, 355, 402, 418], tone: "primary" },
          { values: [12, 9, 14, 11, 8, 10], tone: "destructive" },
        ],
      },
      children: [],
    },
    actions: {
      type: "Stack",
      props: { direction: "horizontal", gap: 2 },
      children: ["inspectButton", "quit"],
    },
    inspectButton: {
      type: "Button",
      props: { label: "Inspect", tone: "primary" },
      on: {
        press: {
          action: "setState",
          params: { statePath: "/inspectOpen", value: true },
        },
      },
      children: [],
    },
    quit: {
      type: "Button",
      props: { label: "Quit", tone: "muted" },
      on: {
        press: {
          action: "exit",
          params: { result: { selected: { $state: "/selectedService" } } },
        },
      },
      children: [],
    },
    inspect: {
      type: "Dialog",
      props: {
        open: { $bindState: "/inspectOpen" },
        title: { $template: "Service: ${/selectedService}" },
        width: 58,
        height: 12,
        dismissible: true,
      },
      children: ["inspectBody", "inspectClose"],
    },
    inspectBody: {
      type: "Markdown",
      props: {
        content: {
          $cond: { $state: "/selectedService", eq: "search-indexer" },
          $then:
            "## search-indexer\n\n- status: degraded\n- latency p95: 1.4 s\n- region: fra1\n- version: v0.23.2\n- last deploy: 42 minutes ago",
          $else: {
            $cond: { $state: "/selectedService", eq: "payments-worker" },
            $then:
              "## payments-worker\n\n- status: running\n- latency p95: 94 ms\n- region: iad1\n- version: v0.23.2\n- last deploy: 6 hours ago",
            $else: {
              $cond: { $state: "/selectedService", eq: "web-frontend" },
              $then:
                "## web-frontend\n\n- status: running\n- latency p95: 96 ms\n- region: iad1\n- version: v0.23.4\n- last deploy: 20 minutes ago",
              $else:
                "## checkout-api\n\n- status: running\n- latency p95: 182 ms\n- region: iad1\n- version: v0.23.2\n- last deploy: 3 hours ago",
            },
          },
        },
      },
      children: [],
    },
    inspectClose: {
      type: "Button",
      props: { label: "Close", tone: "muted" },
      on: {
        press: {
          action: "setState",
          params: { statePath: "/inspectOpen", value: false },
        },
      },
      children: [],
    },
  },
};

function escapePointerToken(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Turns a complete spec into newline-delimited RFC 6902 patches with a short pause between lines. */
export async function* specToPatchChunks(spec: Spec): AsyncIterable<string> {
  const patches: JsonPatch[] = [
    { op: "add", path: "/root", value: spec.root },
    ...(spec.state
      ? [{ op: "add" as const, path: "/state", value: spec.state }]
      : []),
    ...Object.entries(spec.elements).map(([key, element]) => ({
      op: "add" as const,
      path: `/elements/${escapePointerToken(key)}`,
      value: element,
    })),
  ];
  for (const patch of patches) {
    await delay(40);
    yield `${JSON.stringify(patch)}\n`;
  }
}
