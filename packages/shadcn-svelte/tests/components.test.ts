import { afterAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/svelte";
import { shadcnComponentDefinitions } from "../src/catalog.js";
import ButtonHarness from "./test-fixtures/ButtonHarness.test.svelte";
import InputStateHarness from "./test-fixtures/InputStateHarness.test.svelte";
import InputValidationHarness from "./test-fixtures/InputValidationHarness.test.svelte";
import DialogHarness from "./test-fixtures/DialogHarness.test.svelte";
import RadioHarness from "./test-fixtures/RadioHarness.test.svelte";

// bits-ui schedules a 24ms body-scroll-lock cleanup when a Dialog unmounts.
// Let it run while jsdom still exists instead of after the environment teardown.
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 100));
});

describe("shadcn-svelte component behavior", () => {
  it("emits press for Button", async () => {
    const onPress = vi.fn();
    render(ButtonHarness, { onPress });

    await fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("writes bound Input value to state path", async () => {
    const onStateChange = vi.fn();
    render(InputStateHarness, { onStateChange });

    const input = screen.getByLabelText("Name");
    await fireEvent.input(input, { target: { value: "Alice" } });

    expect(onStateChange).toHaveBeenCalledWith([
      { path: "/form/name", value: "Alice" },
    ]);
  });

  it("validates Input on blur when validateOn is blur", async () => {
    render(InputValidationHarness);

    const input = screen.getByLabelText("Email");
    await fireEvent.blur(input);

    expect(screen.getByText("Required")).toBeTruthy();
  });

  it("reads and updates openPath for Dialog", async () => {
    const onStateChange = vi.fn();
    render(DialogHarness, { onStateChange });

    expect(screen.getByText("Dialog content")).toBeTruthy();

    const closeButton = screen.getByRole("button", { name: "Close" });
    await fireEvent.click(closeButton);

    expect(onStateChange).toHaveBeenCalledWith([
      { path: "/dialog/open", value: false },
    ]);
  });

  const radioProps = {
    label: "Result",
    name: "result",
    options: ["Pass", "Fail"],
    value: null,
    checks: null,
    validateOn: null,
  };

  it("accepts specs without direction and defaults to vertical", () => {
    expect(
      shadcnComponentDefinitions.Radio.props.safeParse(radioProps).success,
    ).toBe(true);
    render(RadioHarness, { props: { props: radioProps } });
    const group = screen.getByRole("radiogroup");
    expect(group.getAttribute("data-orientation")).toBe("vertical");
    expect(group.className).toBe("grid gap-3 w-full");
  });

  it("lays options out horizontally when direction is horizontal", () => {
    render(RadioHarness, {
      props: { props: { ...radioProps, direction: "horizontal" } },
    });
    const group = screen.getByRole("radiogroup");
    expect(group.getAttribute("data-orientation")).toBe("horizontal");
    expect(group.className).toBe("w-full flex flex-wrap items-center gap-4");
  });
});
