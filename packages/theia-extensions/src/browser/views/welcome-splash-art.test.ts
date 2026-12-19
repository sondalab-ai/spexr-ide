import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WelcomeSplash } from "./welcome-splash.js";

const noop = (): void => undefined;
const css = readFileSync(fileURLToPath(new URL("../style/spexr.css", import.meta.url)), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

// ui-kit 0.44 removed sl-art-poster--stair, which left an empty column beside the intro.
// The head is the intro alone (no poster column), framed in a subtle Solaris watercolor
// mist wash (kit 0.49) inside an atmospheric .sl-stage.
describe("the welcome splash's head", () => {
  it("wears no kit poster", () => {
    const html = renderToStaticMarkup(React.createElement(WelcomeSplash, { onNewProject: noop, onOpenFolder: noop, onFocusAgent: noop }));
    expect(html).not.toMatch(/sl-art-poster/);
  });

  it("frames the splash in .sl-stage and the header in a subtle watercolor mist wash", () => {
    const html = renderToStaticMarkup(React.createElement(WelcomeSplash, { onNewProject: noop, onOpenFolder: noop, onFocusAgent: noop }));
    expect(html).toMatch(/class="spexr-welcome sl-stage"/);
    expect(html).toMatch(/class="spexr-welcome__header sl-art-wash sl-art-wash--mist sl-art-wash--subtle"/);
    expect(html).toContain(`data-sl-art-seed="spexr-welcome"`);
  });

  it("keeps no rule for the removed poster column", () => {
    expect(css).not.toMatch(/spexr-welcome__poster|spexr-welcome-head/);
  });
});
