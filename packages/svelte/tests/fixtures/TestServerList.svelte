<script lang="ts">
  import type { ServerComponentProps } from "../../src/server.js";

  let { children }: ServerComponentProps = $props();
</script>

<ul>{@render children?.()}</ul>
