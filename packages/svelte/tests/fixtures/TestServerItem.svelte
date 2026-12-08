<script lang="ts">
  import type { ServerComponentProps } from "../../src/server.js";

  let { props }: ServerComponentProps<{
    name: string;
    index: number;
  }> = $props();
</script>

<li>{props.index}:{props.name}</li>
