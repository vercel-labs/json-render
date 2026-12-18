<script lang="ts">
  import { StateProvider } from "@json-render/svelte";
  import RadioComponent from "../../src/Radio.svelte";
  import type { ShadcnProps } from "../../src/catalog.js";

  let { props }: { props: ShadcnProps<"Radio"> } = $props();
</script>

<StateProvider initialState={{}}>
  <RadioComponent
    {props}
    emit={() => {}}
    on={() => ({ emit: () => {}, shouldPreventDefault: false, bound: false })}
  />
</StateProvider>
