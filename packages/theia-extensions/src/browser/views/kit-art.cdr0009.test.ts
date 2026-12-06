import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WelcomeSplash } from "./welcome-splash.js";

const noop = (): void => undefined;
const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const css = read("../style/spexr.css").replace(/\/\*[\s\S]*?\*\//g, "");
const sidebar = read("../darkfactory/schedule/schedule-sidebar.tsx");

const classOf = (tag: string): string[] => (/class(?:Name)?="([^"]*)"/.exec(tag)?.[1] ?? "").split(/\s+/);

describe("kit art on the schedule and welcome", () => {
  it("welcome workflow section wears sl-art-horizon--dawn", () => {
    const html = renderToStaticMarkup(React.createElement(WelcomeSplash, { onNewProject: noop, onOpenFolder: noop, onFocusAgent: noop }));
    const tag = /<section[^>]*spexr-welcome__workflow[^>]*>/.exec(html)?.[0] ?? "";
    const classes = classOf(tag);
    expect(classes).toEqual(expect.arrayContaining(["spexr-welcome__workflow", "sl-art-horizon", "sl-art-horizon--dawn"]));
    expect(html).not.toMatch(/sl-art-poster/);
  });

  it("workflow rule pads the bottom by 12.5rem", () => {
    const rule = /\.spexr-welcome__workflow\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/padding-bottom:\s*12\.5rem/);
  });

  it("the No tasks yet empty state wears sl-art-field--fade-down", () => {
    const m = /<div className="([^"]*)">\s*<p>No tasks yet/.exec(sidebar);
    expect(m).not.toBeNull();
    expect((m?.[1] ?? "").split(/\s+/)).toEqual(expect.arrayContaining(["sl-empty", "sl-art-field", "sl-art-field--fade-down"]));
  });

  it("the Lay out agent sessions empty state keeps shapes and gets no art-field", () => {
    const idx = sidebar.indexOf("sl-empty sl-empty--shapes");
    expect(idx).toBeGreaterThan(-1);
    const tag = sidebar.slice(idx - 40, idx + 80);
    expect(tag).toMatch(/className="sl-empty sl-empty--shapes"/);
    expect(tag).not.toMatch(/sl-art-field/);
  });
});
