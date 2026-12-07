// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpexrTodoWidget } from "./todo-widget.js";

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
vi.mock("@theia/core/shared/inversify", () => ({
  injectable: () => (target: unknown) => target,
  inject: () => () => undefined,
  postConstruct: () => () => undefined,
}));
vi.mock("@theia/core/lib/browser", () => ({
  ReactWidget: class {
    id = "";
    title: Record<string, unknown> = {};
    toDispose: unknown[] = [];
    onUpdate: (() => void) | undefined;
    addClass(): void {}
    update(): void {
      this.onUpdate?.();
    }
  },
}));
vi.mock("@theia/core/lib/common/command", () => ({ CommandService: class {} }));
vi.mock("@theia/core/lib/common/message-service", () => ({ MessageService: class {} }));
vi.mock("@theia/core/lib/common/nls", () => ({ nls: { localize: (_key: string, text: string) => text } }));
vi.mock("@theia/workspace/lib/browser", () => ({ WorkspaceService: class {} }));
vi.mock("@theia/filesystem/lib/browser/file-service", () => ({ FileService: class {} }));
vi.mock("@theia/editor/lib/browser", () => ({ EditorManager: class {} }));
vi.mock("@theia/core/lib/browser/window/window-service", () => ({ WindowService: class {} }));
vi.mock("./todo-view-contribution.js", () => ({ TODO_VIEW_ID: "spexr.todo" }));

interface Driven {
  files: unknown[];
  commands: { executeCommand: (...args: unknown[]) => Promise<void> };
  onUpdate: (() => void) | undefined;
  render(): ReactNode;
}

const file = {
  root: { path: { base: "project" }, toString: () => "file:///project", relative: () => undefined },
  uri: { toString: () => "file:///project/TODO.md" },
  items: [{ line: 0, done: false, title: "Ship it", details: "", raw: "- [ ] Ship it" }],
};

let container: HTMLDivElement;
let root: Root;
let mounted = false;
let widget: Driven;
let finish: () => void;
const executeCommand = vi.fn(
  (..._args: unknown[]) =>
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
);

const button = (): HTMLButtonElement => container.querySelector("button.spexr-todo__work")!;
const inButton = () => thinking.mounts.filter((m) => button().contains(m.el));
const press = async (): Promise<void> => {
  await act(async () => button().click());
};
const unmount = async (): Promise<void> => {
  mounted = false;
  widget.onUpdate = undefined;
  await act(async () => root.unmount());
};

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  thinking.mounts.length = 0;
  executeCommand.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mounted = true;
  widget = new SpexrTodoWidget() as unknown as Driven;
  widget.files = [file];
  widget.commands = { executeCommand };
  widget.onUpdate = () => root.render(widget.render());
  await act(async () => widget.onUpdate!());
});

afterEach(async () => {
  if (mounted) await unmount();
  container.remove();
});

describe("CDR-0015 work on this button", () => {
  it("shows the sparkle icon and label, and is not busy, when idle", () => {
    expect(button().querySelector(".codicon-sparkle")).not.toBeNull();
    expect(button().textContent?.trim()).toBe("Work on this");
    expect(button().getAttribute("aria-busy")).not.toBe("true");
    expect(button().disabled).toBe(false);
    expect(button().querySelector(".codicon-modifier-spin")).toBeNull();
    expect(thinking.mounts).toHaveLength(0);
  });

  it("is busy, disabled, holds the thinking indicator and reads Sending… while sending", async () => {
    await press();
    expect(executeCommand).toHaveBeenCalledTimes(1);
    expect(executeCommand.mock.calls[0]![0]).toBe("spexr.todo.workOn");
    expect(button().getAttribute("aria-busy")).toBe("true");
    expect(button().disabled).toBe(true);
    expect(inButton()).toHaveLength(1);
    expect(inButton()[0]!.stop.mock.calls).toHaveLength(0);
    expect(button().textContent?.trim()).toBe("Sending…");
    expect(button().querySelector(".codicon-sparkle")).toBeNull();
    expect(button().querySelector(".codicon-modifier-spin")).toBeNull();
  });

  it("stops the indicator and shows the idle state when sending ends", async () => {
    await press();
    const [indicator] = inButton();
    expect(indicator).toBeDefined();
    await act(async () => finish());
    expect(indicator!.stop.mock.calls).toHaveLength(1);
    expect(button().querySelector(".codicon-sparkle")).not.toBeNull();
    expect(button().textContent?.trim()).toBe("Work on this");
    expect(button().getAttribute("aria-busy")).not.toBe("true");
    expect(button().disabled).toBe(false);
    expect(button().querySelector(".codicon-modifier-spin")).toBeNull();
  });

  it("stops the indicator when unmounted while sending", async () => {
    await press();
    const [indicator] = inButton();
    expect(indicator).toBeDefined();
    await unmount();
    expect(indicator!.stop.mock.calls).toHaveLength(1);
  });
});
