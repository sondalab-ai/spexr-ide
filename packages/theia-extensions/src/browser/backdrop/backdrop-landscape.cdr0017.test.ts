// @vitest-environment jsdom
import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Backdrop } from "./backdrop.js";

type Scene = "default" | "dawn";

const art = vi.hoisted(() => ({
  mounts: [] as { el: Element; stop: { mock: { calls: unknown[] } } }[],
}));

// `@spexr/ui-kit/art` re-exports this kit module, so the mock reaches it.
vi.mock("@sondalab/ui-kit/art.js", () => ({
  mountArt: vi.fn((el: Element) => {
    const stop = vi.fn();
    art.mounts.push({ el, stop });
    return { stop };
  }),
}));

const Component = Backdrop as unknown as FunctionComponent<{ scene: Scene; preferences: unknown }>;

// The new `Backdrop` takes only `scene`. This stub lets the old one render, so
// that these tests fail on their assertions there and not on a missing prop.
const preferences = {
  get: () => undefined,
  onPreferenceChanged: () => ({ dispose: () => undefined }),
};

let container: HTMLDivElement;
let root: Root | undefined;

const render = async (scene: Scene): Promise<void> => {
  root = createRoot(container);
  await act(async () => root!.render(createElement(Component, { scene, preferences })));
};
const unmount = async (): Promise<void> => {
  const current = root;
  root = undefined;
  if (current) await act(async () => current.unmount());
};
const horizons = () => container.querySelectorAll(".sl-art-horizon");

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  art.mounts.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(async () => {
  await unmount();
  container.remove();
  vi.restoreAllMocks();
});

describe("CDR-0017 landscape backdrop", () => {
  it("renders one aria-hidden horizon, without the dawn modifier, for the default scene", async () => {
    await render("default");
    expect(horizons()).toHaveLength(1);
    expect(horizons()[0]!.getAttribute("aria-hidden")).toBe("true");
    expect(horizons()[0]!.classList.contains("sl-art-horizon--dawn")).toBe(false);
  });

  it("renders an aria-hidden horizon with the dawn modifier for the dawn scene", async () => {
    await render("dawn");
    expect(horizons()).toHaveLength(1);
    expect(horizons()[0]!.getAttribute("aria-hidden")).toBe("true");
    expect(horizons()[0]!.classList.contains("sl-art-horizon--dawn")).toBe(true);
  });

  it.each<Scene>(["default", "dawn"])(
    "mounts the art once on the %s element, stops it on unmount and mounts again on remount",
    async (scene) => {
      await render(scene);
      expect(art.mounts).toHaveLength(1);
      expect(art.mounts[0]!.el).toBe(horizons()[0]);
      expect(art.mounts[0]!.stop.mock.calls).toHaveLength(0);

      await unmount();
      expect(art.mounts[0]!.stop.mock.calls).toHaveLength(1);

      await render(scene);
      expect(art.mounts).toHaveLength(2);
      expect(art.mounts[1]!.el).toBe(horizons()[0]);
      expect(art.mounts[1]!.stop.mock.calls).toHaveLength(0);
    },
  );

  it.each<Scene>(["default", "dawn"])("never creates a canvas for the %s scene", async (scene) => {
    const createElementSpy = vi.spyOn(document, "createElement");
    await render(scene);
    // The landscape must be there, so that an empty render cannot pass.
    expect(horizons()).toHaveLength(1);
    expect(container.querySelector("canvas")).toBeNull();
    expect(createElementSpy.mock.calls.map(([tag]) => tag.toLowerCase())).not.toContain("canvas");
  });
});
