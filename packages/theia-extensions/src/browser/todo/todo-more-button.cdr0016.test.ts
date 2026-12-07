import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The widget runs here without Theia or a DOM: only its item rendering is under test.
vi.mock("@theia/core/shared/inversify", () => ({
  injectable: () => (target: unknown) => target,
  inject: () => () => undefined,
  postConstruct: () => () => undefined,
}));
vi.mock("@theia/core/lib/browser", () => ({ ReactWidget: class ReactWidget {} }));
vi.mock("@theia/core/lib/common/command", () => ({ CommandService: Symbol("CommandService") }));
vi.mock("@theia/core/lib/common/message-service", () => ({ MessageService: class MessageService {} }));
vi.mock("@theia/core/lib/common/nls", () => ({ nls: { localize: (_key: string, text: string) => text } }));
vi.mock("@theia/workspace/lib/browser", () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock("@theia/filesystem/lib/browser/file-service", () => ({ FileService: class FileService {} }));
vi.mock("@theia/editor/lib/browser", () => ({ EditorManager: class EditorManager {} }));
vi.mock("@theia/core/lib/browser/window/window-service", () => ({ WindowService: Symbol("WindowService") }));
vi.mock("@spexr/ui-kit/motion", () => ({ toggleDisclosure: () => undefined }));
vi.mock("./todo-view-contribution.js", () => ({ TODO_VIEW_ID: "spexr-todo" }));
vi.mock("./todo-markdown.js", () => ({
  isFoldable: () => true,
  todoBody: () => "body",
  renderBlock: () => "block",
  renderInline: () => "inline",
}));
vi.mock("./todo-add-form.js", () => ({ TodoAddForm: () => null }));
vi.mock("../views/panel-head.js", () => ({ PanelHead: () => null }));
vi.mock("../motion/swap-content.js", () => ({ SwapIcon: () => null, SwapText: () => null }));

import { SpexrTodoWidget } from "./todo-widget.js";

interface ButtonProps {
  className?: string;
  children?: React.ReactNode;
  onClick(): void;
}

function findMore(node: React.ReactNode): React.ReactElement<ButtonProps> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findMore(child as React.ReactNode);
      if (found) return found;
    }
    return undefined;
  }
  if (!React.isValidElement<ButtonProps>(node)) return undefined;
  if (node.props.className?.includes("spexr-todo__more")) return node;
  return findMore(node.props.children);
}

describe("CDR-0016 todo More/Less button", () => {
  it("renders aria-expanded equal to the open state and toggles the details on click", () => {
    const widget = Object.assign(Object.create(SpexrTodoWidget.prototype) as object, {
      expanded: new Set<string>(),
      sending: new Set<string>(),
      update: vi.fn(),
    });
    const file = { uri: { toString: () => "file:///w/TODO.md" } };
    const item = { line: 0, done: false, title: "t", details: "d" };
    const render = (): React.ReactElement =>
      (widget as unknown as { renderItem(f: unknown, i: unknown): React.ReactElement }).renderItem(file, item);
    const check = (open: boolean): React.ReactElement<ButtonProps> => {
      const tree = render();
      const html = renderToStaticMarkup(tree);
      const tag = html.match(/<button[^>]*spexr-todo__more[^>]*>[^<]*<\/button>/)?.[0];
      expect(tag).toContain(`aria-expanded="${open}"`);
      expect(tag).toContain(`>${open ? "Less" : "More"}<`);
      return findMore(tree)!;
    };

    check(false).props.onClick();
    check(true).props.onClick();
    check(false);
    expect(widget.update).toHaveBeenCalledTimes(2);
  });
});
