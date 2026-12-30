# json-render

<p>
  <a href="https://vercel.com/labs#labs-products"><img alt="Vercel Labs Product" src="https://img.shields.io/badge/LABS-PRODUCT-0a0a0a.svg?style=for-the-badge&amp;logo=Vercel&amp;labelColor=000000" height="28"></a>
  <a href="https://www.npmjs.com/package/@json-render/core"><img alt="npm version: @json-render/core" src="https://img.shields.io/npm/v/%40json-render%2Fcore.svg?style=for-the-badge&amp;labelColor=000000" height="28"></a>
  <a href="https://github.com/vercel-labs/json-render/blob/main/LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/github/license/vercel-labs/json-render.svg?style=for-the-badge&amp;labelColor=000000" height="28"></a>
  <a href="https://www.npmjs.com/package/@json-render/core"><img alt="npm downloads per month: @json-render/core" src="https://img.shields.io/npm/dm/%40json-render%2Fcore.svg?style=for-the-badge&amp;labelColor=000000&amp;label=npm%20downloads" height="28"></a>
</p>

[English](./README.md) | 简体中文

> 本文译自英文版 [README](./README.md)，如有出入，以英文版为准。文中链接的文档均为英文。

json-render 是一个生成式 UI 框架。AI 根据自然语言生成界面，json-render 根据 JSON spec（界面描述）完成渲染。spec 受 catalog（组件目录）约束，catalog 由你定义，列出可用的组件和 action（操作）。这样生成的 UI 可预测、类型安全，且不会执行任意代码。

json-render 本身不调用模型。你可以用任意 AI SDK 生成 spec，并以流式方式传给渲染器；模型还在响应时，SpecStream 就会逐步渲染 UI。同一份 catalog 可用于 React、Vue、Svelte、Solid 和 React Native。

## 安装

使用 npm 安装核心包和一个渲染器：

```console
$ npm install @json-render/core @json-render/react
```

React 渲染器需要 React 19 和 Zod 4。如需用模型生成 spec，请另外安装 Vercel AI SDK（`ai`）。各平台所需的包和对等依赖见[安装文档](https://json-render.dev/docs/installation)。

## 包列表

每个渲染器将受 catalog 约束的 spec 渲染为一种平台或格式的输出。所有公开包都发布在 `@json-render` 作用域下：

| 包 | 说明 |
| --- | --- |
| `@json-render/core` | Schema、catalog、AI 提示词、动态 prop 和 SpecStream 工具 |
| `@json-render/react` | React 渲染器、context 和 hook |
| `@json-render/vue` | Vue 3 渲染器、组合式函数和 provider |
| `@json-render/svelte` | Svelte 5 渲染器，响应式基于 rune |
| `@json-render/solid` | SolidJS 渲染器，提供细粒度响应式 context |
| `@json-render/shadcn` | 36 个预置 shadcn/ui 组件（Radix UI + Tailwind CSS） |
| `@json-render/shadcn-svelte` | 36 个预置 shadcn-svelte 组件（Svelte 5 + Tailwind CSS） |
| `@json-render/react-three-fiber` | 用于 3D 场景的 React Three Fiber 渲染器，支持高斯泼溅（Gaussian splatting） |
| `@json-render/react-native` | React Native 渲染器，内置标准移动端组件 |
| `@json-render/next` | Next.js 渲染器，生成包含路由、布局、SSR 和元数据的完整应用 |
| `@json-render/tanstack-start` | TanStack Start 渲染器，生成包含路由、布局、SSR 和 head 元数据的完整应用 |
| `@json-render/remotion` | Remotion 视频渲染器，使用时间线 schema |
| `@json-render/react-pdf` | 用于 PDF 文档的 React PDF 渲染器 |
| `@json-render/react-email` | React Email 渲染器，输出 HTML 和纯文本邮件 |
| `@json-render/chat` | Chat SDK 渲染器，用于 Slack、Teams、Discord 和 Google Chat 卡片 |
| `@json-render/ink` | Ink 终端渲染器，内置用于交互式 TUI 的组件 |
| `@json-render/tui` | 可编译为原生程序的 TUI 渲染器，基于 Vercel Labs 的 `tui` 和 `tui/agent` |
| `@json-render/image` | 图片渲染器，通过 Satori 输出 SVG 和 PNG（OG 图片、社交卡片） |
| `@json-render/directives` | 预置指令：`$format`、`$math`、`$concat`、`$count`、`$truncate`、`$pluralize`、`$join` 和 `$t`（i18n） |
| `@json-render/codegen` | 从 json-render UI 树生成代码的工具 |
| `@json-render/devtools` | 与框架无关的 devtools 核心，包含面板 UI、事件存储、元素选取器和流监听 |
| `@json-render/devtools-react` | `@json-render/devtools` 的 React 适配器，提供开箱即用的 `<JsonRenderDevtools />` 组件 |
| `@json-render/devtools-vue` | `@json-render/devtools` 的 Vue 适配器 |
| `@json-render/devtools-svelte` | `@json-render/devtools` 的 Svelte 适配器 |
| `@json-render/devtools-solid` | `@json-render/devtools` 的 SolidJS 适配器 |
| `@json-render/redux` | `StateStore` 的 Redux 和 Redux Toolkit 适配器 |
| `@json-render/zustand` | `StateStore` 的 Zustand 适配器 |
| `@json-render/jotai` | `StateStore` 的 Jotai 适配器 |
| `@json-render/xstate` | `StateStore` 的 XState Store atom 适配器 |
| `@json-render/mcp` | MCP Apps 集成，支持 Claude、ChatGPT、Cursor 和 VS Code |
| `@json-render/yaml` | YAML 传输格式，包含流式解析器、编辑模式和 AI SDK transform |

## 构建 UI

用 catalog 定义 AI 可以使用的组件（`catalog.ts`）：

```typescript
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { z } from "zod";

export const catalog = defineCatalog(schema, {
  components: {
    Card: {
      props: z.object({ title: z.string() }),
      slots: ["default"],
      description: "Container for grouping content",
    },
    Button: {
      props: z.object({ label: z.string() }),
      description: "Clickable button that emits a press event",
    },
  },
});
```

用 `defineRegistry` 将 catalog 中的每个类型映射到组件（`registry.tsx`）：

```tsx
import { defineRegistry } from "@json-render/react";
import { catalog } from "./catalog";

export const { registry } = defineRegistry(catalog, {
  components: {
    Card: ({ props, children }) => (
      <div className="card">
        <h3>{props.title}</h3>
        {children}
      </div>
    ),
    Button: ({ props, emit }) => (
      <button onClick={() => emit("press")}>{props.label}</button>
    ),
  },
});
```

AI 会生成这样的 JSON spec：

```json
{
  "root": "card-1",
  "elements": {
    "card-1": {
      "type": "Card",
      "props": { "title": "Revenue" },
      "children": ["button-1"]
    },
    "button-1": {
      "type": "Button",
      "props": { "label": "Refresh" },
      "children": []
    }
  }
}
```

渲染 spec：

```tsx
import { JSONUIProvider, Renderer, type Spec } from "@json-render/react";
import { registry } from "./registry";

export function GeneratedUI({ spec }: { spec: Spec }) {
  return (
    <JSONUIProvider registry={registry} initialState={spec.state}>
      <Renderer spec={spec} registry={registry} />
    </JSONUIProvider>
  );
}
```

`JSONUIProvider` 为 `Renderer` 和渲染出的组件提供状态、可见性、action 和校验上下文。如需单独组合各个 provider 或接入自定义处理函数，请参阅[快速开始](https://json-render.dev/docs/quick-start)。

## 使用 AI 生成

创建流式 API 路由。`catalog.prompt()` 返回系统提示词，其中描述了组件、prop schema、action 和 spec 格式：

```typescript
// app/api/generate/route.ts
import { streamText } from "ai";
import { catalog } from "@/lib/catalog";

export async function POST(req: Request) {
  const { prompt } = await req.json();
  const result = streamText({
    model: "anthropic/claude-haiku-4.5",
    system: catalog.prompt(),
    prompt,
  });
  return result.toTextStreamResponse();
}
```

在客户端，`useUIStream` 负责发送提示词，并随数据块到达逐步构建 spec：

```tsx
import { JSONUIProvider, Renderer, useUIStream } from "@json-render/react";
import { registry } from "./registry";

export function GeneratedUI() {
  const { spec, isStreaming, send } = useUIStream({ api: "/api/generate" });

  return (
    <>
      <button disabled={isStreaming} onClick={() => send("Show revenue")}>
        Generate
      </button>
      <JSONUIProvider registry={registry} initialState={spec?.state}>
        <Renderer spec={spec} registry={registry} loading={isStreaming} />
      </JSONUIProvider>
    </>
  );
}
```

## 使用预置组件

`@json-render/shadcn` 提供 36 个 shadcn/ui 组件的定义和对应实现，无需从零编写：

```typescript
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";

const catalog = defineCatalog(schema, {
  components: {
    Card: shadcnComponentDefinitions.Card,
    Stack: shadcnComponentDefinitions.Stack,
    Heading: shadcnComponentDefinitions.Heading,
    Button: shadcnComponentDefinitions.Button,
  },
  actions: {},
});
```

将它与 `@json-render/core` 和 `@json-render/react` 一起安装，再用 `defineRegistry` 以相同名称注册 `@json-render/shadcn` 中的实现。需要 Tailwind CSS，详见 [shadcn API 参考](https://json-render.dev/docs/api/shadcn)。

## 文档

- [简介](https://json-render.dev/docs)：什么是生成式 UI，json-render 如何工作。
- [快速开始](https://json-render.dev/docs/quick-start)：从 catalog 到流式 UI 的完整应用。
- [Catalog](https://json-render.dev/docs/catalog)：定义 AI 可以使用的组件和 action。
- [渲染器](https://json-render.dev/docs/renderers)：支持的输出目标和各平台配置。
- [流式渲染](https://json-render.dev/docs/streaming)：随模型响应逐步渲染 spec。
- [数据绑定](https://json-render.dev/docs/data-binding)：将 prop 关联到状态，并接入 action。
- [Jev（实验性）](https://json-render.dev/docs/jev)：用决策模型组合 spec。
- [API 参考](https://json-render.dev/docs/api/core)：各包的 API，从 core 开始。
- [在线示例](https://json-render.dev/examples)：渲染器和集成的演示。
- [可运行示例](./examples)：本仓库中的示例应用。

在本地运行示例：先用 `pnpm install` 安装依赖，再用 `pnpm dev` 启动工作区。`dev` 脚本依赖 [portless](https://github.com/vercel-labs/portless)；文档站和 playground 的地址是 <http://json-render.localhost:1355>。

## 参与贡献

本地开发、仓库结构和 PR 规范见 [CONTRIBUTING.md](./CONTRIBUTING.md)。Bug 请提交到 [GitHub Issues](https://github.com/vercel-labs/json-render/issues)。
