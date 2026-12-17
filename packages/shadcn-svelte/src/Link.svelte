<script lang="ts">
  import { sanitizeUrl } from "@json-render/core";
  import type { BaseComponentProps } from "@json-render/svelte";
  import type { ShadcnProps } from "./catalog.js";

  interface Props extends BaseComponentProps<ShadcnProps<"Link">> {}

  let { props, on }: Props = $props();

  const href = $derived(sanitizeUrl(props.href));

  function handleClick(event: MouseEvent) {
    if (href === undefined) event.preventDefault();
    const press = on("press");
    if (press.shouldPreventDefault) event.preventDefault();
    press.emit();
  }
</script>

<a
  href={href ?? "#"}
  target={props.target ?? undefined}
  rel={props.target === "_blank" ? "noopener noreferrer" : undefined}
  class="text-primary text-sm font-medium underline-offset-4 hover:underline"
  onclick={handleClick}
>
  {props.label}
</a>
