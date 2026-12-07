<script lang="ts">
  import type { Snippet } from "svelte";
  import {
    resolveServerTree,
    type ResolvedServerNode,
    type ServerRendererProps,
  } from "./server.js";

  type RenderNode = Extract<ResolvedServerNode, { status: "render" }>;

  let { spec, ...options }: ServerRendererProps = $props();
  const root = $derived(resolveServerTree(spec, options));
</script>

{#snippet renderComponent(
  node: RenderNode,
  slots: Record<string, Snippet> | undefined,
)}
  {@const Component = options.components[node.type]!}
  {#if node.children === undefined}
    <Component props={node.props} {slots} />
  {:else}
    <Component props={node.props} {slots}>
      {#each node.children as child}{@render renderNode(child)}{/each}
    </Component>
  {/if}
{/snippet}

{#snippet withSlots(
  node: RenderNode,
  entries: [string, ResolvedServerNode[]][],
  index: number,
  collected: Record<string, Snippet>,
)}
  {#if index < entries.length}
    {@const [name, list] = entries[index]!}
    {#snippet slotContent()}
      {#each list as child}{@render renderNode(child)}{/each}
    {/snippet}
    {@render withSlots(node, entries, index + 1, {
      ...collected,
      [name]: slotContent,
    })}
  {:else}
    {@render renderComponent(node, collected)}
  {/if}
{/snippet}

{#snippet renderNode(node: ResolvedServerNode)}
  {#if node.status === "error"}
    {@const Fallback = node.fallback}
    {#if Fallback}<Fallback issue={node.issue} />{/if}
  {:else if node.slots !== undefined}
    {@render withSlots(node, Object.entries(node.slots), 0, {})}
  {:else}
    {@render renderComponent(node, undefined)}
  {/if}
{/snippet}

{#if root}{@render renderNode(root)}{/if}
