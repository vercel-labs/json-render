<script lang="ts">
  import { sanitizeUrl } from "@json-render/core";
  import type { BaseComponentProps } from "@json-render/svelte";
  import type { ShadcnProps } from "./catalog.js";

  interface Props extends BaseComponentProps<ShadcnProps<"Link">> {}

  let { props, on }: Props = $props();

  const href = $derived(sanitizeUrl(props.href));
  const target = $derived(
    props.target === "_blank" || props.target === "_self"
      ? props.target
      : undefined,
  );

  function handleClick(event: MouseEvent) {
    if (href === undefined) event.preventDefault();
    const press = on("press");
    if (press.shouldPreventDefault) event.preventDefault();
    press.emit();
  }
</script>

<a
  href={href ?? "#"}
  target={target}
  rel={target === "_blank" ? "noopener noreferrer" : undefined}
  class="text-primary text-sm font-medium underline-offset-4 hover:underline"
  onclick={handleClick}
>
  {props.label}
</a>
