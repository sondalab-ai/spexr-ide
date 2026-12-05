import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const FILES: Array<[string, string]> = [
  ["darkfactory wall", "./darkfactory/darkfactory-wall-widget.tsx"],
  ["agent tile", "./darkfactory/agent-tile.tsx"],
  ["smart search", "./search/smart-search-widget.tsx"],
  ["agent pane view", "./agent-pane/agent-pane-view.tsx"],
];

describe("CDR-0004 busy indicators use the kit's thinking matrix", () => {
  for (const [name, rel] of FILES) {
    it(`${name} mounts mountThinking from @spexr/ui-kit/motion and stops it on cleanup`, () => {
      const src = read(rel);
      expect(src).toMatch(/import\s*\{[^}]*\bmountThinking\b[^}]*\}\s*from\s*["']@spexr\/ui-kit\/motion["']/);
      expect(src).toMatch(/mountThinking\(/);
      expect(src).toMatch(/useEffect\(/);
      expect(src).toMatch(/return\s*\(\)\s*=>|return\s+stop|return\s+\w*[sS]top\w*/);
    });

    it(`${name} marks the busy element aria-busy`, () => {
      expect(read(rel)).toMatch(/aria-busy=\{[^}]*\}|aria-busy="true"/);
    });
  }

  it("the agent pane no longer says nothing animates", () => {
    expect(read("./agent-pane/agent-pane-view.tsx")).not.toMatch(/nothing animates/i);
  });
});

describe("CDR-0004 smart-search skeleton", () => {
  const src = read("./search/smart-search-widget.tsx");

  it("uses kit .sl-skeleton blocks and drops the hand-rolled shimmer lines", () => {
    expect(src).toContain("sl-skeleton");
    expect(src).not.toContain("spexr-smart-search__skeleton-line");
    expect(src).not.toContain("spexr-smart-search__desc-skeleton");
  });

  it("calls revealBlocks from @spexr/ui-kit/motion when the description lands", () => {
    expect(src).toMatch(/import\s*\{[^}]*\brevealBlocks\b[^}]*\}\s*from\s*["']@spexr\/ui-kit\/motion["']/);
    expect(src).toMatch(/revealBlocks\(/);
  });

  it("renders the content hidden beside the skeleton", () => {
    expect(src).toMatch(/hidden/);
  });
});

describe("CDR-0004 spexr.css", () => {
  const css = read("./style/spexr.css");

  it("has no shimmer, AI pulse or indeterminate rules", () => {
    expect(css).not.toContain("spexr-skeleton-shimmer");
    expect(css).not.toContain("spexr-ai-pulse");
    expect(css).not.toContain("spexr-ai-indeterminate");
    expect(css).not.toContain("spexr-df-aipulse");
    expect(css).not.toContain("spexr-smart-search__skeleton-line");
  });

  it("has no literal-duration animation on the former busy indicators", () => {
    expect(css).not.toMatch(/\.spexr-smart-search__ai-icon--pulsing\s*\{[^}]*animation:[^;}]*\d(ms|s)\b/);
    expect(css).not.toMatch(/\.spexr-df-card__ai\.is-loading[^{]*\{[^}]*animation:/);
  });
});
