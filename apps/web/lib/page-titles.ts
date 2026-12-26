/**
 * Single source of truth for page titles.
 * Used by both page metadata exports and the OG image route.
 *
 * Keys mirror the page's URL path (e.g., "docs/changelog" → /og/docs/changelog).
 * Values are display titles (without the "| json-render" suffix — the layout template adds that).
 */
export const PAGE_TITLES: Record<string, string> = {
  // Home (no slug)
  "": "The Generative UI\nFramework",

  // Top-level
  playground: "Playground",
  examples: "Examples",

  // Docs
  docs: "Introduction",
  "docs/quick-start": "Quick Start",
  "docs/installation": "Installation",
  "docs/catalog": "Catalog",
  "docs/schemas": "Schemas",
  "docs/specs": "Specs",
  "docs/registry": "Registry",
  "docs/streaming": "Streaming",
  "docs/validation": "Validation",
  "docs/data-binding": "Data Binding",
  "docs/computed-values": "Computed Values",
  "docs/visibility": "Visibility",
  "docs/watchers": "Watchers",
  "docs/renderers": "Renderers",
  "docs/generation-modes": "Generation Modes",
  "docs/code-export": "Code Export",
  "docs/custom-schema": "Custom Schema & Renderer",
  "docs/devtools": "Devtools",
  "docs/ai-sdk": "AI SDK Integration",
  "docs/jev": "Jev (Experimental)",
  "docs/adaptive-cards": "Adaptive Cards Integration",
  "docs/openapi": "OpenAPI Integration",
  "docs/a2ui": "A2UI Integration",
  "docs/ag-ui": "AG-UI Integration",
  "docs/migration": "Migration Guide",
  "docs/changelog": "Changelog",
  "docs/skills": "Skills",
  "docs/directives": "Directives",

  // API references
  "docs/api/core": "@json-render/core API",
  "docs/api/react": "@json-render/react API",
  "docs/api/next": "@json-render/next API",
  "docs/api/tanstack-start": "@json-render/tanstack-start API",
  "docs/api/vue": "@json-render/vue API",
  "docs/api/solid": "@json-render/solid API",
  "docs/api/react-pdf": "@json-render/react-pdf API",
  "docs/api/react-email": "@json-render/react-email API",
  "docs/api/chat": "@json-render/chat API",
  "docs/api/react-native": "@json-render/react-native API",
  "docs/api/jetpack-compose": "Jetpack Compose API",
  "docs/api/svelte": "@json-render/svelte API",
  "docs/api/directives": "@json-render/directives API",
  "docs/api/codegen": "@json-render/codegen API",
  "docs/api/devtools": "@json-render/devtools API",
  "docs/api/devtools-react": "@json-render/devtools-react API",
  "docs/api/devtools-vue": "@json-render/devtools-vue API",
  "docs/api/devtools-svelte": "@json-render/devtools-svelte API",
  "docs/api/devtools-solid": "@json-render/devtools-solid API",
  "docs/api/image": "@json-render/image API",
  "docs/api/remotion": "@json-render/remotion API",
  "docs/api/shadcn": "@json-render/shadcn API",
  "docs/api/shadcn-svelte": "@json-render/shadcn-svelte API",
  "docs/api/mcp": "@json-render/mcp API",
  "docs/api/redux": "@json-render/redux API",
  "docs/api/zustand": "@json-render/zustand API",
  "docs/api/jotai": "@json-render/jotai API",
  "docs/api/react-three-fiber": "@json-render/react-three-fiber API",
  "docs/api/xstate": "@json-render/xstate API",
  "docs/api/material3-expressive": "Material 3 Expressive API",
  "docs/api/ink": "@json-render/ink API",
  "docs/api/tui": "@json-render/tui API",
  "docs/api/yaml": "@json-render/yaml API",
};

/**
 * Get the page title for a given slug.
 * Returns null if the slug is not in the whitelist.
 */
export function getPageTitle(slug: string): string | null {
  return slug in PAGE_TITLES ? PAGE_TITLES[slug]! : null;
}
