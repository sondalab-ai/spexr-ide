import path from "path";
import type { Readiness, ThemeState, WindowSizeOutcome } from "./app";
import type { LateFontResult } from "./late-font";
import type { NativeShot } from "./native";
import type { Os, Theme } from "./prepare";
import type {
  TerminalBlocksState,
  OutlineIcons,
  InlineDiagState,
  AgentLogState,
  AgentPaneState,
  BottomPanel,
  FixtureReport,
  EditorStrip,
  FixtureState,
  LeftIsland,
  LitRim,
  SessionsState,
} from "./checks";
import type { LightsCheck } from "./lights";
import type {
  EditorProbe,
  FullScreenProbe,
  LogProbes,
  MainProbes,
  PageProbes,
  ZoomProbe,
} from "./probes";
import type { SceneResult } from "./scenes";

/** Artifacts: one folder per OS and theme, uploaded as `screenshots-<os>-<theme>-<attempt>`. */
export const OUT_ROOT = process.env.VISUAL_OUT ?? path.join(__dirname, "out");

/** Which commit and run a capture belongs to; on a pull request, the PR's head, not the merge commit. */
export interface Provenance {
  readonly sha: string;
  readonly ref: string;
  readonly event: string;
  readonly runId: string;
  readonly attempt: string;
}

/** What the fixture extension's `parity.probe` acknowledges. */
export interface ProbeAck {
  readonly vscodeApi?: string;
  readonly extensions?: readonly string[];
}

/**
 * `meta.json`, one per OS and theme: written by capture.visual.ts as the
 * capture goes, read by summary.ts. Optional fields are absent when the
 * capture failed before reaching them.
 */
export interface CaptureMeta {
  os: Os;
  theme: Theme;
  content: { readonly width: number; readonly height: number };
  provenance: Provenance;
  scenes: SceneResult[];
  webglAttempts?: Array<{ swiftshader: boolean; webgl2: boolean }>;
  backendLog?: string;
  run?: { workspace: string; ackDir: string; configDir: string };
  readiness?: Readiness;
  themeCheck?: ThemeState;
  extensions?: ProbeAck;
  /** True when the bottom panel started collapsed and the scene opened it. */
  bottomPanelOpened?: boolean;
  /**
   * The bottom panel's top edge once shown, as spexr laid it out (S5c: never
   * dragged); `held` is false when it was still moving at the read's timeout.
   * Null when it is not showing.
   */
  bottomPanel?: { top: number; held: boolean } | null;
  baseFirstVisibleLine?: number | null;
  page?: PageProbes;
  /** The editor's gutter, colours and tokens in the base scene, and its padding once scrolled to the top (S5d). */
  editor?: EditorProbe & { paddingTop?: number | null };
  /** The palette scene's widget, rows and keycaps, keyed like the demo's `palette.*` regions (S5f). */
  paletteParity?: Record<string, Array<{ x: number; y: number; w: number; h: number }>>;
  /** The editor island in the base scene, which the palette and the toast are placed against (S5f). */
  editorIsland?: Array<{ x: number; y: number; w: number; h: number }>;
  /** What the lit main island wears in the base scene: the lit islands, the wash, the tint and the drop (S5f). */
  litRim?: LitRim;
  /** The left island in the base scene (S6b). */
  leftIsland?: LeftIsland;
  /** S6c: the editor strip as probed in the base scene (its overflow is reported, not asserted). */
  editorStrip?: EditorStrip;
  /** S6e: the bottom panel as probed with Problems in front, and with a second terminal in front. */
  bottomPanelProbe?: BottomPanel;
  bottomTerminal?: BottomPanel;
  /** S6f: the tab glyphs against their labels, and the tree's folder glyphs. */
  outlineIcons?: OutlineIcons;
  /** The left island across views, and the other islands before and after (S6b). */
  leftViews?: {
    steps: ReadonlyArray<{ step: string; left: number | null; want: number }>;
    before: { left: number | null; right: number | null; bottom: number | null };
    after: { left: number | null; right: number | null; bottom: number | null };
  };
  /** The toast scene's toast and its stack, keyed like the demo's regions (S5c). */
  toastParity?: Record<string, Array<{ x: number; y: number; w: number; h: number }>>;
  /** The right-panel scenes' regions by view (`todo`, `experts`, `memory`), keyed `rp.*` (S5e). */
  rightPanel?: Record<
    string,
    Record<string, Array<{ x: number; y: number; w: number; h: number }>>
  >;
  main?: MainProbes;
  native?: NativeShot[];
  treeFocused?: boolean;
  /** macOS only: the traffic lights in the base scene's native capture, checked against the bar (S5b-2). */
  lights?: LightsCheck;
  /** macOS only: the lights and the mark one zoom level out (S5b-2). */
  zoom?: ZoomProbe;
  /** macOS only: the bar through a full-screen round trip (S5b-2). */
  fullScreen?: FullScreenProbe;
  /** The code-font wait's capped path, forced by a held reload (late-font.ts). */
  lateFont?: LateFontResult;
  /** Whether the window reached the demo's 1440×900, and the display it is on (S6a). */
  windowSize?: WindowSizeOutcome;
  /** The parity fixture as the base scene loaded it: the pill, the bell, the stubs, the two commands, the file states (S6a). */
  fixture?: { state?: FixtureState; report?: FixtureReport; waitedMs?: number; cleanup?: unknown };
  /** The agent pane in the base scene (folded) and in the agent-pane scene (expanded): what it shows and where its parts are (S6h). */
  agentPane?: {
    base?: {
      state: AgentPaneState;
      regions: Record<string, Array<{ x: number; y: number; w: number; h: number }>>;
    };
    expanded?: {
      state: AgentPaneState;
      regions: Record<string, Array<{ x: number; y: number; w: number; h: number }>>;
    };
    /** The composer-focus scene: the field focused, the composer ringed (S6i). */
    focus?: {
      state: AgentPaneState;
      regions: Record<string, Array<{ x: number; y: number; w: number; h: number }>>;
    };
    sessionId?: string;
  };
  /** The Sessions part and the status bar's agent items in the base scene (S6j). */
  sessions?: {
    state: SessionsState;
    regions: Record<string, Array<{ x: number; y: number; w: number; h: number }>>;
    waitedMs: number;
  };
  /** The agent-log scene: what the log shows and where its parts are (S6j). */
  agentLog?: {
    state: AgentLogState;
    regions: Record<string, Array<{ x: number; y: number; w: number; h: number }>>;
  };
  /** The terminal command blocks in the base scene (S6l). */
  terminalBlocks?: TerminalBlocksState;
  /** The same after `true` was typed last, for the success block (S6l). */
  terminalBlocksSuccess?: TerminalBlocksState;
  /** The inline diagnostic chips in the base scene (S6k). */
  inlineDiagnostics?: InlineDiagState;
  /** The scene checks that failed (S5f), by scene; the capture throws after writing them. */
  sceneProblems?: Record<string, string[]>;
  error?: string;
  close?: "closed" | "killed";
  log?: LogProbes;
}

export function provenance(): Provenance {
  return {
    sha: process.env.VISUAL_HEAD_SHA || process.env.GITHUB_SHA || "unknown",
    ref: process.env.VISUAL_REF || process.env.GITHUB_REF_NAME || "unknown",
    event: process.env.GITHUB_EVENT_NAME ?? "unknown",
    runId: process.env.GITHUB_RUN_ID ?? "unknown",
    attempt: process.env.GITHUB_RUN_ATTEMPT ?? "unknown",
  };
}
