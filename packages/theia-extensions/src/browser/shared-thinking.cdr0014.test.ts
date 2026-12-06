import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const BROWSER = dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string => readFileSync(join(BROWSER, rel), "utf8");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Source files that call mountThinking, as paths relative to src/browser. */
const callers = (): string[] =>
  walk(BROWSER)
    .filter((p) => /\bmountThinking\(/.test(readFileSync(p, "utf8")))
    .map((p) => relative(BROWSER, p));

const COPIES = [
  "darkfactory/agent-tile.tsx",
  "darkfactory/darkfactory-wall-widget.tsx",
  "search/smart-search-widget.tsx",
  "agent-pane/agent-pane-view.tsx",
];
const SITES = [
  "darkfactory/agent-tile.tsx",
  "darkfactory/card-browser-pane.tsx",
  "scm/spexr-scm-commit-widget.tsx",
  "todo/todo-widget.tsx",
];

describe("CDR-0014 shared Thinking component", () => {
  it("exactly one module calls mountThinking", () => {
    expect(callers()).toHaveLength(1);
  });

  it("the shared module renders span.spexr-thinking aria-hidden=true and stops on cleanup", () => {
    const [rel] = callers();
    expect(rel).toBeDefined();
    const src = read(rel);
    expect(src).toMatch(/export\s+(const|function)\s+Thinking\b/);
    expect(src).toContain("spexr-thinking");
    expect(src).toMatch(/aria-hidden=("true"|\{true\})/);
    expect(src).toMatch(/import\s*\{[^}]*\bmountThinking\b[^}]*\}\s*from\s*["']@spexr\/ui-kit\/motion["']/);
    expect(src).toMatch(/useEffect\(/);
    expect(src).toMatch(/mountThinking\(\w+\)/);
    expect(src).toMatch(/return\s*\(\)\s*=>|return\s+stop|return\s+\w*[sS]top\w*/);
  });

  for (const rel of COPIES) {
    it(`${rel} no longer defines its own copy`, () => {
      const src = read(rel);
      expect(src).not.toMatch(/mountThinking\(/);
      expect(src).not.toMatch(/className="spexr-thinking"/);
    });
  }

  for (const rel of SITES) {
    it(`${rel} uses the shared Thinking while busy and aria-busy`, () => {
      const src = read(rel);
      expect(src).not.toContain("codicon-modifier-spin");
      expect(src).toMatch(/<(Wall|Ai)?Thinking\b/);
      expect(src).toMatch(/aria-busy=\{[^}]+\}/);
    });
  }

  it("each site still has its idle icon", () => {
    expect(read("darkfactory/agent-tile.tsx")).toContain("codicon-refresh");
    expect(read("darkfactory/card-browser-pane.tsx")).toContain("codicon-refresh");
    expect(read("scm/spexr-scm-commit-widget.tsx")).toContain("codicon-sparkle");
    expect(read("todo/todo-widget.tsx")).toContain("codicon-sparkle");
  });

  it("agent-tile ties thinking and aria-busy to refreshing", () => {
    const src = read("darkfactory/agent-tile.tsx");
    expect(src).toMatch(/aria-busy=\{[^}]*refreshing[^}]*\}/);
  });

  it("card browser pane ties aria-busy to nav.loading", () => {
    expect(read("darkfactory/card-browser-pane.tsx")).toMatch(/aria-busy=\{[^}]*nav\.loading[^}]*\}/);
  });

  it("scm commit widget ties aria-busy to generating", () => {
    expect(read("scm/spexr-scm-commit-widget.tsx")).toMatch(/aria-busy=\{[^}]*generating[^}]*\}/);
  });

  it("todo send button ties aria-busy to sending", () => {
    expect(read("todo/todo-widget.tsx")).toMatch(/aria-busy=\{[^}]*sending[^}]*\}/);
  });
});
