<script lang="ts">
  import type { ShadcnProps } from "../../src/catalog.js";
  import CardComponent from "../../src/Card.svelte";
  import GridComponent from "../../src/Grid.svelte";
  import StackComponent from "../../src/Stack.svelte";

  interface Props {
    component: "Card" | "Grid" | "Stack";
    props: Record<string, unknown>;
  }

  let { component, props }: Props = $props();

  const on = () => ({
    emit: () => {},
    shouldPreventDefault: false,
    bound: false,
  });
</script>

{#if component === "Card"}
  <CardComponent props={props as ShadcnProps<"Card">} emit={() => {}} {on} />
{:else if component === "Grid"}
  <GridComponent props={props as ShadcnProps<"Grid">} emit={() => {}} {on} />
{:else}
  <StackComponent props={props as ShadcnProps<"Stack">} emit={() => {}} {on} />
{/if}
