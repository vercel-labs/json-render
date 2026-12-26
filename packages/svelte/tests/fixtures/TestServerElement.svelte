<script lang="ts">
  import type { ServerComponentProps } from "../../src/server.js";

  let { element }: ServerComponentProps = $props();
</script>

<i>{`${element.type}:${element.key}:${element.repeatIndex ?? "-"}:${"repeatIndex" in element}`}</i>
