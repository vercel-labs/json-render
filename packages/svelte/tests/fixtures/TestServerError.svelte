<script lang="ts">
  import type { StaticEvalIssue } from "@json-render/core";

  let { issue }: { issue: StaticEvalIssue } = $props();
</script>

<i>{issue.code}</i>
