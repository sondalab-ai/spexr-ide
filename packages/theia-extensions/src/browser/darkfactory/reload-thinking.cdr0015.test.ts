// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CardBrowserPane } from "./card-browser-pane.js";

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

let container: HTMLDivElement;
let root: Root;
let mounted = false;
let loading = false;
const reload = vi.fn();
const state = { open: true, following: true, request: { url: "https://example.com/", seq: 1 } };

const webview = (): HTMLElement => container.querySelector("webview")!;
const emit = async (event: string): Promise<void> => {
  await act(async () => {
    webview().dispatchEvent(new Event(event));
  });
};
const setLoading = async (next: boolean): Promise<void> => {
  loading = next;
  await emit(next ? "did-start-loading" : "did-stop-loading");
};
const unmount = async (): Promise<void> => {
  mounted = false;
  await act(async () => root.unmount());
};
const button = (): HTMLButtonElement => container.querySelector('button[title="Reload"]')!;
const inButton = () => thinking.mounts.filter((m) => button().contains(m.el));

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // Stands in for Electron's <webview>, which jsdom does not have.
  vi.stubGlobal("customElements", { get: () => class {}, define: () => undefined });
  thinking.mounts.length = 0;
  loading = false;
  reload.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mounted = true;
  await act(async () => {
    root.render(
      createElement(CardBrowserPane, {
        cardKey: "card",
        state,
        links: [],
        onToggle: () => undefined,
        onNavigate: () => undefined,
        onOpenExternal: () => undefined,
      }),
    );
  });
  Object.assign(webview(), {
    getURL: () => state.request.url,
    canGoBack: () => false,
    canGoForward: () => false,
    isLoading: () => loading,
    loadURL: async () => undefined,
    reload,
  });
  await emit("dom-ready");
});

afterEach(async () => {
  if (mounted) await unmount();
  container.remove();
  vi.unstubAllGlobals();
});

describe("CDR-0015 reload button", () => {
  it("shows the refresh icon and is not busy when idle", async () => {
    expect(button().querySelector(".codicon-refresh")).not.toBeNull();
    expect(button().getAttribute("aria-busy")).not.toBe("true");
    expect(button().querySelector(".codicon-modifier-spin")).toBeNull();
    expect(thinking.mounts).toHaveLength(0);
    await act(async () => button().click());
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("is busy and holds the thinking indicator while the page loads", async () => {
    await setLoading(true);
    expect(button().getAttribute("aria-busy")).toBe("true");
    expect(button().disabled).toBe(false);
    expect(inButton()).toHaveLength(1);
    expect(inButton()[0]!.stop.mock.calls).toHaveLength(0);
    expect(button().querySelector(".codicon-refresh")).toBeNull();
    expect(button().querySelector(".codicon-modifier-spin")).toBeNull();
  });

  it("stops the indicator and shows the refresh icon when loading ends", async () => {
    await setLoading(true);
    const [indicator] = inButton();
    expect(indicator).toBeDefined();
    await setLoading(false);
    expect(indicator!.stop.mock.calls).toHaveLength(1);
    expect(button().querySelector(".codicon-refresh")).not.toBeNull();
    expect(button().getAttribute("aria-busy")).not.toBe("true");
    expect(button().querySelector(".codicon-modifier-spin")).toBeNull();
  });

  it("stops the indicator when unmounted while loading", async () => {
    await setLoading(true);
    const [indicator] = inButton();
    expect(indicator).toBeDefined();
    await unmount();
    expect(indicator!.stop.mock.calls).toHaveLength(1);
  });
});
