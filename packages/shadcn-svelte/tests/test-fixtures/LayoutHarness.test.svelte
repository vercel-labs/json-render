<script lang="ts">
  import type { ShadcnProps } from "../../src/catalog.js";
  import CardComponent from "../../src/Card.svelte";
  import GridComponent from "../../src/Grid.svelte";
  import StackComponent from "../../src/Stack.svelte";

  interface Props {
    component: "Grid" | "Stack" | "Card";
    props: Record<string, unknown>;
  }

  let { component, props }: Props = $props();

  const on = () => ({
    emit: () => {},
    shouldPreventDefault: false,
    bound: false,
  });
</script>

{#if component === "Grid"}
  <GridComponent props={props as ShadcnProps<"Grid">} emit={() => {}} {on} />
{:else if component === "Stack"}
  <StackComponent props={props as ShadcnProps<"Stack">} emit={() => {}} {on} />
{:else}
  <CardComponent props={props as ShadcnProps<"Card">} emit={() => {}} {on} />
{/if}
