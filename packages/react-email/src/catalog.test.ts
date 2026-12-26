import { describe, it, expect } from "vitest";
import { standardComponentDefinitions } from "./catalog";

describe("standardComponentDefinitions", () => {
  it("accepts className on Section, Column, and Image", () => {
    expect(
      standardComponentDefinitions.Section.props.parse({
        style: null,
        className: "sec-m",
      }),
    ).toMatchObject({ className: "sec-m" });
    expect(
      standardComponentDefinitions.Column.props.parse({
        style: null,
        className: "col-m",
      }),
    ).toMatchObject({ className: "col-m" });
    expect(
      standardComponentDefinitions.Image.props.parse({
        src: "https://example.com/a.png",
        alt: null,
        width: null,
        height: null,
        style: null,
        className: "img-m",
      }),
    ).toMatchObject({ className: "img-m" });
  });

  it("accepts href on Image", () => {
    expect(
      standardComponentDefinitions.Image.props.parse({
        src: "https://example.com/a.png",
        alt: null,
        width: null,
        height: null,
        style: null,
        href: "https://example.com",
      }),
    ).toMatchObject({ href: "https://example.com" });
  });

  it("keeps className and href optional", () => {
    expect(
      standardComponentDefinitions.Section.props.safeParse({ style: null })
        .success,
    ).toBe(true);
    expect(
      standardComponentDefinitions.Column.props.safeParse({ style: null })
        .success,
    ).toBe(true);
    expect(
      standardComponentDefinitions.Image.props.safeParse({
        src: "https://example.com/a.png",
        alt: null,
        width: null,
        height: null,
        style: null,
      }).success,
    ).toBe(true);
  });
});
