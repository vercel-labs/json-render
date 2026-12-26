<script lang="ts">
  import LinkComponent from "../../src/Link.svelte";
  import ImageComponent from "../../src/Image.svelte";
  import AvatarComponent from "../../src/Avatar.svelte";

  interface Props {
    component: "Link" | "Image" | "Avatar";
    props: Record<string, unknown>;
  }

  let { component, props }: Props = $props();

  const on = () => ({
    emit: () => {},
    shouldPreventDefault: false,
    bound: false,
  });
</script>

{#if component === "Link"}
  <LinkComponent
    props={{
      label: "Docs",
      href: props.href as string,
      target: props.target as "_self" | "_blank" | null | undefined,
    }}
    {on}
  />
{:else if component === "Image"}
  <ImageComponent props={{ src: props.src as string, alt: "Example" }} />
{:else}
  <AvatarComponent props={{ src: props.src as string, name: "Jane Doe" }} />
{/if}
