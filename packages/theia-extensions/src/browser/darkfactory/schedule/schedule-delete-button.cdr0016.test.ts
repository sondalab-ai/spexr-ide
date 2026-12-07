import type * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A minimal hook store, so the sidebar can be called as a function, clicked and
// called again without a DOM. State and refs persist by call order; effects do not run.
const hooks = vi.hoisted(() => {
  const slots: unknown[] = [];
  let cursor = 0;
  return {
    reset(): void {
      slots.length = 0;
      cursor = 0;
    },
    rewind(): void {
      cursor = 0;
    },
    useState(initial: unknown): [unknown, (next: unknown) => void] {
      const i = cursor++;
      if (i >= slots.length) slots.push(typeof initial === "function" ? (initial as () => unknown)() : initial);
      return [
        slots[i],
        (next: unknown) => {
          slots[i] = typeof next === "function" ? (next as (prev: unknown) => unknown)(slots[i]) : next;
        },
      ];
    },
    useRef(initial: unknown): { current: unknown } {
      const i = cursor++;
      if (i >= slots.length) slots.push({ current: initial });
      return slots[i] as { current: unknown };
    },
  };
});

vi.mock("@theia/core/shared/react", () => ({
  useState: hooks.useState,
  useRef: hooks.useRef,
  useEffect: () => undefined,
  useLayoutEffect: () => undefined,
}));
vi.mock("@spexr/ui-kit/motion", () => ({ openDisclosure: () => undefined, closeDisclosure: () => undefined }));

import { ScheduleSidebar, type ScheduleSidebarProps } from "./schedule-sidebar.js";

interface ElementProps {
  "aria-label"?: string;
  "aria-expanded"?: boolean;
  disabled?: boolean;
  children?: React.ReactNode;
  onClick(): void;
}

function find(node: unknown, label: string): React.ReactElement<ElementProps> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, label);
      if (found) return found;
    }
    return undefined;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return undefined;
  const element = node as React.ReactElement<ElementProps>;
  if (element.props["aria-label"] === label) return element;
  return find(element.props.children, label);
}

const noop = (): void => undefined;
const none = async (): Promise<[]> => [];

function props(running: boolean): ScheduleSidebarProps {
  return {
    snapshot: {
      schedules: [{ id: "schedule-1", name: "Schedule 1", tasks: [] }],
      runs: running ? ({ "schedule-1": { status: "running", tasks: {} } } as unknown as ScheduleSidebarProps["snapshot"]["runs"]) : {},
    },
    projects: [],
    configs: [],
    width: 320,
    onSave: noop,
    onRemove: noop,
    onRun: none,
    onAbort: noop,
    onPause: none,
    onResume: none,
    onRetry: none,
    onSkip: none,
    onFocusTask: noop,
    onClose: noop,
  };
}

function render(running: boolean): React.ReactElement {
  hooks.rewind();
  return ScheduleSidebar(props(running));
}

const deleteButton = (tree: React.ReactElement): React.ReactElement<ElementProps> => find(tree, "Delete this schedule")!;

describe("CDR-0016 Delete this schedule button", () => {
  beforeEach(() => {
    hooks.reset();
    vi.stubGlobal("requestAnimationFrame", () => 0);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders aria-expanded false until the confirm opens, then true", () => {
    const closed = deleteButton(render(false));
    expect(closed.props["aria-expanded"]).toBe(false);
    expect(closed.props.disabled).toBe(false);

    closed.props.onClick();
    const opened = render(false);
    expect(deleteButton(opened).props["aria-expanded"]).toBe(true);
    expect(find(opened, "Confirm delete")).toBeDefined();
  });

  it("is disabled and not expanded while a run is on, even with the confirm state still set", () => {
    deleteButton(render(false)).props.onClick();

    const running = render(true);
    expect(deleteButton(running).props.disabled).toBe(true);
    expect(deleteButton(running).props["aria-expanded"]).toBe(false);
    expect(find(running, "Confirm delete")).toBeUndefined();
  });
});
