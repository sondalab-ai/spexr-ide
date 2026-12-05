import { describe, expect, it } from "vitest";

/**
 * Loads the @spexr/ui-kit entry points the way production code imports them.
 * The vitest config resolves them to packages/ui-kit/src, so a fresh checkout
 * runs this test with no ui-kit build (packages/ui-kit/dist is absent).
 */
describe("@spexr/ui-kit resolution in tests", () => {
  it("loads the motion helpers without a ui-kit build", async () => {
    const motion = await import("@spexr/ui-kit/motion");
    expect(typeof motion.mountThinking).toBe("function");
    expect(typeof motion.swapContent).toBe("function");
  });

  it("loads a component module that imports @spexr/ui-kit/motion", async () => {
    const view = await import("./agent-pane/agent-pane-view");
    expect(Object.keys(view).length).toBeGreaterThan(0);
  });
});
