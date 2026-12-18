<script lang="ts">
  import type { ShadcnProps } from "../../src/catalog.js";
  import GridComponent from "../../src/Grid.svelte";
  import StackComponent from "../../src/Stack.svelte";

  interface Props {
    component: "Grid" | "Stack";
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
{:else}
  <StackComponent props={props as ShadcnProps<"Stack">} emit={() => {}} {on} />
{/if}
