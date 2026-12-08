<script lang="ts">
  import type { ServerComponentProps } from "../../src/server.js";

  let { props, children, renderSlot }: ServerComponentProps<{
    title: string;
  }> = $props();
</script>

<section>
  <h1>{props.title}</h1>
  <header>{@render renderSlot?.("header")}</header>
  <main>{@render children?.()}</main>
</section>
