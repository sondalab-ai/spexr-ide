// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { Backdrop } from "./backdrop.js";

// `@spexr/ui-kit/art` re-exports this kit module, so the mock reaches it.
vi.mock("@sondalab/ui-kit/art.js", () => ({
  mountArt: vi.fn(() => ({ stop: vi.fn() })),
}));

// The landscape's placement, stacking and high-contrast rules select on this
// structure: `.spexr-landscape` must stay a sibling of the panel content.
describe("CDR-0018 landscape placement structure", () => {
  it.each(["default", "dawn"] as const)(
    "puts the %s horizon in a frame inside a single .spexr-landscape root",
    async (scene) => {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      const container = document.createElement("div");
      const root = createRoot(container);
      await act(async () => root.render(createElement(Backdrop, { scene })));

      expect(container.children).toHaveLength(1);
      expect(
        container.querySelector(
          ":scope > .spexr-landscape > .spexr-landscape__frame > .sl-art-horizon",
        ),
      ).not.toBeNull();

      await act(async () => root.unmount());
    },
  );
});
