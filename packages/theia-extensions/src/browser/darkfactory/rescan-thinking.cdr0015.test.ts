// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NewSessionLauncher } from "./agent-tile.js";

const thinking = vi.hoisted(() => ({
  mounts: [] as { el: HTMLElement; stop: { mock: { calls: unknown[] } } }[],
}));

vi.mock("@spexr/ui-kit/motion", () => ({
  mountThinking: (el: HTMLElement) => {
    const stop = vi.fn();
    thinking.mounts.push({ el, stop });
    return stop;
  },
  swapContent: async (_el: HTMLElement, update: () => void) => update(),
  toggleDisclosure: vi.fn(),
  revealBlocks: vi.fn(),
}));
// The launcher needs none of Theia's widget runtime; these keep it out of the test.
vi.mock("@theia/core/lib/browser/widgets/widget", () => ({ Widget: class {}, UnsafeWidgetUtilities: {} }));
vi.mock("@theia/core/shared/@lumino/messaging", () => ({ MessageLoop: { sendMessage: vi.fn() } }));

let container: HTMLDivElement;
let root: Root;
let mounted = false;
const onRefresh = vi.fn();

const render = async (refreshing: boolean): Promise<void> => {
  await act(async () => {
    root.render(
      createElement(NewSessionLauncher, {
        targets: [],
        defaultPath: "",
        configs: [],
        profiles: [],
        layout: "grid" as never,
        onLayoutChange: () => undefined,
        refreshing,
        onRefresh,
        onBrowse: async () => undefined,
        onStart: () => undefined,
      }),
    );
  });
};
const unmount = async (): Promise<void> => {
  mounted = false;
  await act(async () => root.unmount());
};
const button = (): HTMLButtonElement => container.querySelector('button[aria-label="Rescan agent sessions"]')!;
const inButton = () => thinking.mounts.filter((m) => button().contains(m.el));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  thinking.mounts.length = 0;
  onRefresh.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mounted = true;
});

afterEach(async () => {
  if (mounted) await unmount();
  container.remove();
});

describe("CDR-0015 rescan button", () => {
  it("shows the thinking indicator and is busy and disabled while refreshing", async () => {
    await render(true);
    expect(button().getAttribute("aria-busy")).toBe("true");
    expect(button().disabled).toBe(true);
    expect(inButton()).toHaveLength(1);
    expect(inButton()[0]!.stop.mock.calls).toHaveLength(0);
    expect(button().querySelector(".codicon-refresh")).toBeNull();
    expect(button().querySelector(".codicon-modifier-spin")).toBeNull();
    expect(button().title).toBe("Rescan for agent sessions started outside SPEXR");
  });

  it("shows the refresh icon, not busy and without mountThinking, when idle", async () => {
    await render(false);
    expect(button().querySelector(".codicon-refresh")).not.toBeNull();
    expect(button().getAttribute("aria-busy")).not.toBe("true");
    expect(button().disabled).toBe(false);
    expect(button().querySelector(".codicon-modifier-spin")).toBeNull();
    expect(thinking.mounts).toHaveLength(0);
    await act(async () => button().click());
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("stops the indicator when refreshing ends", async () => {
    await render(true);
    const [indicator] = inButton();
    expect(indicator).toBeDefined();
    await render(false);
    expect(indicator!.stop.mock.calls).toHaveLength(1);
    expect(button().querySelector(".codicon-refresh")).not.toBeNull();
    expect(button().getAttribute("aria-busy")).not.toBe("true");
    expect(button().querySelector(".codicon-modifier-spin")).toBeNull();
  });

  it("stops the indicator when unmounted while busy", async () => {
    await render(true);
    const [indicator] = inButton();
    expect(indicator).toBeDefined();
    await unmount();
    expect(indicator!.stop.mock.calls).toHaveLength(1);
  });
});
