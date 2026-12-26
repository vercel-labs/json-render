<script lang="ts">
  import type { ServerComponentProps } from "../../src/server.js";

  let { props }: ServerComponentProps<{ text: string }> = $props();
</script>

<span>{props.text}</span>
