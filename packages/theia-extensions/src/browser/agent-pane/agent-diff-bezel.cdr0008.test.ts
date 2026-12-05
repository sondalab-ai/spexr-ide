import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AgentPaneView } from "./agent-pane-view.js";
import type { AgentPaneSnapshot } from "../../common/agent-pane-protocol.js";

const noop = (): void => undefined;
const snapshot: AgentPaneSnapshot = {
  sessionId: "8f2a4c1e-3b7d-4e52-9a61-0c5d2e8b7f13",
  turn: { diff: { file: "a.ts", added: 1, removed: 1, lines: ["-  const old = 1;", "+  const next = 2;"] } },
};
const html = renderToStaticMarkup(React.createElement(AgentPaneView, { snapshot, expanded: false, onToggleExpanded: noop, onReveal: noop }));
const figure = /<figure\b[^>]*>[\s\S]*<\/figure>/.exec(html)?.[0] ?? "";
const figureClasses = (): string[] => (/^<figure\b[^>]*\bclass="([^"]*)"/.exec(figure) ?? [])[1]?.split(/\s+/) ?? [];

const css = readFileSync(fileURLToPath(new URL("../style/spexr.css", import.meta.url)), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const RULES = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(",").map((s) => s.trim().replace(/\s+/g, " ")), body: m[2]! }));
const bodyOf = (selector: string): string => RULES.filter((r) => r.selectors.includes(selector)).map((r) => r.body).join("\n");

describe("the agent diff as a kit bezel card (CDR-0008)", () => {
  it("is a figure with sl-card and sl-card--bezel, keeping spexr-agent-diff", () => {
    expect(figure).not.toBe("");
    const classes = figureClasses();
    expect(classes).toContain("sl-card");
    expect(classes).toContain("sl-card--bezel");
    expect(classes).toContain("spexr-agent-diff");
  });

  it("holds the diff body in sl-card__stage", () => {
    expect(figure).toMatch(/<pre\b[^>]*class="[^"]*\bsl-card__stage\b[^"]*"/);
  });

  it("makes the figcaption an sl-card__caption", () => {
    expect(figure).toMatch(/<figcaption\b[^>]*class="[^"]*\bsl-card__caption\b[^"]*"/);
  });

  it("carries neither the glass nor the aurora effect", () => {
    expect(figure).not.toMatch(/sl-fx-glass/);
    expect(figure).not.toMatch(/sl-fx-aurora/);
  });

  it("keeps the add and del row classes", () => {
    expect(figure).toContain("spexr-agent-diff__row--add");
    expect(figure).toContain("spexr-agent-diff__row--del");
  });
});

describe("spexr.css after the bezel (CDR-0008)", () => {
  it("no longer frames .spexr-agent-diff", () => {
    const body = bodyOf(".spexr-agent-diff");
    expect(body).not.toMatch(/box-shadow\s*:/);
    expect(body).not.toMatch(/(^|[\s;])background\s*:/);
    expect(body).not.toMatch(/border-radius\s*:/);
  });

  it("no longer lays out the caption", () => {
    const body = bodyOf(".spexr-agent-diff__caption");
    expect(body).not.toMatch(/display\s*:\s*flex/);
    expect(body).not.toMatch(/(^|[\s;])padding\s*:/);
    expect(body).not.toMatch(/(^|[\s;])background\s*:/);
  });

  it("keeps the mono font and the row washes", () => {
    expect(bodyOf(".spexr-agent-diff")).toMatch(/font-family:\s*var\(--sl-font-mono\)/);
    expect(bodyOf(".spexr-agent-diff__row--add")).toMatch(/background:\s*color-mix\(in srgb, var\(--slc-success\) 10%, transparent\)/);
    expect(bodyOf(".spexr-agent-diff__row--del")).toMatch(/background:\s*color-mix\(in srgb, var\(--slc-danger\) 10%, transparent\)/);
  });
});
