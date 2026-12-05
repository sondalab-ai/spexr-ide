import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const browserDir = fileURLToPath(new URL("..", import.meta.url));
const read = (rel: string): string => readFileSync(browserDir + rel, "utf8");

const motionDir = browserDir + "motion/";
const helpers = (): Array<[string, string]> =>
  existsSync(motionDir)
    ? readdirSync(motionDir)
        .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
        .map((f): [string, string] => [f, readFileSync(motionDir + f, "utf8")])
        .filter(([, s]) => /\bswapContent\b/.test(s))
    : [];

describe("CDR-0006 shared swap helper", () => {
  it("lives under motion/ and imports swapContent from @spexr/ui-kit/motion", () => {
    const hit = helpers();
    expect(hit.length).toBeGreaterThan(0);
    const s = hit[0][1];
    expect(s).toMatch(/from\s*["']@spexr\/ui-kit\/motion["']/);
    expect(s).toMatch(/swapContent\(/);
  });

  it("skips the first render and writes the value from the update callback into a ref", () => {
    const s = helpers()[0]?.[1] ?? "";
    expect(s).toMatch(/useRef/);
    expect(s).toMatch(/textContent|innerText/);
    expect(s).toMatch(/first|mounted|initial/i);
  });

  it("is the only place that calls swapContent", () => {
    expect(helpers().length).toBe(1);
  });
});

describe("CDR-0006 call sites render through the swap helper", () => {
  const SITES = [
    "titlebar/spexr-titlebar-widget.tsx",
    "darkfactory/darkfactory-wall-widget.tsx",
    "search/smart-search-widget.tsx",
    "todo/todo-widget.tsx",
    "views/spec-workflow-stepper.tsx",
    "scm/spexr-scm-commit-widget.tsx",
    "darkfactory/card-browser-pane.tsx",
  ];
  for (const rel of SITES) {
    it(`${rel} imports from ../motion/`, () => {
      expect(read(rel)).toMatch(/from\s*["']\.\.\/motion\/[\w.-]+["']/);
    });
  }

  it("todo Done count no longer renders as a bare React text", () => {
    expect(read("todo/todo-widget.tsx")).not.toMatch(/Done \(\{done\}\)/);
  });
});
