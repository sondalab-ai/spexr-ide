// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpexrScmCommitWidget } from "./spexr-scm-commit-widget.js";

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
vi.mock("@theia/core", () => ({ CommandRegistry: class {} }));
vi.mock("@theia/core/lib/browser", () => ({ ContextMenuRenderer: class {} }));
vi.mock("@theia/scm/lib/browser/scm-commit-widget", () => ({
  ScmCommitWidget: class {
    onUpdate: (() => void) | undefined;
    update(): void {
      this.onUpdate?.();
    }
    renderInput(): null {
      return null;
    }
  },
}));
vi.mock("./git-commands-contribution.js", () => ({
  GitCommands: { GENERATE_MESSAGE: { id: "spexr.git.generateMessage" } },
}));

interface Driven {
  commands: { executeCommand: (id: string) => Promise<void> };
  onUpdate: (() => void) | undefined;
  renderInput(input: unknown): ReactNode;
}

let container: HTMLDivElement;
let root: Root;
let mounted = false;
let widget: Driven;
let finish: () => void;
const executeCommand = vi.fn(
  (_id: string) =>
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
);

const button = (): HTMLButtonElement =>
  container.querySelector('button[title="Write the commit message with the local model"]')!;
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
  widget = new SpexrScmCommitWidget({} as never) as unknown as Driven;
  widget.commands = { executeCommand };
  widget.onUpdate = () => root.render(widget.renderInput({}));
  await act(async () => widget.onUpdate!());
});

afterEach(async () => {
  if (mounted) await unmount();
  container.remove();
});

describe("CDR-0015 generate commit message button", () => {
  it("shows the sparkle icon and is not busy when idle", () => {
    expect(button().querySelector(".codicon-sparkle")).not.toBeNull();
    expect(button().getAttribute("aria-busy")).not.toBe("true");
    expect(button().disabled).toBe(false);
    expect(button().querySelector(".codicon-modifier-spin")).toBeNull();
    expect(thinking.mounts).toHaveLength(0);
  });

  it("is busy, disabled and holds the thinking indicator while generating", async () => {
    await press();
    expect(executeCommand).toHaveBeenCalledWith("spexr.git.generateMessage");
    expect(button().getAttribute("aria-busy")).toBe("true");
    expect(button().disabled).toBe(true);
    expect(inButton()).toHaveLength(1);
    expect(inButton()[0]!.stop.mock.calls).toHaveLength(0);
    expect(button().querySelector(".codicon-sparkle")).toBeNull();
    expect(button().querySelector(".codicon-modifier-spin")).toBeNull();
  });

  it("stops the indicator and shows the sparkle icon when generation ends", async () => {
    await press();
    const [indicator] = inButton();
    expect(indicator).toBeDefined();
    await act(async () => finish());
    expect(indicator!.stop.mock.calls).toHaveLength(1);
    expect(button().querySelector(".codicon-sparkle")).not.toBeNull();
    expect(button().getAttribute("aria-busy")).not.toBe("true");
    expect(button().disabled).toBe(false);
    expect(button().querySelector(".codicon-modifier-spin")).toBeNull();
  });

  it("stops the indicator when unmounted while generating", async () => {
    await press();
    const [indicator] = inButton();
    expect(indicator).toBeDefined();
    await unmount();
    expect(indicator!.stop.mock.calls).toHaveLength(1);
  });
});
