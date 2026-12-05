import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const browserDir = fileURLToPath(new URL("..", import.meta.url));
const read = (rel: string): string => readFileSync(browserDir + rel, "utf8");
const motionTs = readFileSync(
  fileURLToPath(new URL("../../../../ui-kit/src/motion.ts", import.meta.url)),
  "utf8",
);

describe("CDR-0007 ui-kit motion module re-exports", () => {
  for (const name of ["openDisclosure", "closeDisclosure", "toggleDisclosure", "openTooltip", "closeTooltip"]) {
    it(`exports ${name} from the kit motion subpath`, () => {
      const m = motionTs.match(/export\s*\{([^}]*)\}\s*from\s*["']@sondalab\/ui-kit\/motion\.js["']/);
      expect(m).not.toBeNull();
      expect(m![1]).toMatch(new RegExp(`\\b${name}\\b`));
    });
  }
});

describe("CDR-0007 folding panels", () => {
  const todo = read("todo/todo-widget.tsx");
  const sched = read("darkfactory/schedule/schedule-sidebar.tsx");

  for (const [label, src] of [
    ["todo-widget", todo],
    ["schedule-sidebar", sched],
  ] as const) {
    it(`${label} drives panels with the kit disclosure helpers`, () => {
      expect(src).toMatch(/from\s*["']@spexr\/ui-kit\/motion["']/);
      expect(src).toMatch(/\b(openDisclosure|closeDisclosure|toggleDisclosure)\(/);
    });
    it(`${label} keeps the panel mounted with hidden and links aria-controls`, () => {
      expect(src).toMatch(/\bhidden\b/);
      expect(src).toMatch(/aria-controls=/);
    });
    it(`${label} leaves aria-expanded to the helper, not React`, () => {
      expect(src).not.toMatch(/aria-expanded=/);
    });
  }
});

describe("CDR-0007 stepper tooltip", () => {
  const src = read("views/spec-workflow-stepper.tsx");
  it("uses openTooltip and closeTooltip from the kit motion module", () => {
    expect(src).toMatch(/from\s*["']@spexr\/ui-kit\/motion["']/);
    expect(src).toMatch(/\bopenTooltip\(/);
    expect(src).toMatch(/\bcloseTooltip\(/);
  });
  it("keeps the tooltip mounted with the hidden attribute", () => {
    expect(src).toMatch(/role="tooltip"[\s\S]{0,400}hidden/);
  });
});

describe("CDR-0007 What's New dismiss", () => {
  const src = read("views/welcome-splash.tsx");
  it("awaits dissolveOut(el, 'disclosure') before removing the card", () => {
    expect(src).toMatch(/from\s*["']@spexr\/ui-kit\/motion["']/);
    expect(src).toMatch(/await\s+dissolveOut\(\s*\w+(\.current)?\s*,\s*["']disclosure["']/);
  });
});

describe("CDR-0007 spexr.css", () => {
  const css = read("style/spexr.css");
  it("no longer holds the schedule unfold rules", () => {
    expect(css).not.toMatch(/spexr-sched-unfold/);
  });
  it("no longer holds the tooltip keyframe fade", () => {
    expect(css).not.toMatch(/spexr-tooltip-in/);
  });
});
