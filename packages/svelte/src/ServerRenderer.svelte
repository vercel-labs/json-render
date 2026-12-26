<script lang="ts">
  import {
    resolveServerTree,
    toServerElementInfo,
    type ResolvedServerNode,
    type ServerRendererProps,
  } from "./server.js";

  let { spec, ...options }: ServerRendererProps = $props();
  const root = $derived(resolveServerTree(spec, options));
</script>

{#snippet renderNode(node: ResolvedServerNode)}
  {#if node.status === "error"}
    {@const Fallback = node.fallback}
    {#if Fallback}<Fallback issue={node.issue} />{/if}
  {:else}
    {@const Component = options.components[node.type]!}
    {#snippet renderSlot(name: string)}
      {#if node.slots && Object.hasOwn(node.slots, name)}
        {#each node.slots[name] as child}{@render renderNode(child)}{/each}
      {/if}
    {/snippet}
    {@const slotRenderer = node.slots ? renderSlot : undefined}
    {#if node.children === undefined}
      <Component
        props={node.props}
        element={toServerElementInfo(node)}
        renderSlot={slotRenderer}
      />
    {:else}
      <Component
        props={node.props}
        element={toServerElementInfo(node)}
        renderSlot={slotRenderer}
      >
        {#each node.children as child}{@render renderNode(child)}{/each}
      </Component>
    {/if}
  {/if}
{/snippet}

{#if root}{@render renderNode(root)}{/if}
