import * as React from "react";
import { injectable, inject, postConstruct } from "@theia/core/shared/inversify";
import { ReactWidget } from "@theia/core/lib/browser";
import { CommandService } from "@theia/core/lib/common/command";
import { MessageService } from "@theia/core/lib/common/message-service";
import { nls } from "@theia/core/lib/common/nls";
import type URI from "@theia/core/lib/common/uri";
import { WorkspaceService } from "@theia/workspace/lib/browser";
import { FileService } from "@theia/filesystem/lib/browser/file-service";
import { EditorManager } from "@theia/editor/lib/browser";
import { WindowService } from "@theia/core/lib/browser/window/window-service";
import { TODO_VIEW_ID } from "./todo-view-contribution.js";
import { appendTodo, parseTodo, toggleTodo, type TodoItem } from "./todo-list.js";
import { isFoldable, renderBlock, renderInline, todoBody } from "./todo-markdown.js";
import type { TodoHandoff } from "./todo-handoff.js";
import { TodoAddForm } from "./todo-add-form.js";
import { PanelHead } from "../views/panel-head.js";
import { SwapIcon, SwapText } from "../motion/swap-content.js";
import { toggleDisclosure } from "@spexr/ui-kit/motion";

/** The file the view reads, at the root of each workspace folder. */
const TODO_FILE = "TODO.md";

/** One workspace folder's TODO.md, as last read. */
interface TodoFile {
  readonly root: URI;
  readonly uri: URI;
  /** Undefined when the folder has no TODO.md. */
  readonly items: readonly TodoItem[] | undefined;
}

/**
 * The checklists in each workspace folder's TODO.md: open items first, done
 * ones folded away. An item can be ticked (only its own line is rewritten),
 * opened at its line, or handed to the agent with "Work on this". The view
 * follows the file, so the agent ticking an item shows up here too.
 */
@injectable()
export class SpexrTodoWidget extends ReactWidget {
  static readonly ID = TODO_VIEW_ID;

  @inject(WorkspaceService) private readonly workspace!: WorkspaceService;
  @inject(FileService) private readonly fileService!: FileService;
  @inject(EditorManager) private readonly editors!: EditorManager;
  @inject(CommandService) private readonly commands!: CommandService;
  @inject(MessageService) private readonly messages!: MessageService;
  @inject(WindowService) private readonly windowService!: WindowService;

  private files: readonly TodoFile[] = [];
  /** Item keys whose text is unfolded. */
  private readonly expanded = new Set<string>();
  /** Item keys being handed to the agent (the local model may take a while). */
  private readonly sending = new Set<string>();
  /** The Done toggle and its panel; the kit disclosure helper opens and closes the panel. */
  private doneToggle: HTMLButtonElement | null = null;
  private donePanel: HTMLDivElement | null = null;
  /** Index in `files` of the folder new items go to. */
  private target = 0;

  constructor() {
    super();
    this.id = SpexrTodoWidget.ID;
    this.title.label = nls.localize("spexr/todo/title", "TODO");
    this.title.caption = "The checklist in TODO.md";
    this.title.closable = true;
    this.title.iconClass = "codicon codicon-checklist";
    this.addClass("spexr-todo-widget");
  }

  @postConstruct()
  protected init(): void {
    this.toDispose.push(this.workspace.onWorkspaceChanged(() => void this.refresh()));
    this.toDispose.push(
      this.fileService.onDidFilesChange((event) => {
        const watched = this.workspace.tryGetRoots().map((r) => r.resource.resolve(TODO_FILE));
        if (watched.some((uri) => event.contains(uri))) void this.refresh();
      }),
    );
    void this.refresh();
  }

  private async refresh(): Promise<void> {
    const roots = this.workspace.tryGetRoots().map((r) => r.resource);
    this.files = await Promise.all(
      roots.map(async (root) => {
        const uri = root.resolve(TODO_FILE);
        try {
          const content = await this.fileService.read(uri);
          return { root, uri, items: parseTodo(content.value) };
        } catch {
          return { root, uri, items: undefined };
        }
      }),
    );
    this.update();
  }

  private key(file: TodoFile, item: TodoItem): string {
    return `${file.uri.toString()}#${item.line}`;
  }

  private async toggle(file: TodoFile, item: TodoItem): Promise<void> {
    try {
      const current = await this.fileService.read(file.uri);
      const next = toggleTodo(current.value, item);
      if (next === undefined) {
        this.messages.warn(`${TODO_FILE} changed since it was shown here; the list is reloaded.`);
      } else {
        await this.fileService.write(file.uri, next);
      }
    } catch (err) {
      this.messages.error(`Could not update ${TODO_FILE}: ${err instanceof Error ? err.message : String(err)}`);
    }
    await this.refresh();
  }

  /** Appends `text` as an open item to the chosen folder's TODO.md, creating the file if it is missing. Resolves true when written. */
  private async add(text: string): Promise<boolean> {
    const file = this.files[Math.min(this.target, this.files.length - 1)];
    if (!file) return false;
    let added = false;
    try {
      const exists = file.items !== undefined;
      const current = exists ? (await this.fileService.read(file.uri)).value : "";
      const next = appendTodo(current, text);
      if (next === undefined) return false;
      if (exists) await this.fileService.write(file.uri, next);
      else await this.fileService.create(file.uri, next);
      added = true;
    } catch (err) {
      this.messages.error(`Could not update ${TODO_FILE}: ${err instanceof Error ? err.message : String(err)}`);
    }
    await this.refresh();
    return added;
  }

  private open(file: TodoFile, item: TodoItem): void {
    const position = { line: item.line, character: 0 };
    void this.editors.open(file.uri, { selection: { start: position, end: position } });
  }

  private async workOn(file: TodoFile, item: TodoItem): Promise<void> {
    const key = this.key(file, item);
    if (this.sending.has(key)) return;
    this.sending.add(key);
    this.update();
    const handoff: TodoHandoff = {
      path: file.root.relative(file.uri)?.toString() ?? TODO_FILE,
      line: item.line,
      title: item.title,
      details: item.details,
    };
    try {
      await this.commands.executeCommand("spexr.todo.workOn", file.root.toString(), handoff);
    } finally {
      this.sending.delete(key);
      this.update();
    }
  }

  /** A click on a rendered link opens it in the browser, never in this window. */
  private openLink(e: React.MouseEvent): void {
    const a = (e.target as HTMLElement).closest("a[href]");
    if (!a) return;
    e.preventDefault();
    this.windowService.openNewWindow(a.getAttribute("href")!, { external: true });
  }

  private toggleDetails(key: string): void {
    if (this.expanded.has(key)) this.expanded.delete(key);
    else this.expanded.add(key);
    this.update();
  }

  protected render(): React.ReactNode {
    const title = nls.localize("spexr/todo/title", "TODO");
    const eyebrow = nls.localize("spexr/todo/eyebrow", "Project · TODO");
    const head = <PanelHead eyebrow={eyebrow} mark="todo" />;
    if (this.files.length === 0) {
      return (
        <section className="spexr-todo" aria-label={title}>
          {head}
          <div className="spexr-panel-body">
            <p className="spexr-todo__empty">Open a workspace to see its TODO.md.</p>
          </div>
        </section>
      );
    }
    const multiRoot = this.files.length > 1;
    const done = this.files.reduce((n, f) => n + (f.items?.filter((i) => i.done).length ?? 0), 0);
    const doneId = `${this.id}-done`;
    return (
      <section className="spexr-todo" aria-label={title}>
        {head}
        <div className="spexr-panel-body">
          <TodoAddForm
            folders={this.files.map((f) => f.root.path.base)}
            target={Math.min(this.target, this.files.length - 1)}
            onTarget={(i) => {
              this.target = i;
              this.update();
            }}
            onAdd={(text) => this.add(text)}
          />
          {this.files.map((file) => (
            <div key={file.uri.toString()} className="spexr-todo__file">
              {multiRoot && <h3 className="spexr-todo__folder">{file.root.path.base}</h3>}
              {file.items === undefined ? (
                <p className="spexr-todo__empty">No {TODO_FILE} in this folder.</p>
              ) : file.items.every((i) => i.done) ? (
                <p className="spexr-todo__empty">Nothing left to do.</p>
              ) : (
                <ul className="spexr-todo__list" role="list">
                  {file.items.filter((i) => !i.done).map((item) => this.renderItem(file, item))}
                </ul>
              )}
            </div>
          ))}
          {done > 0 && (
            <div className="spexr-todo__done">
              <button
                type="button"
                ref={(el) => {
                  this.doneToggle = el;
                  // The kit helper owns aria-expanded from here on; this only states the closed start.
                  if (el && !el.hasAttribute("aria-expanded")) el.setAttribute("aria-expanded", "false");
                }}
                className="sl-disclosure spexr-todo__done-toggle"
                aria-controls={doneId}
                onClick={() => {
                  if (this.doneToggle && this.donePanel) void toggleDisclosure(this.doneToggle, this.donePanel);
                }}
              >
                Done (<SwapText value={done} />)
              </button>
              {/* Mounted while folded; React sets hidden only on mount, the kit helper toggles it after. */}
              <div
                id={doneId}
                ref={(el) => {
                  this.donePanel = el;
                }}
                className="spexr-todo__done-panel"
                hidden
              >
                {this.files.map((file) => (
                  <ul key={file.uri.toString()} className="spexr-todo__list" role="list">
                    {file.items?.filter((i) => i.done).map((item) => this.renderItem(file, item))}
                  </ul>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>
    );
  }

  private renderItem(file: TodoFile, item: TodoItem): React.ReactElement {
    const key = this.key(file, item);
    const open = this.expanded.has(key);
    const body = todoBody(item);
    const foldable = isFoldable(item);
    const sending = this.sending.has(key);
    return (
      <li key={key} className={`spexr-todo__item${item.done ? " spexr-todo__item--done" : ""}`}>
        <label className="sl-check spexr-todo__check">
          <input
            type="checkbox"
            className="sl-check__input"
            checked={item.done}
            aria-label={item.done ? "Mark as not done" : "Mark as done"}
            onChange={() => void this.toggle(file, item)}
          />
          <span className="sl-check__box" aria-hidden="true" />
        </label>
        <div className="spexr-todo__body">
          <div
            className={`spexr-todo__text${foldable && !open ? " spexr-todo__text--folded" : ""}`}
            onClick={(e) => this.openLink(e)}
            dangerouslySetInnerHTML={{ __html: open ? renderBlock(body) : renderInline(body) }}
          />
          <div className="spexr-todo__actions">
            {foldable && (
              // The line-clamp "More" toggle is not a kit disclosure: React keeps writing its expanded state.
              <button type="button" className="sl-disclosure spexr-todo__more" {...{ "aria-expanded": open }} onClick={() => this.toggleDetails(key)}>
                {open ? "Less" : "More"}
              </button>
            )}
            <button type="button" className="sl-btn sl-btn--ghost sl-btn--sm spexr-todo__open" title="Open TODO.md at this item" onClick={() => this.open(file, item)}>
              Open
            </button>
          </div>
        </div>
        {!item.done && (
          <button
            className="sl-btn sl-btn--ghost sl-btn--sm spexr-todo__work"
            disabled={sending}
            title="Hand this item to the agent; the local model picks the expert best suited to it"
            onClick={() => void this.workOn(file, item)}
          >
            <SwapIcon icon={`codicon ${sending ? "codicon-loading codicon-modifier-spin" : "codicon-sparkle"}`} />
            {sending ? "Sending…" : "Work on this"}
          </button>
        )}
      </li>
    );
  }
}
