import { describe, expect, it } from "vitest";
import { extractJsonRenderSpecs } from "../app/_lib/gen-ui";

const spec = {
  root: "card",
  elements: {
    card: { type: "Card", props: { title: "Hotspots" }, children: ["text"] },
    text: { type: "Text", props: { text: "edge-gateway leads" } },
  },
};

const block = (json: string) => "```json-render\n" + json + "\n```";

describe("extractJsonRenderSpecs", () => {
  it("returns plain markdown untouched when there is no block", () => {
    expect(extractJsonRenderSpecs("Just **markdown**.")).toEqual([{ kind: "markdown", text: "Just **markdown**." }]);
  });

  it("splits text around a decoded block, in order", () => {
    const segments = extractJsonRenderSpecs(`Before\n\n${block(JSON.stringify(spec))}\n\nAfter`);
    expect(segments.map((segment) => segment.kind)).toEqual(["markdown", "spec", "markdown"]);
    const decoded = segments[1];
    if (decoded?.kind !== "spec") throw new Error("expected a spec segment");
    expect(decoded.spec.root).toBe("card");
    // Missing `children` is filled in for the renderer.
    expect(decoded.spec.elements.text?.children).toEqual([]);
  });

  it("decodes several blocks", () => {
    const segments = extractJsonRenderSpecs(`${block(JSON.stringify(spec))}\n${block(JSON.stringify(spec))}`);
    expect(segments.filter((segment) => segment.kind === "spec")).toHaveLength(2);
  });

  it("leaves other fenced code alone", () => {
    const segments = extractJsonRenderSpecs("```json\n{\"a\":1}\n```");
    expect(segments).toEqual([{ kind: "markdown", text: "```json\n{\"a\":1}\n```" }]);
  });

  it("reports malformed JSON as invalid", () => {
    const [segment] = extractJsonRenderSpecs(block("{ not json"));
    expect(segment?.kind).toBe("invalid");
  });

  it("rejects components outside the catalog", () => {
    const bad = { root: "x", elements: { x: { type: "Iframe", props: { src: "https://example.com" } } } };
    const [segment] = extractJsonRenderSpecs(block(JSON.stringify(bad)));
    expect(segment?.kind).toBe("invalid");
  });

  it("rejects dangling child references and a missing root", () => {
    const dangling = { root: "card", elements: { card: { type: "Card", props: {}, children: ["ghost"] } } };
    const noRoot = { root: "nope", elements: { card: { type: "Card", props: {} } } };
    for (const candidate of [dangling, noRoot]) {
      const [segment] = extractJsonRenderSpecs(block(JSON.stringify(candidate)));
      expect(segment?.kind).toBe("invalid");
      if (segment?.kind === "invalid") expect(segment.error.length).toBeGreaterThan(0);
    }
  });

  it("marks an unterminated block as pending while it streams", () => {
    const segments = extractJsonRenderSpecs(`Working on it\n\`\`\`json-render\n{"root": "ca`);
    expect(segments.map((segment) => segment.kind)).toEqual(["markdown", "pending"]);
  });
});
