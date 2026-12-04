import * as React from "@theia/core/shared/react";
import { inject, injectable, postConstruct } from "@theia/core/shared/inversify";
import { ReactWidget } from "@theia/core/lib/browser/widgets/react-widget";
import type { Message } from "@theia/core/shared/@lumino/messaging";
import URI from "@theia/core/lib/common/uri";
import { WorkspaceService } from "@theia/workspace/lib/browser";
import { FileService } from "@theia/filesystem/lib/browser/file-service";
import { FileDialogService } from "@theia/filesystem/lib/browser/file-dialog";
import { PreferenceService } from "@theia/core/lib/common/preferences/preference-service";
import { QuickInputService } from "@theia/core/lib/browser";
import { WindowService } from "@theia/core/lib/browser/window/window-service";
import type {
  AgentSummary,
  AgentTile,
  ClaudeConfigDir,
  FollowEvent,
  SessionLink,
  SpexrDarkfactoryService,
} from "../../common/darkfactory-protocol.js";
import {
  MAX_PROJECT_NAME_CHARS,
  MAX_SESSION_NAME_CHARS,
} from "../../common/darkfactory-protocol.js";
import { SpexrDarkfactoryServiceProxy } from "./darkfactory-service-proxy.js";
import { SpexrDarkfactoryClientDispatcher } from "./darkfactory-client.js";
import { SpexrDarkfactoryTerminalManager } from "./darkfactory-terminal-manager.js";
import {
  SpexrScheduleServiceProxy,
  SpexrScheduleClientDispatcher,
} from "./schedule/schedule-client.js";
import {
  adoptedSession,
  closesDestructively,
  currentTaskCard,
  currentTaskCards,
  syncLaunchedTasks,
  taskCardsToMount,
} from "./schedule/schedule-wall.js";
import type {
  ScheduleSnapshot,
  SpexrScheduleService,
} from "../../common/schedule/schedule-protocol.js";
import type { Schedule, ValidationProblem } from "../../common/schedule/schedule-types.js";
import { ScheduleSidebar } from "./schedule/schedule-sidebar.js";
import { readSidebarPrefs, writeSidebarPrefs } from "./schedule/sidebar-prefs.js";
import { SpexrProjectTerminalService } from "../terminal/project-terminal-service.js";
import { SpexrProjectSwitchService } from "../project/spexr-project-switch-service.js";
import { parseLaunchProfiles } from "../../common/claude-launch-profiles.js";
import { SPEXR_CLAUDE_LAUNCH_PROFILES_PREFERENCE } from "../preferences/spexr-preferences.js";
import { normalizeProjectPath } from "../project/project-switch-targets.js";
import {
  sortTiles,
  groupTiles,
  summaryTargets,
  launchTargets,
  defaultSessionName,
  groupKey,
  projectLabel,
} from "./darkfactory-format.js";
import type { TileGroup } from "./darkfactory-format.js";
import {
  AgentTileCard,
  AgentCondensedRow,
  AgentPinnedCard,
  AgentGroupHeader,
  TrashSectionHeader,
  NewSessionLauncher,
  LaunchedSessionCard,
  type TileMatch,
} from "./agent-tile.js";
import { EXPIRING_WINDOW_MS, expiringTiles } from "./cache-freshness.js";
import { keepPinnedTiles } from "./pinned-tiles.js";
import {
  resolveForks,
  resolveSuccessors,
  retargetPins,
  type PendingFork,
} from "./fork-adoption.js";
import { readPins, writePins, type StoredPin } from "./pinned-store.js";
import {
  applyLinks,
  closeBrowser,
  CLOSED_BROWSER,
  navigateBrowser,
  openBrowser,
  type CardBrowserState,
} from "./card-browser.js";
import type { CardBrowserProps } from "./card-browser-pane.js";
import { routeWheel, wheelDeltaPx } from "./wheel-routing.js";
import { mosaicColumns, readWallLayout, writeWallLayout, type WallLayout } from "./wall-layout.js";
import { shouldRefresh, type SummaryState } from "./summary-refresh.js";
import { SessionSearchState } from "./session-search.js";
import { addTrashed, partitionTrashed, readTrashed, removeTrashed, writeTrashed } from "./trash.js";
import type { HarnessId } from "../../common/harness/harness-types.js";
import { DARKFACTORY_VIEW_ID } from "./darkfactory-view-id.js";
import { AGENTS_TAB_ICON, agentsTabLabel } from "./agents-tab-title.js";
import { Backdrop } from "../backdrop/backdrop.js";
import { WorkingHold } from "./working-hold.js";

/** Why a scheduled run is refused in Restricted Mode. */
const SCHEDULE_UNTRUSTED = "Trust this workspace to run scheduled tasks.";

/** How many top-priority sessions render as full cards; the rest are condensed rows. */
const CARD_LIMIT = 10;

/**
 * How many project groups render their sessions as full cards. Past this the
 * remaining projects are still listed, but condensed — the card budget is spent
 * per project rather than globally, so a project is never split between the grid
 * and the tail.
 */
const GROUP_CARD_LIMIT = 4;

/**
 * How many top sessions get an AI summary, before the per-group heads are added
 * (see {@link summaryTargets}). Each summary is a ~13s local-model inference (in a
 * separate worker process), so keep this small.
 */
const SUMMARY_EAGER = 5;

/** Cap the pinned follow buffer so a long-running session cannot grow it without bound. */
const FOLLOW_BUFFER = 400;

const EMPTY_SUMMARY: AgentSummary = { now: "", overview: "" };

/** A copy of the tile carrying `name`, with a blank name dropping the field entirely. */
function renamedTile(tile: AgentTile, name: string): AgentTile {
  const { customName: _dropped, ...rest } = tile;
  const trimmed = name.trim();
  return trimmed ? { ...rest, customName: trimmed } : rest;
}

/** The same, for the name of the tile's project. */
function projectRenamedTile(tile: AgentTile, name: string): AgentTile {
  const { projectCustomName: _dropped, ...rest } = tile;
  const trimmed = name.trim();
  return trimmed ? { ...rest, projectCustomName: trimmed } : rest;
}

/** Machine-wide monitoring wall of every agent session (Claude Code, opencode). */
@injectable()
export class SpexrDarkfactoryWidget extends ReactWidget {
  static readonly ID = DARKFACTORY_VIEW_ID;

  @inject(SpexrDarkfactoryServiceProxy) private readonly service!: SpexrDarkfactoryService;
  @inject(SpexrDarkfactoryClientDispatcher)
  private readonly client!: SpexrDarkfactoryClientDispatcher;
  @inject(SpexrDarkfactoryTerminalManager)
  private readonly terminals!: SpexrDarkfactoryTerminalManager;
  @inject(SpexrScheduleServiceProxy) private readonly schedules!: SpexrScheduleService;
  @inject(SpexrScheduleClientDispatcher)
  private readonly scheduleClient!: SpexrScheduleClientDispatcher;
  @inject(SpexrProjectTerminalService)
  private readonly projectTerminals!: SpexrProjectTerminalService;
  @inject(SpexrProjectSwitchService) private readonly projectSwitch!: SpexrProjectSwitchService;
  @inject(WorkspaceService) private readonly workspace!: WorkspaceService;
  @inject(FileService) private readonly files!: FileService;
  @inject(FileDialogService) private readonly fileDialog!: FileDialogService;
  @inject(PreferenceService) private readonly preferences!: PreferenceService;
  @inject(QuickInputService) private readonly quickInput!: QuickInputService;
  @inject(WindowService) private readonly windowService!: WindowService;

  private tiles: AgentTile[] = [];
  /** Softens cards leaving "working" (see WorkingHold); fed every scan. */
  private readonly workingHold = new WorkingHold();
  /** The last scan as received, re-shown when a hold runs out. */
  private lastScanned: AgentTile[] = [];
  private holdTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * The wall's query state. Filtering never touches the cards that own
   * terminals, so a search cannot detach a running session.
   */
  private readonly search = new SessionSearchState(() => this.update());

  /** Session-index crawl progress while it is incomplete; undefined when done. */
  private indexProgress: { done: number; total: number } | undefined;
  /** False until the first tile snapshot lands — the wall shows a loading state until then. */
  private loaded = false;
  /** True while a user-triggered rescan is in flight; drives the header button's spinner. */
  private refreshing = false;
  /** sessionId → AI summary state, filled asynchronously and refreshed for live sessions. */
  private readonly summaries = new Map<string, SummaryState>();
  /** Sessions awaiting a summary; drained one inference at a time by {@link drainSummaries}. */
  private readonly summaryQueue: string[] = [];
  private summaryRunning = false;

  /**
   * Groups whose open/shut state the user flipped, by {@link groupKey}. Groups
   * start open, except Scratch, which starts shut; not persisted.
   */
  private readonly collapsedGroups = new Set<string>();

  /**
   * Sessions the user has set aside, oldest first — remembered across windows.
   * Kept as a list because that order is what the cap evicts by; {@link trashedIds}
   * is the membership test the render path uses.
   */
  private trash: string[] = readTrashed(window.localStorage);
  /** The trash starts shut: it exists to stop showing these sessions. */
  private trashCollapsed = true;

  /**
   * Sessions lifted into expanded cards, newest first — several can be open at
   * once, each keeping its own terminal alive. The embedded terminal is not held
   * here: the manager owns one per session and {@link SpexrDarkfactoryTerminalManager.live}
   * is the single source of truth for whether a card has one.
   */
  private pinned: string[] = [];
  /** Per-pinned-session read-only follow buffer, for the cards with no terminal. */
  private readonly pinnedEvents = new Map<string, FollowEvent[]>();

  /**
   * Card key (session id, or a launched card's placeholder) → its browser
   * (spec 0016). Kept for the window's life, so a card closed and pinned again
   * reopens on the page it showed; moved with a launched card when adopted.
   */
  private readonly browsers = new Map<string, CardBrowserState>();
  /** Session id → the links its transcript produced, newest first. */
  private readonly sessionLinks = new Map<string, SessionLink[]>();

  /** Cards forked in place, waiting for the scan to name the fork's session. */
  private forks: PendingFork[] = [];

  /**
   * Pins read back after a window reload, reopened once the first scan has
   * landed: the backend can only follow a session it has scanned.
   */
  private pendingRestore: StoredPin[] | undefined;
  /** A session asked to be opened (the Sessions part) before the wall had its tile: opened when the scan brings it. */
  private pendingOpen: string | undefined;

  /**
   * Sessions started from the launcher, still keyed by a placeholder: a new
   * session has no id until its harness writes a transcript. `knownBefore` is
   * what the wall knew at launch, which is how `matchLaunchedSession`
   * recognises the session once it appears. A task card also carries the
   * session its task runs, once known, and adopts only that one
   * ({@link adoptedSession}), and the run it was mounted for.
   */
  private launched: {
    key: string;
    runId?: string;
    projectPath: string;
    projectName: string;
    harness: HarnessId;
    knownBefore: ReadonlySet<string>;
    sessionId?: string;
  }[] = [];
  private launchCounter = 0;

  /** Latest snapshot pushed by the backend; empty until the first one lands. */
  private scheduleSnapshot: ScheduleSnapshot = { schedules: [], runs: {} };
  /** Task card keys already mounted this window, so a snapshot never mounts a terminal twice. */
  private readonly mountedTasks = new Set<string>();

  /** When the wheel last scrolled the wall, anchoring {@link routeWheel}'s gesture window. */
  private lastWallWheelAt = 0;

  /**
   * Claude accounts a new session can start under. Re-read on every manual
   * refresh, because the backend rediscovers them per call: an account dir added
   * while this window was open would otherwise never reach the launcher.
   */
  private configs: ClaudeConfigDir[] = [];

  /**
   * Recent workspace roots, as filesystem paths. They are what lets the launcher
   * start a session in a project that has none running — the wall alone can only
   * offer projects an agent is already working in.
   */
  private recentProjects: string[] = [];

  /**
   * True while the wall is narrowed to the sessions whose prompt cache is about
   * to expire. Deliberately not persisted: it answers "which ones do I resume in
   * the next few minutes", a question that has gone stale by the next window.
   */
  private expiringOnly = false;

  /**
   * How the cards holding a live terminal are arranged; remembered across
   * windows. Named `wallLayout` because Lumino's `Widget.layout` is taken.
   */
  private wallLayout: WallLayout = readWallLayout(window.localStorage);

  /** The plant-schedule pane's open state and width; remembered per window. */
  private sidebar = readSidebarPrefs(window.localStorage);

  /**
   * The mosaic container, measured to decide how many columns fit. Its own width
   * is the honest one — the widget's node carries the wall's padding, and the
   * scrollbar takes a few more pixels.
   */
  private activeHost: HTMLDivElement | null = null;
  /** The wall column: it scrolls on its own so the plant schedule beside it stays put. */
  private wallScroller: HTMLDivElement | null = null;
  /** Watches {@link activeHost}; created on first attach, moved with the element. */
  private activeObserver?: ResizeObserver;
  /** Last measured width of {@link activeHost}; 0 until the wall is laid out. */
  private activeWidth = 0;

  @postConstruct()
  protected init(): void {
    this.id = SpexrDarkfactoryWidget.ID;
    this.title.label = agentsTabLabel();
    this.title.caption = "All agent sessions at work";
    this.title.closable = true;
    this.title.iconClass = AGENTS_TAB_ICON;
    this.addClass("spexr-darkfactory");
    // Focusable from script, not a tab stop: activating the tab moves the
    // focus into the wall (onActivateRequest), so the shell's focus tracker
    // sees it, its island is lit, and the keyboard lands on the wall.
    this.node.tabIndex = -1;
    // Capture phase: an embedded terminal's own wheel listener would otherwise
    // consume the event before the wall ever sees it.
    this.node.addEventListener("wheel", this.onWheel, { capture: true, passive: false });
    this.toDispose.push({
      dispose: () => this.node.removeEventListener("wheel", this.onWheel, { capture: true }),
    });
    // The column count follows the wall's width: a narrowed window drops a column
    // rather than squeezing the terminals below what they need to be readable.
    this.activeObserver = new ResizeObserver(() => this.onActiveResize());
    this.toDispose.push({ dispose: () => this.activeObserver?.disconnect() });
    this.toDispose.push({ dispose: () => clearTimeout(this.holdTimer) });
    this.toDispose.push(this.client.onTilesChanged$((tiles) => this.setTiles(tiles)));
    this.toDispose.push(
      this.client.onFollowChunk$(({ sessionId, events }) => {
        const buffered = this.pinnedEvents.get(sessionId);
        if (!buffered) return;
        this.pinnedEvents.set(sessionId, [...buffered, ...events].slice(-FOLLOW_BUFFER));
        this.update();
      }),
    );
    this.toDispose.push(
      this.client.onSessionIndexProgress$(({ done, total }) => {
        this.indexProgress = done >= total ? undefined : { done, total };
        this.update();
      }),
    );
    this.toDispose.push({ dispose: () => this.stopAllFollows() });
    this.toDispose.push(this.scheduleClient.onSnapshot$((s) => this.onScheduleSnapshot(s)));
    void this.schedules
      .snapshot()
      .then((s) => this.onScheduleSnapshot(s))
      .catch(() => undefined);
    this.restorePins();
    // ReactWidget renders only on update() — paint the loading state now, before
    // the first tiles land (without this the widget body stays blank until then).
    this.update();
    void this.loadRecentProjects();
    void this.loadConfigs();
    this.refresh().catch(() => {
      // Scan failed — stop the spinner and fall through to the empty state.
      this.loaded = true;
      this.update();
    });
  }

  /**
   * Takes the focus when the shell activates the wall (its tab is selected,
   * or a command reveals it with activation). Without it the shell warned that
   * the widget did not accept focus, the focus tracker never fired, and the
   * lit island stayed on the pane that had the focus before.
   */
  protected override onActivateRequest(msg: Message): void {
    super.onActivateRequest(msg);
    // The wall keeps its own scroll position: focusing must not scroll it.
    this.node.focus({ preventScroll: true });
  }

  /**
   * Lift a session into an expanded card (toggles off if already expanded). A
   * resumable (idle, own config dir) session opens an interactive terminal in the
   * card; a live-elsewhere session opens a read-only follow with a Fork & continue
   * action. planFocus decides. Cards stack newest first, and opening one leaves
   * every other card, and its session, exactly as it was.
   */
  private pin(tile: AgentTile): void {
    if (this.pinned.includes(tile.sessionId)) {
      this.unpin(tile.sessionId);
      return;
    }
    this.pinned = [tile.sessionId, ...this.pinned];
    this.pinnedEvents.set(tile.sessionId, []);
    this.update();
    void this.openPinned(tile)
      .catch(() => {
        /* ignore */
      })
      .then(() => this.savePins());
  }

  /**
   * Open a session as an expanded card, as a click on its tile does; nothing
   * when its card is already open. A session the wall has no tile for yet is
   * opened when the next scan brings it.
   */
  openSession(sessionId: string, waitForScan = true): void {
    const tile = this.tiles.find((t) => t.sessionId === sessionId);
    if (!tile) {
      // Kept for one scan only: a session the next scan does not bring is not coming.
      this.pendingOpen = waitForScan ? sessionId : undefined;
      return;
    }
    this.pendingOpen = undefined;
    if (!this.pinned.includes(sessionId)) this.pin(tile);
  }

  private async openPinned(tile: AgentTile): Promise<void> {
    // A terminal we already opened for this session is the session: re-attach it
    // rather than planning again. planFocus would answer "readonly-follow",
    // because that very terminal is what makes the session look live.
    if (this.terminals.live(tile.sessionId)) {
      this.update();
      return;
    }
    const plan = await this.service.planFocus(tile.sessionId);
    if (!this.pinned.includes(tile.sessionId)) return; // card closed while awaiting
    if (plan.kind === "resume-terminal") {
      await this.terminals.openEmbedded(plan.sessionId, plan.projectPath, plan.configDir, false);
      this.update();
    } else {
      await this.service.startFollow(tile.sessionId).catch(() => {
        /* ignore */
      });
    }
  }

  /**
   * What to call `projectPath` right now: the name the user gave it, read from
   * the tiles rather than from what was true when a card was created, so a
   * rename reaches a placeholder card that no scan has replaced yet.
   */
  private projectNameAt(projectPath: string, fallback: string): string {
    const path = normalizeProjectPath(projectPath);
    const tile = this.tiles.find((t) => normalizeProjectPath(t.projectPath) === path);
    return tile ? projectLabel(tile) : fallback;
  }

  /**
   * Open a plain shell in the bottom panel, at the session's project directory —
   * for the work around the agent (a build, a git command) that wants a terminal
   * of its own rather than the one the agent is typing into.
   */
  private openProjectTerminal(projectPath: string, projectName: string): void {
    void this.projectTerminals.openAt(projectPath, projectName).catch(() => {
      /* ignore */
    });
  }

  /** Fork a live session into a writable terminal embedded in the pinned card. */
  private forkTakeover(tile: AgentTile): void {
    // The fork writes a new session; remember what existed so the scan that
    // first shows it can move this card onto it (see adoptForks).
    this.forks = [
      ...this.forks.filter((f) => f.fromId !== tile.sessionId),
      {
        fromId: tile.sessionId,
        projectPath: tile.projectPath,
        knownBefore: new Set(this.tiles.map((t) => t.sessionId)),
      },
    ];
    void (async () => {
      const plan = await this.service.planFocus(tile.sessionId);
      await this.terminals.openEmbedded(plan.sessionId, plan.projectPath, plan.configDir, true);
      this.stopFollow(tile.sessionId);
      this.savePins();
      this.update();
    })().catch(() => {
      /* ignore */
    });
  }

  /**
   * Keep a wheel gesture on the wall once it has started there, even after a
   * terminal has slid under the pointer. The wall column is the scroller, so
   * taking the event over means scrolling it by hand — the browser would
   * otherwise scroll the terminal's viewport, the nearest scrollable ancestor of
   * the event's target.
   */
  private readonly onWheel = (event: WheelEvent): void => {
    const target = event.target;
    const overTerminal = target instanceof Element && target.closest(".spexr-df-termhost") !== null;
    const now = Date.now();
    if (routeWheel({ overTerminal, msSinceWallWheel: now - this.lastWallWheelAt }) === "terminal")
      return;
    this.lastWallWheelAt = now;
    if (!overTerminal) return; // the browser already scrolls the wall itself
    event.preventDefault();
    event.stopPropagation();
    const scroller = this.wallScroller;
    if (scroller)
      scroller.scrollTop += wheelDeltaPx(event.deltaY, event.deltaMode, scroller.clientHeight);
  };

  /** Cards that own a terminal — the ones the mosaic has to fit side by side. */
  private activeTerminalCount(): number {
    return this.launched.length + this.pinned.length;
  }

  /** Columns for the current width and number of running terminals. */
  private mosaicColumnCount(): number {
    return mosaicColumns(this.activeWidth, this.activeTerminalCount());
  }

  /**
   * Follow the container React just mounted (or dropped). Observing the element
   * itself, rather than the widget's node, also delivers the first measurement:
   * a ResizeObserver reports the size as soon as it starts observing.
   */
  private readonly setActiveHost = (element: HTMLDivElement | null): void => {
    if (this.activeHost === element) return;
    if (this.activeHost) this.activeObserver?.unobserve(this.activeHost);
    this.activeHost = element;
    if (element) this.activeObserver?.observe(element);
  };

  /**
   * Re-measure on resize, and re-render only when the column count actually
   * changes — a drag of the window edge fires this continuously, and every
   * render is a React reconciliation over cards hosting live terminals.
   */
  private readonly onActiveResize = (): void => {
    const width = this.activeHost?.clientWidth ?? 0;
    if (width === this.activeWidth) return;
    const before = this.mosaicColumnCount();
    this.activeWidth = width;
    if (this.mosaicColumnCount() !== before) this.update();
  };

  /** Switch how the active terminal cards are arranged, and remember the choice. */
  private setLayout(layout: WallLayout): void {
    if (layout === this.wallLayout) return;
    this.wallLayout = layout;
    writeWallLayout(window.localStorage, layout);
    this.update();
  }

  /**
   * Fill {@link recentProjects} from Theia's recent workspaces. Multi-root
   * `.theia-workspace` files are dropped — they are not a directory an agent can
   * run in — and so is any root that has since been moved or deleted, because
   * offering it would start a session in a cwd that no longer exists.
   */
  private async loadRecentProjects(): Promise<void> {
    const uris = await this.workspace.recentWorkspaces().catch((): string[] => []);
    const folders = uris
      .map((uri) => new URI(uri))
      .filter((uri) => !uri.path.base.endsWith(".theia-workspace"));
    const checked = await Promise.all(
      folders.map(async (uri) =>
        (await this.files.exists(uri).catch(() => false)) ? uri.path.toString() : undefined,
      ),
    );
    this.recentProjects = checked.filter((path): path is string => path !== undefined);
    this.update();
  }

  /**
   * Ask for a folder to start in, for a project neither on the wall nor in the
   * recents. No `folder` argument: the dialog then opens on the user's working
   * directory, which is the right root for a window with no workspace loaded —
   * exactly the case this exists for.
   */
  private async browseForProject(): Promise<string | undefined> {
    const chosen = await this.fileDialog
      .showOpenDialog({
        title: "Start a session in…",
        openLabel: "Select project",
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
      })
      .catch(() => undefined);
    return chosen ? normalizeProjectPath(chosen.path.toString()) : undefined;
  }

  /**
   * Start a fresh session and lift it into a card of its own, at the head of the
   * stack. `configDir` is the Claude account it runs under — empty for opencode,
   * which has none, and for a single-account machine.
   */
  private startNewSession(raw: string, harness: HarnessId, configDir: string): void {
    // Normalized before it reaches the harness: Claude derives the name of its
    // own `projects/` directory from the cwd, so a trailing slash would give the
    // session a transcript path the scan never matches, and the placeholder card
    // would never be swapped for the real one.
    const projectPath = normalizeProjectPath(raw);
    if (!projectPath) return;
    const key = `spexr-new-${(this.launchCounter += 1)}`;
    const known = new Set(this.tiles.map((t) => t.sessionId));
    const named = this.tiles.find((t) => normalizeProjectPath(t.projectPath) === projectPath);
    this.launched = [
      ...this.launched,
      {
        key,
        projectPath,
        projectName:
          named?.projectName ?? projectPath.split("/").filter(Boolean).pop() ?? projectPath,
        harness,
        knownBefore: known,
      },
    ];
    this.update();
    void this.terminals
      .openNew(key, harness, projectPath, configDir)
      .then(() => this.update())
      .catch(() => {
        /* ignore */
      });
  }

  /** The browser props a card with this key renders; `sessionId` is absent on a launched card. */
  private browserProps(key: string, sessionId: string | undefined): CardBrowserProps {
    return {
      cardKey: key,
      state: this.browsers.get(key) ?? CLOSED_BROWSER,
      links: (sessionId && this.sessionLinks.get(sessionId)) || [],
      onToggle: () => this.toggleBrowser(key, sessionId),
      onNavigate: (url, how) => this.navigateCardBrowser(key, url, how),
      onOpenExternal: (url) => this.windowService.openNewWindow(url, { external: true }),
    };
  }

  private toggleBrowser(key: string, sessionId: string | undefined): void {
    const current = this.browsers.get(key) ?? CLOSED_BROWSER;
    if (current.open) {
      this.browsers.set(key, closeBrowser(current));
    } else {
      this.browsers.set(
        key,
        openBrowser(current, (sessionId && this.sessionLinks.get(sessionId)) || []),
      );
      if (sessionId) void this.refreshLinks(sessionId);
    }
    this.update();
  }

  private navigateCardBrowser(key: string, url: string, how: "typed" | "picked"): void {
    this.browsers.set(key, navigateBrowser(this.browsers.get(key) ?? CLOSED_BROWSER, url, how));
    this.update();
  }

  /**
   * Show a URL in a card's browser, opening it if needed. Returns false when no
   * card has that key, so the caller can fall back to the system browser.
   */
  openInCardBrowser(key: string, url: string): boolean {
    if (!this.pinned.includes(key) && !this.launched.some((l) => l.key === key)) return false;
    this.navigateCardBrowser(key, url, "typed");
    return true;
  }

  private async refreshLinks(sessionId: string): Promise<void> {
    let links: SessionLink[];
    try {
      links = await this.service.listSessionLinks(sessionId);
    } catch {
      return; // keep what we had
    }
    this.sessionLinks.set(sessionId, links);
    const current = this.browsers.get(sessionId);
    if (current) this.browsers.set(sessionId, applyLinks(current, links));
    this.update();
  }

  /**
   * A running task is a launched card: attach to its backend terminal and let
   * the scan adopt it like any session started here. Each terminal is mounted
   * once per window.
   */
  private onScheduleSnapshot(snapshot: ScheduleSnapshot): void {
    this.scheduleSnapshot = snapshot;
    this.syncTaskCards(snapshot);
    const mounted = new Set<string>([
      ...this.mountedTasks,
      ...this.pinned,
      ...this.launched.map((l) => l.key),
    ]);
    for (const card of taskCardsToMount(snapshot, mounted)) {
      this.mountedTasks.add(card.key);
      void this.terminals
        .reattach(
          card.key,
          { terminalId: card.terminalId, processId: card.processId },
          card.workspace,
        )
        .then((term) => {
          if (!term) {
            // The process ended, or someone else's, between the snapshot and the
            // attach — let a later snapshot try again rather than leaving this
            // card permanently unmountable.
            this.mountedTasks.delete(card.key);
            return;
          }
          // A later snapshot may already have superseded this terminal (a retry,
          // a new run). Free the key so a fresher snapshot can still mount it.
          if (!currentTaskCard(currentTaskCards(this.scheduleSnapshot), card.key, card.runId)) {
            this.mountedTasks.delete(card.key);
            return;
          }
          const known = new Set(
            this.tiles.map((t) => t.sessionId).filter((id) => id !== card.sessionId),
          );
          this.launched = [
            ...this.launched,
            {
              key: card.key,
              runId: card.runId,
              projectPath: card.workspace,
              projectName: card.workspace.split("/").filter(Boolean).pop() ?? card.workspace,
              harness: card.harness,
              knownBefore: known,
              ...(card.sessionId ? { sessionId: card.sessionId } : {}),
            },
          ];
          this.update();
        })
        .catch(() => {
          this.mountedTasks.delete(card.key);
        });
    }
    this.update();
  }

  /**
   * Keep launched task cards in step with the runs: a card learns its task's
   * session id once the engine has it, and stays while its terminal is part
   * of the run it was mounted for, whatever the task or run status (Abort
   * leaves sessions open). One no longer part of it (a retry, a new run, a
   * deleted schedule) is dropped — detached, never disposed — and its key is
   * freed, unlike a user close, so a fresher snapshot can mount it again if a
   * stale one dropped it.
   */
  private syncTaskCards(snapshot: ScheduleSnapshot): void {
    const { kept, dropped } = syncLaunchedTasks(
      this.launched,
      this.mountedTasks,
      currentTaskCards(snapshot),
    );
    for (const key of dropped) {
      this.browsers.delete(key);
      this.mountedTasks.delete(key);
    }
    this.launched = kept;
  }

  private refreshSchedules(): void {
    void this.schedules
      .snapshot()
      .then((s) => this.onScheduleSnapshot(s))
      .catch(() => undefined);
  }

  /**
   * Resolve every task's launch here, where the preferences are, then hand
   * the run to the backend. Returns the problems that refused the run (empty
   * on success) so the sidebar can show a backend-only refusal — a task with
   * no usable launch command, or a run already in progress — the same way it
   * shows a client-side one.
   */
  private async runSchedule(schedule: Schedule): Promise<ValidationProblem[]> {
    // The backend launches the tasks unattended and cannot ask Theia about trust: this is the one entry, so it asks here.
    if (!(await this.terminals.trusted())) return [{ field: "run", message: SCHEDULE_UNTRUSTED }];
    const launches = Object.fromEntries(
      schedule.tasks.map((t) => [
        t.id,
        this.terminals.resolveLaunch(t.harness, t.configDir ?? "", t.project),
      ]),
    );
    const problems = await this.schedules.run(schedule.id, launches);
    this.refreshSchedules();
    return problems;
  }

  /**
   * Retry a task with its launch resolved again here (R22): the preferences
   * or the active profile may have changed since Run.
   */
  private async retryTask(scheduleId: string, taskId: string): Promise<ValidationProblem[]> {
    const task = this.scheduleSnapshot.schedules
      .find((s) => s.id === scheduleId)
      ?.tasks.find((t) => t.id === taskId);
    if (!task) return [{ field: "run", message: "Unknown task." }];
    if (!(await this.terminals.trusted())) return [{ field: "run", message: SCHEDULE_UNTRUSTED }];
    const launch = this.terminals.resolveLaunch(task.harness, task.configDir ?? "", task.project);
    const problems = await this.schedules.retry(scheduleId, taskId, launch);
    this.refreshSchedules();
    return problems;
  }

  /**
   * Scroll to and focus a running task's card. Its card is keyed
   * `spexr-task-<terminalId>` until the wall's scan adopts it into a pinned
   * card keyed by session id ({@link taskCardsToMount}, `rekey`); the fallback
   * covers the adopted case.
   */
  private focusTask(scheduleId: string, taskId: string): void {
    const state = this.scheduleSnapshot.runs[scheduleId]?.tasks[taskId];
    if (!state || state.terminalId === undefined) return;
    const term =
      this.terminals.live(`spexr-task-${state.terminalId}`) ??
      (state.sessionId ? this.terminals.live(state.sessionId) : undefined);
    term?.node.scrollIntoView({ block: "nearest", behavior: "smooth" });
    term?.activate();
  }

  private setSidebarOpen(open: boolean): void {
    this.sidebar = { ...this.sidebar, open };
    writeSidebarPrefs(window.localStorage, this.sidebar);
    this.update();
  }

  /**
   * Close one launched card. A task card (its key tracked in
   * {@link mountedTasks}) is scheduler-owned: the schedule spec ends a run
   * only on Abort, sessions otherwise stay open, and the operator can take
   * over at any point — so closing it only detaches the card, the way
   * {@link unpin} does for a pinned one. The terminal stays live with the
   * manager, and the key stays in `mountedTasks` so the next snapshot does
   * not remount it in this window. Any other launched card's terminal IS
   * disposed, as before: its placeholder key is the only handle to that
   * process, so leaving it running would strand a session the wall could
   * never re-attach.
   */
  private closeLaunched(key: string): void {
    if (closesDestructively(key, this.mountedTasks)) this.terminals.live(key)?.dispose();
    this.browsers.delete(key);
    this.launched = this.launched.filter((l) => l.key !== key);
    this.update();
  }

  /**
   * Adopt launched sessions the scan has now named: the terminal moves to the
   * real session id and the card becomes an ordinary expanded one.
   */
  private adoptLaunched(tiles: AgentTile[]): void {
    const adopted: string[] = [];
    for (const launch of this.launched) {
      const sessionId = adoptedSession(launch, this.launched, tiles);
      if (!sessionId || this.pinned.includes(sessionId)) continue;
      this.terminals.rekey(launch.key, sessionId);
      const browser = this.browsers.get(launch.key);
      if (browser) {
        this.browsers.delete(launch.key);
        this.browsers.set(sessionId, browser);
        if (browser.open) void this.refreshLinks(sessionId);
      }
      this.pinned = [sessionId, ...this.pinned];
      this.pinnedEvents.set(sessionId, []);
      adopted.push(launch.key);
    }
    if (adopted.length) this.launched = this.launched.filter((l) => !adopted.includes(l.key));
  }

  /**
   * Bring back the cards pinned before a window reload ("Open project" is
   * one). Their last tiles hold them on the wall until a scan returns them.
   */
  private restorePins(): void {
    const stored = readPins(window.localStorage);
    if (stored.length === 0) return;
    this.pinned = stored.map((p) => p.tile.sessionId);
    this.tiles = stored.map((p) => p.tile);
    for (const id of this.pinned) this.pinnedEvents.set(id, []);
    this.pendingRestore = stored;
  }

  /**
   * Give each restored card what it had: its terminal, re-attached; or, for a
   * card that had none, its read-only view. A terminal whose process is gone
   * (the app or its backend restarted) is replaced the way pinning the session
   * again would, so a reload alone never starts a harness that was not running.
   */
  private async reopenPins(stored: readonly StoredPin[]): Promise<void> {
    for (const { tile, terminal } of stored) {
      if (!this.pinned.includes(tile.sessionId)) continue;
      if (terminal) {
        const reattached = await this.terminals
          .reattach(tile.sessionId, terminal, tile.projectPath)
          .catch(() => undefined);
        if (!reattached) await this.openPinned(tile).catch(() => {});
      } else {
        await this.service.startFollow(tile.sessionId).catch(() => {});
      }
      this.update();
    }
    this.savePins();
  }

  /** Remember the pinned cards and their terminals for the next window load. */
  private savePins(): void {
    const byId = new Map(this.tiles.map((t) => [t.sessionId, t]));
    const pins: StoredPin[] = [];
    for (const id of this.pinned) {
      const tile = byId.get(id);
      if (!tile) continue;
      const terminal = this.terminals.terminalInfo(id);
      pins.push(terminal ? { tile, terminal } : { tile });
    }
    writePins(window.localStorage, pins);
  }

  /**
   * Move forked cards onto the session their fork wrote: the terminal, the card
   * and its browser follow, so the card describes the session it is driving
   * rather than the one it was forked from.
   */
  private adoptForks(tiles: AgentTile[]): void {
    const { adopted, pending } = resolveForks(this.forks, this.pinned, tiles);
    this.forks = pending;
    for (const { fromId, toId } of adopted) this.moveCard(fromId, toId);
  }

  /**
   * Move cards open on a session a resume copy took over onto that copy: the
   * scan stops returning the old session, and the conversation goes on in the new one.
   */
  private adoptSuccessors(tiles: AgentTile[]): void {
    const moves = resolveSuccessors(this.pinned, tiles);
    if (moves.length === 0) return;
    // Right after a reload the cards are not re-opened yet: the restore will
    // re-attach each one's terminal, or start its follow, under the new id.
    if (this.pendingRestore) this.pendingRestore = retargetPins(this.pendingRestore, moves, tiles);
    for (const { fromId, toId } of moves) {
      const following = !this.pendingRestore && !this.terminals.live(fromId);
      this.moveCard(fromId, toId);
      if (!following) continue;
      // A card with no terminal shows a read-only follow: point it at the copy.
      this.stopFollow(fromId);
      void this.service.startFollow(toId).catch(() => {});
    }
  }

  /** Re-key an open card — its terminal, its follow buffer and its browser — to another session. */
  private moveCard(fromId: string, toId: string): void {
    this.terminals.rekey(fromId, toId);
    this.pinned = this.pinned.map((id) => (id === fromId ? toId : id));
    this.pinnedEvents.delete(fromId);
    this.pinnedEvents.set(toId, []);
    const browser = this.browsers.get(fromId);
    if (browser) {
      this.browsers.delete(fromId);
      this.browsers.set(toId, browser);
      if (browser.open) void this.refreshLinks(toId);
    }
  }

  /**
   * Load a tile's project in this window. Kept separate from {@link pin}: pinning
   * drives the session in place, this repoints the whole workspace and costs a
   * window reload.
   */
  private openProject(projectPath: string): void {
    this.projectSwitch.switchTo(projectPath);
  }

  /**
   * Close one expanded card. The embedded terminal is deliberately NOT disposed:
   * disposing closes the backend terminal, which kills the agent process and
   * loses the session's work. It stays with the manager, detached, ready to be
   * shown again.
   */
  private unpin(sessionId: string, reveal = true): void {
    // The session drops back into its group — open it, or the tile just vanishes.
    // Not when it is on its way to the trash: there it has no group to drop into,
    // and popping one open would be a side effect with nothing behind it.
    const tile = reveal ? this.tiles.find((t) => t.sessionId === sessionId) : undefined;
    if (tile) this.revealGroup(tile);
    this.stopFollow(sessionId);
    this.pinned = this.pinned.filter((id) => id !== sessionId);
    this.pinnedEvents.delete(sessionId);
    this.savePins();
    this.update();
  }

  private stopFollow(sessionId: string): void {
    void this.service.stopFollow(sessionId).catch(() => {
      /* ignore */
    });
  }

  private stopAllFollows(): void {
    for (const id of this.pinned) this.stopFollow(id);
  }

  private async refresh(): Promise<void> {
    this.setTiles(await this.service.listTiles());
  }

  /**
   * The Claude accounts the launcher can start under. The backend rediscovers
   * them per call, so this is re-read on every manual refresh and not only at
   * startup — an account added while the window was open would otherwise be
   * missing from the dropdown for as long as it stayed open.
   */
  private async loadConfigs(): Promise<void> {
    try {
      this.configs = await this.service.listConfigDirs();
      this.update();
    } catch {
      // No account list — the launcher falls back to the harness default.
    }
  }

  /**
   * Rescan on demand. The backend polls and watches on its own, but both are
   * best-effort: this is the user's way to say "look again now". Guarded by
   * {@link refreshing} because `listTiles` has no single-flight of its own, so
   * a second click during a scan would start a second full scan.
   */
  refreshNow(): void {
    if (this.refreshing) return;
    this.refreshing = true;
    this.update();
    void Promise.allSettled([this.refresh(), this.loadConfigs()]).then(() => {
      this.refreshing = false;
      this.update();
    });
  }

  private setTiles(fresh: AgentTile[]): void {
    this.lastScanned = fresh;
    clearTimeout(this.holdTimer);
    const held = this.workingHold.apply(fresh, Date.now());
    if (held.nextExpiry !== undefined) {
      // Show the card's real state once its hold runs out, with no new scan needed.
      this.holdTimer = setTimeout(
        () => this.setTiles(this.lastScanned),
        held.nextExpiry - Date.now(),
      );
    }
    const scanned = held.tiles;
    // Before pinned tiles are carried over: a card moved onto its successor
    // must not also keep the superseded session's last tile on the wall.
    this.adoptSuccessors(scanned);
    const tiles = keepPinnedTiles(scanned, this.tiles, this.pinned);
    this.tiles = tiles;
    this.loaded = true;
    // Once the last expiring session has been dealt with, the narrowed wall has
    // nothing left to say — leaving the mode armed would silently re-filter the
    // wall an hour later, when some unrelated session enters its own window.
    if (this.expiringOnly && expiringTiles(tiles, Date.now()).length === 0)
      this.expiringOnly = false;
    this.update();
    // Drop cached descriptions for sessions no longer on the wall (no unbounded growth).
    const live = new Set(tiles.map((t) => t.sessionId));
    for (const id of this.summaries.keys()) {
      if (!live.has(id)) this.summaries.delete(id);
    }
    const liveProjects = new Set(tiles.map(groupKey));
    for (const path of this.collapsedGroups) {
      if (!liveProjects.has(path)) this.collapsedGroups.delete(path);
    }
    // `trash` is deliberately NOT pruned against `live` like the two sets above:
    // RECENT_LIMIT means a trashed session slides off the wall, and dropping its
    // id here would bring it back untrashed the next time it does surface.
    // TRASH_CAP is what bounds the list instead.
    // Pinned sessions a scan left out were carried over above, so this only
    // drops a card pinned from something never on the wall.
    for (const id of this.pinned) {
      if (!live.has(id)) this.unpin(id);
    }
    this.adoptLaunched(tiles);
    this.adoptForks(tiles);
    if (this.pendingOpen) {
      const asked = this.pendingOpen;
      this.pendingOpen = undefined;
      this.openSession(asked, false);
    }
    this.savePins();
    const restore = this.pendingRestore;
    this.pendingRestore = undefined;
    if (restore) void this.reopenPins(restore);
    // A push is how the wall hears that transcripts changed: re-read the links
    // of every open browser, so a new pull request or server shows up.
    for (const [key, browser] of this.browsers) {
      if (browser.open && this.pinned.includes(key)) void this.refreshLinks(key);
    }
    // First compute for a newly-seen session; then keep it fresh, but only when
    // the transcript grew and the agent meaningfully moved (see shouldRefresh).
    const now = Date.now();
    // Trashed sessions are off the wall, so they get no inference: a summary is
    // ~13s of the local model, and the trash is where a session goes to be
    // ignored. Trashing a session also unpins it, so `pinned` holds none.
    const { kept } = partitionTrashed(tiles, this.trashedIds());
    const byId = new Map(kept.map((t) => [t.sessionId, t]));
    // `this.pinned` holds only sessions on the wall (see above), and is
    // newest-first — which, since the queue drains in target order, is also the
    // order the user most wants the inferences in.
    const targets = summaryTargets(
      kept,
      this.projectSwitch.currentProjectPath(),
      SUMMARY_EAGER,
      GROUP_CARD_LIMIT,
      this.pinned,
    );
    for (const id of targets) {
      const t = byId.get(id);
      if (!t) continue;
      const cur = this.summaries.get(id);
      if (!cur) {
        this.enqueueSummary(t, true);
        continue;
      }
      if (shouldRefresh(t, cur, now) && !this.summaryQueue.includes(id)) {
        this.enqueueSummary(t, false);
      }
    }
    void this.drainSummaries();
  }

  /** Queue a session for (re)summarizing. `firstCompute` shows the placeholder; a refresh keeps the old text. */
  private enqueueSummary(tile: AgentTile, firstCompute: boolean): void {
    const cur = this.summaries.get(tile.sessionId);
    this.summaries.set(tile.sessionId, {
      summary: cur?.summary ?? EMPTY_SUMMARY,
      loading: firstCompute,
      mtime: tile.lastActivityMs,
      turnCount: tile.turnCount,
      action: tile.actionLine,
      at: Date.now(),
    });
    if (!this.summaryQueue.includes(tile.sessionId)) this.summaryQueue.push(tile.sessionId);
  }

  /** Compute queued summaries one inference at a time (the model is serialized anyway). */
  private async drainSummaries(): Promise<void> {
    if (this.summaryRunning) return;
    this.summaryRunning = true;
    try {
      let id: string | undefined;
      while ((id = this.summaryQueue.shift()) !== undefined) {
        const pending = this.summaries.get(id);
        if (!pending) continue; // session left the wall
        const summary = await this.service.summarize(id).catch((): AgentSummary => EMPTY_SUMMARY);
        const prev = this.summaries.get(id);
        if (!prev) continue; // pruned while inferring
        // Anchor the floor on completion so a slow inference does not immediately re-fire.
        this.summaries.set(id, { ...prev, summary, loading: false, at: Date.now() });
        this.update();
      }
    } finally {
      this.summaryRunning = false;
    }
  }

  /** Open or shut one project group. */
  /** Whether a group is shut: Scratch starts shut, so a flip there means open. */
  private isCollapsed(key: string, scratch: boolean): boolean {
    return this.collapsedGroups.has(key) !== scratch;
  }

  /** Open the group a tile belongs to. */
  private revealGroup(tile: AgentTile): void {
    const key = groupKey(tile);
    if (tile.scratch) this.collapsedGroups.add(key);
    else this.collapsedGroups.delete(key);
  }

  private toggleGroup(projectPath: string): void {
    if (this.collapsedGroups.has(projectPath)) this.collapsedGroups.delete(projectPath);
    else this.collapsedGroups.add(projectPath);
    this.update();
  }

  /** Membership test for {@link trash}, rebuilt per render — the list stays small (see TRASH_CAP). */
  private trashedIds(): ReadonlySet<string> {
    return new Set(this.trash);
  }

  /**
   * Set a session aside. Nothing on disk is touched and the agent keeps running:
   * the wall simply stops listing it among the projects, and an expanded card is
   * closed through {@link unpin}, which leaves its terminal with the manager.
   *
   * The id is remembered even once the session drops out of the scan window, so
   * it does not come back untrashed the next time it does surface.
   */
  private moveToTrash(sessionId: string): void {
    if (this.trash.includes(sessionId)) return;
    const wasPinned = this.pinned.includes(sessionId);
    if (wasPinned) this.unpin(sessionId, false);
    this.trash = addTrashed(this.trash, sessionId);
    writeTrashed(window.localStorage, this.trash);
    // Open the trash, so the session is seen arriving somewhere. Trashing used
    // to be indistinguishable from closing: the card vanished and the only
    // trace was a count, in a collapsed section, at the very bottom of the wall.
    this.trashCollapsed = false;
    this.update();
    // Only for a card that was expanded. That one leaves a hole at the top of
    // the wall with the trash far below it, which is the case that reads as a
    // close. A grid tile is already in the list the trash sits under, and
    // scrolling the wall every time one is set aside would be the worse
    // surprise of the two.
    if (wasPinned) this.revealTrash();
  }

  /**
   * Bring the trash section into view once the render triggered above has
   * produced it. Two frames because that render is not synchronous — Lumino
   * flushes the update on an animation frame and React commits within it — and
   * the element simply does not exist before then. Guarded rather than retried:
   * failing to scroll is not worth a loop.
   */
  private revealTrash(): void {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        this.node
          .querySelector(".spexr-df-trash")
          ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      });
    });
  }

  /** Take a session back out of the trash; it returns to its project group. */
  private restoreFromTrash(sessionId: string): void {
    this.trash = removeTrashed(this.trash, sessionId);
    writeTrashed(window.localStorage, this.trash);
    this.update();
  }

  /** Open or shut the trash section. */
  private toggleTrash(): void {
    this.trashCollapsed = !this.trashCollapsed;
    this.update();
  }

  /**
   * Name a session. The field opens on the best short description the wall
   * already has — the AI headline, else the session's own first sentence — so
   * confirming without typing is itself a useful name. Submitting an empty field
   * clears the name; dismissing the prompt changes nothing.
   */
  private async renameSession(tile: AgentTile): Promise<void> {
    const summary = this.summaries.get(tile.sessionId);
    const s = summary && !summary.loading ? summary.summary : undefined;
    const name = await this.quickInput.input({
      prompt: `Name this session — ${projectLabel(tile)}`,
      placeHolder: "Leave empty to go back to the project name",
      value: defaultSessionName(tile, s ? s.overview || s.now : ""),
      // Enforced here as well as in the store, so what the card ends up showing
      // is what the field accepted rather than a silent truncation.
      validateInput: (v) =>
        Promise.resolve(
          v.trim().length > MAX_SESSION_NAME_CHARS
            ? `A session name fits in ${MAX_SESSION_NAME_CHARS} characters.`
            : undefined,
        ),
    });
    if (name === undefined) return; // dismissed
    await this.service.renameSession(tile.sessionId, name);
    // The backend pushes the renamed tile, but only for a session the last scan
    // built. A search hit from outside that window is ours to update, or the
    // card keeps the old heading until the query is run again.
    this.search.hits = this.search.hits.map((hit) =>
      hit.tile.sessionId === tile.sessionId ? { ...hit, tile: renamedTile(hit.tile, name) } : hit,
    );
    this.update();
  }

  /**
   * Name a project. The field opens on what the header shows now — the name the
   * user gave it, else the folder name — so a rename edits a real string rather
   * than starting from blank. Submitting an empty field goes back to the folder
   * name; dismissing the prompt changes nothing.
   */
  private async renameProject(group: TileGroup): Promise<void> {
    const name = await this.quickInput.input({
      prompt: `Name this project — ${group.projectPath}`,
      placeHolder: "Leave empty to go back to the folder name",
      value: group.customName ?? group.projectPath.split("/").filter(Boolean).pop() ?? group.label,
      // Enforced here as well as in the store, so what the header ends up showing
      // is what the field accepted rather than a silent truncation.
      validateInput: (v) =>
        Promise.resolve(
          v.trim().length > MAX_PROJECT_NAME_CHARS
            ? `A project name fits in ${MAX_PROJECT_NAME_CHARS} characters.`
            : undefined,
        ),
    });
    if (name === undefined) return; // dismissed
    await this.service.renameProject(group.projectPath, name);
    // Same reason as a session rename: a hit from outside the scan window is not
    // in the tiles the backend pushes back, so its card is ours to update.
    this.search.hits = this.search.hits.map((hit) =>
      normalizeProjectPath(groupKey(hit.tile)) === normalizeProjectPath(group.projectPath)
        ? { ...hit, tile: projectRenamedTile(hit.tile, name) }
        : hit,
    );
    this.update();
  }

  private renderCard(
    tile: AgentTile,
    now: number,
    showProject: boolean,
    hit?: { archived: boolean; match: TileMatch },
  ): React.ReactNode {
    return (
      <AgentTileCard
        key={tile.sessionId}
        tile={tile}
        now={now}
        summary={this.summaries.get(tile.sessionId)}
        onOpen={(t) => this.pin(t)}
        onOpenProject={(t) => this.openProject(t.projectPath)}
        isCurrent={this.projectSwitch.isCurrentProject(tile.projectPath)}
        showProject={showProject}
        onTrash={(t) => this.moveToTrash(t.sessionId)}
        onRename={(t) => void this.renameSession(t)}
        archived={hit?.archived ?? false}
        {...(hit ? { match: hit.match } : {})}
      />
    );
  }

  private readonly onSearchInput = (text: string): void => {
    this.search.setQuery(text, (q) => this.service.searchSessions(q));
    this.update();
  };

  private readonly onSearchKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    this.search.clear();
    this.update();
  };

  private renderRow(tile: AgentTile, now: number, showProject: boolean): React.ReactNode {
    return (
      <AgentCondensedRow
        key={tile.sessionId}
        tile={tile}
        now={now}
        onOpen={(t) => this.pin(t)}
        isCurrent={this.projectSwitch.isCurrentProject(tile.projectPath)}
        showProject={showProject}
        onTrash={(t) => this.moveToTrash(t.sessionId)}
      />
    );
  }

  /**
   * The sessions set aside, as condensed rows under their own header. Opening one
   * takes it back out of the trash first: a session worth looking at again is no
   * longer one the wall should be hiding.
   */
  private renderTrash(tiles: AgentTile[], now: number): React.ReactNode {
    return (
      <section className="spexr-df-group spexr-df-trash" data-collapsed={this.trashCollapsed}>
        <TrashSectionHeader
          count={tiles.length}
          collapsed={this.trashCollapsed}
          onToggle={() => this.toggleTrash()}
        />
        {!this.trashCollapsed && (
          <div className="sl-list spexr-df-condensed">
            {tiles.map((tile) => (
              <AgentCondensedRow
                key={tile.sessionId}
                tile={tile}
                now={now}
                onOpen={(t) => {
                  this.restoreFromTrash(t.sessionId);
                  this.pin(t);
                }}
                isCurrent={this.projectSwitch.isCurrentProject(tile.projectPath)}
                showProject={true}
                onRestore={(t) => this.restoreFromTrash(t.sessionId)}
              />
            ))}
          </div>
        )}
      </section>
    );
  }

  /** Ungrouped wall: one project's sessions need no headers to tell them apart. */
  private renderFlat(tiles: AgentTile[], now: number): React.ReactNode {
    const condensed = tiles.slice(CARD_LIMIT);
    return (
      <>
        <div className="spexr-df-grid">
          {tiles.slice(0, CARD_LIMIT).map((t) => this.renderCard(t, now, true))}
        </div>
        {condensed.length > 0 && (
          <div className="sl-list spexr-df-condensed">
            <div className="spexr-df-condensed__label">{condensed.length} more</div>
            {condensed.map((t) => this.renderRow(t, now, true))}
          </div>
        )}
      </>
    );
  }

  /**
   * One project's sessions under their own header. Groups past
   * {@link GROUP_CARD_LIMIT} stay visible as condensed rows rather than dropping
   * to a nameless tail.
   */
  private renderGroup(group: TileGroup, index: number, now: number): React.ReactNode {
    const collapsed = this.isCollapsed(group.projectPath, !!group.scratch);
    const asCards = index < GROUP_CARD_LIMIT;
    const cards = asCards ? group.tiles.slice(0, CARD_LIMIT) : [];
    const condensed = asCards ? group.tiles.slice(CARD_LIMIT) : group.tiles;
    return (
      <section className="spexr-df-group" key={group.projectPath} data-collapsed={collapsed}>
        <AgentGroupHeader
          group={group}
          onRename={(g) => void this.renameProject(g)}
          collapsed={collapsed}
          onToggle={(path) => this.toggleGroup(path)}
          onOpenProject={(t) => this.openProject(t.projectPath)}
        />
        {!collapsed && cards.length > 0 && (
          <div className="spexr-df-grid">{cards.map((t) => this.renderCard(t, now, false))}</div>
        )}
        {!collapsed && condensed.length > 0 && (
          <div className="sl-list spexr-df-condensed">
            {condensed.map((t) => this.renderRow(t, now, false))}
          </div>
        )}
      </section>
    );
  }

  /**
   * The tab reads "Agents", or "Agent · <name>" while a session is lifted into
   * a card (the newest one), named as the card is (the user's name, else the
   * AI headline, else the first sentence), cut to a tab's width. Written only
   * on change, so an update never re-announces an unchanged title.
   */
  private syncTabLabel(): void {
    const newest = this.pinned[0];
    const tile = newest ? this.tiles.find((t) => t.sessionId === newest) : undefined;
    const summary = tile ? this.summaries.get(tile.sessionId) : undefined;
    const headline =
      summary && !summary.loading && summary.summary
        ? summary.summary.overview || summary.summary.now
        : "";
    const label = agentsTabLabel(tile ? defaultSessionName(tile, headline) : undefined);
    if (this.title.label !== label) this.title.label = label;
  }

  /** The tab's name follows the wall's state after each render, not during one (a title change inside render re-enters the shell). */
  protected override onUpdateRequest(msg: Message): void {
    super.onUpdateRequest(msg);
    this.syncTabLabel();
  }

  protected render(): React.ReactNode {
    if (!this.loaded) {
      return (
        <div className="spexr-df-loading">
          <i className="codicon codicon-loading codicon-modifier-spin" />
          Scanning agent sessions…
        </div>
      );
    }
    const now = Date.now();
    // Trashed sessions leave the wall before it is grouped: a single trashed
    // session from another project would otherwise be enough to turn a
    // one-project wall into a headed, grouped one.
    const { kept: tiles, discarded } = partitionTrashed(sortTiles(this.tiles), this.trashedIds());
    // Expanded sessions are lifted out of the grid, in the order they were
    // opened; the rest keep their own order below.
    const byId = new Map(tiles.map((t) => [t.sessionId, t]));
    const expanded = this.pinned.flatMap((id) => {
      const tile = byId.get(id);
      return tile ? [tile] : [];
    });
    const rest = tiles.filter((t) => !this.pinned.includes(t.sessionId));
    // Sessions minutes away from losing their prompt cache. Expanded cards are
    // left out of the filter on purpose: they hold live terminals, and hiding
    // one would tear down a running session to answer a question about idle ones.
    const expiring = expiringTiles(rest, now);
    const shown = this.expiringOnly && expiring.length > 0 ? expiring : rest;
    // Headers earn their space only once there is more than one project to tell apart.
    const groups = groupTiles(shown, this.projectSwitch.currentProjectPath());
    const currentProject = this.projectSwitch.currentProjectPath();
    // A trashed session stays out of results, and a pinned one is already on
    // screen as its own card — listing it twice would suggest two sessions.
    const visibleHits = this.search.hits.filter(
      (h) => !this.trashedIds().has(h.tile.sessionId) && !this.pinned.includes(h.tile.sessionId),
    );
    // Relevance bars are drawn against the strongest hit still on screen, so
    // filtering a pinned or trashed session out rescales the rest rather than
    // leaving every bar short of a maximum nothing reaches.
    const best = Math.max(0, ...visibleHits.map((h) => h.score));
    return (
      <>
        <Backdrop preferences={this.preferences} />
        <div className="spexr-df-shell">
          <div
            className="spexr-df-root"
            ref={(el) => {
              this.wallScroller = el;
            }}
          >
            <NewSessionLauncher
              targets={launchTargets(this.tiles, currentProject, this.recentProjects)}
              defaultPath={currentProject ?? ""}
              configs={this.configs}
              profiles={parseLaunchProfiles(
                this.preferences.get<unknown>(SPEXR_CLAUDE_LAUNCH_PROFILES_PREFERENCE),
              )}
              layout={this.wallLayout}
              onLayoutChange={(layout) => this.setLayout(layout)}
              refreshing={this.refreshing}
              onRefresh={() => this.refreshNow()}
              onBrowse={() => this.browseForProject()}
              onStart={(projectPath, harness, configDir) =>
                this.startNewSession(projectPath, harness, configDir)
              }
            />
            {/*
              The alert is withheld while a search is running: search already
              replaces the grid, and a second filter competing with it would leave
              the user unable to tell which one is hiding what.
            */}
            {expiring.length > 0 && !this.search.active && (
              <div className="spexr-df-expiry">
                <i className="codicon codicon-watch" />
                <span className="spexr-df-expiry__text">
                  {expiring.length === 1 ? "1 session loses" : `${expiring.length} sessions lose`}
                  {` their prompt cache within ${EXPIRING_WINDOW_MS / 60_000} min — resuming after that re-sends the whole conversation.`}
                </span>
                <button
                  className="sl-btn sl-btn--ghost sl-fx-glass sl-fx-glass--pane sl-fx-press"
                  onClick={() => {
                    this.expiringOnly = !this.expiringOnly;
                    this.update();
                  }}
                >
                  {/* A span, not bare text: React would reset the button's textContent and drop the injected glass layers. */}
                  <span>{this.expiringOnly ? "Show all" : "Show them"}</span>
                </button>
              </div>
            )}
            <div className="spexr-df-search">
              <div className="spexr-df-search__box">
                <i className="codicon codicon-search spexr-df-search__icon" />
                <input
                  className="spexr-df-search__input"
                  placeholder="Find a session — describe it"
                  value={this.search.query}
                  onChange={(e) => this.onSearchInput(e.target.value)}
                  onKeyDown={this.onSearchKeyDown}
                />
                {/*
                  One slot for two states: a query in flight shows the spinner, a
                  settled one the clear button. Sharing the slot keeps the field's
                  right edge still while typing.
                */}
                {this.search.active && (
                  <span className="spexr-df-search__slot">
                    {this.search.pending ? (
                      <i className="codicon codicon-loading codicon-modifier-spin" />
                    ) : (
                      <button
                        className="sl-icon-btn spexr-df-search__clear sl-fx-glass sl-fx-glass--pane sl-fx-press"
                        title="Clear search"
                        aria-label="Clear search"
                        onClick={() => {
                          this.search.clear();
                          this.update();
                        }}
                      >
                        <i className="codicon codicon-close" />
                      </button>
                    )}
                  </span>
                )}
              </div>
              {this.search.active && !this.search.pending && (
                <span className="spexr-df-search__count">{visibleHits.length} found</span>
              )}
              {this.indexProgress && (
                <span className="spexr-df-search__progress">
                  indexing {this.indexProgress.done}/{this.indexProgress.total}
                </span>
              )}
            </div>
            {/*
              One wrapper for every card that owns a terminal, in both arrangements:
              only its class changes, so React keeps the same DOM node and no
              TerminalMount unmounts — a remount would detach and re-attach every xterm.
            */}
            <div
              ref={this.setActiveHost}
              className={`spexr-df-active spexr-df-active--${this.wallLayout}`}
              style={{ ["--df-mosaic-columns" as string]: String(this.mosaicColumnCount()) }}
            >
              {this.launched.map((launch) => (
                <LaunchedSessionCard
                  key={launch.key}
                  projectName={this.projectNameAt(launch.projectPath, launch.projectName)}
                  projectPath={launch.projectPath}
                  harness={launch.harness}
                  terminal={this.terminals.live(launch.key)}
                  onClose={() => this.closeLaunched(launch.key)}
                  onOpenProject={() => this.openProject(launch.projectPath)}
                  onOpenTerminal={() =>
                    this.openProjectTerminal(
                      launch.projectPath,
                      this.projectNameAt(launch.projectPath, launch.projectName),
                    )
                  }
                  isCurrent={this.projectSwitch.isCurrentProject(launch.projectPath)}
                  layout={this.wallLayout}
                  browser={this.browserProps(launch.key, undefined)}
                />
              ))}
              {expanded.map((tile) => (
                <AgentPinnedCard
                  key={tile.sessionId}
                  tile={tile}
                  now={now}
                  summary={this.summaries.get(tile.sessionId)}
                  events={this.pinnedEvents.get(tile.sessionId) ?? []}
                  terminal={this.terminals.live(tile.sessionId)}
                  onClose={() => this.unpin(tile.sessionId)}
                  onFork={(t) => this.forkTakeover(t)}
                  onOpenProject={(t) => this.openProject(t.projectPath)}
                  onOpenTerminal={(t) => this.openProjectTerminal(t.projectPath, projectLabel(t))}
                  onTrash={(t) => this.moveToTrash(t.sessionId)}
                  onRename={(t) => void this.renameSession(t)}
                  isCurrent={this.projectSwitch.isCurrentProject(tile.projectPath)}
                  layout={this.wallLayout}
                  browser={this.browserProps(tile.sessionId, tile.sessionId)}
                />
              ))}
            </div>
            {/*
              Only the grid is replaced by results. The expanded and launched cards
              above keep their positions inside spexr-df-active, so no TerminalMount
              unmounts and no running session is detached by a search.
            */}
            {this.search.active ? (
              visibleHits.length === 0 ? (
                <div className="spexr-df-empty">
                  {this.search.pending
                    ? "Searching…"
                    : this.indexProgress
                      ? `No session matches "${this.search.query}" yet — still indexing.`
                      : `No session matches "${this.search.query}".`}
                </div>
              ) : (
                <div className="spexr-df-grid">
                  {visibleHits.map((h) =>
                    this.renderCard(h.tile, now, true, {
                      archived: h.archived,
                      match: {
                        score: h.score,
                        dense: h.dense,
                        lexical: h.lexical,
                        terms: h.terms,
                        best,
                      },
                    }),
                  )}
                </div>
              )
            ) : tiles.length === 0 ? (
              <div className="spexr-df-empty">
                {discarded.length > 0
                  ? "Every session on the wall is in the trash."
                  : "No agent sessions found yet. Start one above, or run Claude or opencode elsewhere to see it here."}
              </div>
            ) : groups.length > 1 ? (
              groups.map((g, i) => this.renderGroup(g, i, now))
            ) : (
              this.renderFlat(rest, now)
            )}
            {!this.search.active && discarded.length > 0 && this.renderTrash(discarded, now)}
          </div>
          {this.sidebar.open ? (
            <ScheduleSidebar
              snapshot={this.scheduleSnapshot}
              projects={launchTargets(this.tiles, currentProject, this.recentProjects).map((t) => ({
                path: t.path,
                name: t.name,
              }))}
              configs={this.configs}
              width={this.sidebar.width}
              onSave={(s) =>
                void this.schedules
                  .save(s)
                  .then(() => this.refreshSchedules())
                  .catch(() => undefined)
              }
              onRemove={(id) =>
                void this.schedules
                  .remove(id)
                  .then(() => this.refreshSchedules())
                  .catch(() => undefined)
              }
              onRun={(s) =>
                this.runSchedule(s).catch((): ValidationProblem[] => [
                  { field: "run", message: "Could not start the run." },
                ])
              }
              onAbort={(id) => void this.schedules.abort(id).catch(() => undefined)}
              onPause={(id) =>
                this.schedules.pause(id).then(
                  (): ValidationProblem[] => [],
                  (): ValidationProblem[] => [
                    { field: "run", message: "Could not pause the run." },
                  ],
                )
              }
              onResume={(id) =>
                this.schedules.resume(id).then(
                  (): ValidationProblem[] => [],
                  (): ValidationProblem[] => [
                    { field: "run", message: "Could not resume the run." },
                  ],
                )
              }
              onRetry={(sid, tid) =>
                this.retryTask(sid, tid).catch((): ValidationProblem[] => [
                  { field: "run", message: "Could not retry the task." },
                ])
              }
              onSkip={(sid, tid) =>
                this.schedules.skip(sid, tid).then(
                  (problems) => {
                    this.refreshSchedules();
                    return problems;
                  },
                  (): ValidationProblem[] => [
                    { field: "run", message: "Could not skip the task." },
                  ],
                )
              }
              onFocusTask={(sid, tid) => this.focusTask(sid, tid)}
              onClose={() => this.setSidebarOpen(false)}
            />
          ) : (
            <button
              className="sl-icon-btn spexr-df-shell__open sl-fx-glass sl-fx-glass--pane sl-fx-press"
              onClick={() => this.setSidebarOpen(true)}
              aria-label="Open the plant schedule"
              title="Plant schedule"
            >
              <i className="codicon codicon-layout-sidebar-right" />
            </button>
          )}
        </div>
      </>
    );
  }
}
