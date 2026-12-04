import { injectable, unmanaged } from "@theia/core/shared/inversify";
import { Emitter } from "@theia/core/lib/common/event";
import { dirname, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { stat, writeFile } from "node:fs/promises";
import { watch, type FSWatcher } from "node:fs";
import { execFile } from "node:child_process";
import { Session as InspectorSession } from "node:inspector";
import {
  configDirs as defaultConfigDirs,
  defaultAccountDir,
  describeConfigDirs,
  projectsDirOf,
} from "./config-dirs.js";
import type { ParsedTranscript } from "./transcript-parser.js";
import { classifySession } from "./session-state.js";
import { ToolCounter, countSessions, syncToolCounts } from "./tool-count.js";
import { liveProjectDirs as defaultLiveProjectDirs } from "./process-scanner.js";
import {
  claudeHarness,
  scanClaudeTranscripts,
  type TranscriptRef,
} from "../../common/harness/claude-harness.js";
import { opencodeHarness } from "../../common/harness/opencode-harness.js";
import { installedHarnesses, type DetectFn } from "../../common/harness/harness-registry.js";
import { once } from "../../common/harness/once.js";
import type { HarnessAdapter, HarnessSessionRef } from "../../common/harness/harness-types.js";
import { readBoundedLines } from "./bounded-read.js";
import { readFollowChunk, type FollowCursor } from "./follow-reader.js";
import { createLagProbe } from "./loop-lag.js";
import { buildTile } from "./tile-builder.js";
import { forEachConcurrent as fanOut } from "./concurrency.js";
import { loadSessionIndex, saveSessionIndex } from "./session-index-store.js";
import { indexedText, type SessionRecord } from "./session-index.js";
import { hashDoc } from "./session-indexer.js";
import { loadSessionNames, saveSessionNames } from "./session-names-store.js";
import { loadProjectNames, projectNameKey, saveProjectNames } from "./project-names-store.js";
import { staleProjectNames, staleSessionNames } from "./stale-names.js";
import { runSessionIndex, type IndexableSession } from "./session-indexer.js";
import { rankSessions, type RankedSession } from "./session-query.js";
import { readFirstPrompt } from "./session-goal.js";
import { expandQuery } from "../search/query-expander.js";
import type { SessionIndex } from "./session-index.js";
import { forEachConcurrent } from "./concurrency.js";
import { memoizeFor } from "./ttl-memo.js";
import { lineageNode, SessionLineage, type LineageNode } from "./session-lineage.js";
import { ProjectGroups } from "./project-group.js";

export { forEachConcurrent };
import { nowActionLine } from "./action-distiller.js";
import { buildFollowEvents, sessionGoal, recentAssistantProse, type TurnEntry } from "./turns.js";
import { extractLinks } from "./session-links.js";
import {
  buildNowPrompt,
  buildOverviewPrompt,
  cleanSummaryLine,
  type DescriptionGenerator,
} from "../search/description-format.js";
import type {
  AgentSummary,
  AgentTile,
  ClaudeConfigDir,
  FocusPlan,
  SessionHit,
  SessionLink,
  SpexrDarkfactoryService,
  SpexrDarkfactoryClient,
} from "../../common/darkfactory-protocol.js";
import {
  MAX_PROJECT_NAME_CHARS,
  MAX_SESSION_NAME_CHARS,
} from "../../common/darkfactory-protocol.js";

const EMPTY_SUMMARY: AgentSummary = { now: "", overview: "" };

/** Follow backfill cap: how many recent events the read-only view seeds with. */
const FOLLOW_EVENTS = 40;
/** How far back from the end a follow starts reading: ample for FOLLOW_EVENTS events. */
const FOLLOW_TAIL_BYTES = 262_144;
/**
 * How far back from the end the first link scan of a transcript reads. A pull
 * request is opened near the end of a session's work, but not necessarily in
 * its last few events, so this reaches further back than a follow does.
 */
const LINK_SCAN_TAIL_BYTES = 2_097_152;
/** How many recent assistant prose segments feed the now/overview summary model. */
const SUMMARY_PROSE_TURNS = 4;
/**
 * Below this much combined goal+progress the small local model fabricates content
 * ("developing a web application using Python and Flask…") instead of summarizing,
 * so the inference is skipped and Now falls back to the deterministic action line.
 * Tuned for chip-free input: the summary is now fed goal + assistant prose only
 * (no tool chips), which is far shorter than the old turns digest — a resumed
 * session with a terse goal ("continua") but real work must still clear this.
 */
const MIN_SUMMARY_CHARS = 60;
/**
 * Only the most-recently-active sessions are read on each scan. Transcript
 * history runs to hundreds of files, some tens of MB; reading them all on every
 * filewatcher tick stalled the backend event loop. The wall only surfaces recent
 * work anyway, so cap the parse to this many newest sessions.
 */
const RECENT_LIMIT = 60;

/**
 * How many of the newest transcripts one scan may read to fill those
 * {@link RECENT_LIMIT} cards. SDK runs and superseded resume copies take no
 * card, so the scan reads past them — but not through the whole history.
 */
const SCAN_REACH = RECENT_LIMIT * 4;

/** Enumeration freshness floor for the search path, mirroring LIVE_DIRS_TTL_MS. */
const ENUM_TTL_MS = 15_000;

/**
 * The session index crawl waits this long after startup, so it never competes
 * with the first wall scan for the event loop.
 */
const FIRST_CRAWL_DELAY_MS = 10_000;

/**
 * Transcript parses run concurrently up to this limit. Each opencode session is
 * an `opencode export` CLI spawn (~0.5s); parsed sequentially, 60 sessions
 * stalled the scan for ~30s. 8 keeps the spawn/memory pressure modest.
 */
const PARSE_CONCURRENCY = 8;

/**
 * How long a non-Claude harness's session list is reused across scans. Even a
 * read-only `opencode db` query writes opencode's data dir, which the wall
 * watches, so each scan's own query set off the next scan: about two spawns a
 * second with opencode not even running. Scans driven by busy Claude
 * transcripts re-ran the query just as often. opencode tiles have no live
 * follow yet, so 15s behind is acceptable.
 */
const HARNESS_SESSIONS_TTL_MS = 15_000;

/**
 * Live-process-dir freshness floor. `ps` only anchors the "working" attribution
 * and costs one spawn per scan — with an active opencode session the db-write
 * watcher retriggers scans faster than they finish, and uncached `ps` calls
 * piled a spawn storm onto the backend. 15s is plenty for a liveness hint.
 */
const LIVE_DIRS_TTL_MS = 15_000;

/**
 * Wall poll cadence. The fs watchers are the fast path, not a complete one: a
 * config dir that gains its first session after startup is watched by nobody, a
 * watcher that errors is dropped and never re-armed (see armWallWatcher), and a
 * transcript scanned mid-write is discarded by listTiles with no later event to
 * bring it back. Sessions started outside SPEXR fell into those gaps and stayed
 * invisible for the life of the process. This tick is the floor under all of
 * them; it shares pushTiles' single-flight, so landing on a running scan is free.
 */
const POLL_INTERVAL_MS = 20_000;

/**
 * How often the name stores are swept for entries that name nothing any more.
 * Far longer than a poll, because the sweep's protection against a scan that
 * came back short is that a session must be missing from two sweeps in a row:
 * spacing them makes a directory that is briefly unreadable a much weaker
 * coincidence than two polls twenty seconds apart would be.
 */
const NAME_PRUNE_INTERVAL_MS = 10 * 60_000;

/**
 * Config-dir discovery freshness floor. Discovery is a `readdirSync` of $HOME
 * plus a `statSync` per `.claude*` entry, and it now sits on the `listTiles`
 * path — which the 400ms-debounced watcher drives, not just the poll. Kept
 * shorter than {@link POLL_INTERVAL_MS} so every poll sees fresh discovery
 * while a burst of watcher events reuses one readdir.
 */
const CONFIG_DIRS_TTL_MS = 10_000;

/** All harnesses the wall can scan; detection decides which are installed. */
const ALL_HARNESSES: HarnessAdapter[] = [claudeHarness, opencodeHarness];

/** One session from any harness, with its owning harness for parse/focus routing. */
interface UnifiedRef {
  harness: HarnessAdapter;
  ref: HarnessSessionRef;
  /** Claude only: the transcript file (bounded read + fs.watch follow). */
  claude?: TranscriptRef;
}

/**
 * Where a name map (sessionId or projectPath → the name the user gave it) is
 * kept. The service loads it once and saves the whole map after every change.
 */
export interface NameStore {
  load(): Promise<Map<string, string>>;
  save(names: Map<string, string>): Promise<void>;
}

/** Constructor seams so the service is unit-testable without a real home dir. */
export interface DarkfactoryDeps {
  /** Fixed list, or a provider re-read on every scan (production discovers per scan). */
  configDirs?: string[] | (() => string[]);
  /** Config dir the launch command actually resumes against (env CLAUDE_CONFIG_DIR). */
  resumableConfigDir?: string;
  /** Account a new session starts under; defaults to `~/.claude`. */
  defaultAccountDir?: string;
  now?: () => number;
  listTranscripts?: () => Promise<UnifiedRef[]>;
  liveProjectDirs?: () => Promise<Set<string> | null>;
  /** Which harnesses are installed; default resolves each binary via PATH. */
  detect?: DetectFn;
  /** opencode storage dir to watch for live tile pushes; undefined → none. */
  opencodeDataDir?: () => string | undefined;
  /** Directory-watch seam (default: node:fs `watch`); tests capture the calls. */
  watchDir?: (dir: string, recursive: boolean, onChange: () => void) => FSWatcher;
  /** Local model used to infer a one-line session description. */
  generator?: DescriptionGenerator;
  /** Sentence encoder for the session index; absent in tests that do not search. */
  embed?: (texts: string[]) => Promise<Float32Array[]>;
  /** The tool counter, shared with the agent pane so a transcript is scanned once. */
  toolCounter?: ToolCounter;
  /** Index location override, so tests never touch the real home directory. */
  sessionIndexPath?: string;
  /** Session-name store override, so tests never touch the real home directory. */
  sessionNamesPath?: string;
  /** Project-name store override, so tests never touch the real home directory. */
  projectNamesPath?: string;
  /**
   * Session-name store; default is the JSON file at {@link sessionNamesPath}.
   * Tests that drive fake timers inject an in-memory one: a real read is I/O
   * those timers cannot advance, so a scan would still be in flight at the next tick.
   */
  sessionNameStore?: NameStore;
  /** Project-name store; default is the JSON file at {@link projectNamesPath}. See {@link sessionNameStore}. */
  projectNameStore?: NameStore;
  /** Directory-existence seam used by the name sweep (default: a `stat` that must say "directory"). */
  dirExists?: (path: string) => Promise<boolean>;
  /** Resume-chain tracker; tests inject one with in-memory file seams. */
  lineage?: SessionLineage;
  /** Working directory → project group resolver; tests inject one with a fake home. */
  projectGroups?: ProjectGroups;
}

/** Per-session bookkeeping from the last scan, for focus/follow. */
interface SessionMeta {
  transcriptPath: string;
  projectPath: string;
  configDir: string;
  state: AgentTile["state"];
  mtimeMs: number;
  /** The harness that owns this session (drives planFocus routing). */
  harnessId: string;
  /** Entry loader from the last scan — summary source for file-less transcripts (opencode). */
  loadEntries?: () => Promise<unknown[]>;
}

/**
 * The ranking half of a hit. Both places that build a `SessionHit` — the tiles
 * the last scan already has, and the archived sessions parsed on demand — go
 * through this, so a new match field cannot reach one and miss the other.
 */
function matchOf({
  score,
  dense,
  lexical,
  terms,
}: RankedSession): Omit<SessionHit, "tile" | "archived"> {
  return { score, dense, lexical, terms };
}

/**
 * The stored name as a spreadable fragment, so both `buildTile` call sites — the
 * wall scan and search's archived branch — attach it the same way, and an
 * unnamed session carries no key at all.
 */
function nameOf(names: Map<string, string>, sessionId: string): { customName?: string } {
  const name = names.get(sessionId);
  return name ? { customName: name } : {};
}

/**
 * The stored project name as a spreadable fragment, the project-level twin of
 * {@link nameOf}. Keyed through {@link projectNameKey} because a transcript's
 * `cwd` and the path the header sends back need not agree on a trailing slash.
 * The first path with a name wins: the group's, then a name the folder itself
 * was given back when the wall grouped by folder.
 */
/**
 * Production directory check for the name sweep. A path that is not a directory
 * — or that cannot be read at all — answers false, which the sweep reads as
 * "gone" only when the parent answered true.
 */
async function defaultDirExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

function projectNameOf(
  names: Map<string, string>,
  ...paths: string[]
): { projectCustomName?: string } {
  for (const path of paths) {
    const name = names.get(projectNameKey(path));
    if (name) return { projectCustomName: name };
  }
  return {};
}

/** Lineage facts for the scanned Claude transcripts; other harnesses write no copies. */
function lineageNodes(parsed: Map<string, { u: UnifiedRef; entries: TurnEntry[] }>): LineageNode[] {
  const nodes: LineageNode[] = [];
  for (const [sessionId, { u, entries }] of parsed) {
    if (u.claude)
      nodes.push(lineageNode(sessionId, u.claude.transcriptPath, u.ref.mtimeMs, entries));
  }
  return nodes;
}

/**
 * Successor → the sessions it took over, newest first, so a name given to an
 * older copy is found before one given to an even older one.
 */
function ancestorsBySuccessor(
  supersededBy: Map<string, string>,
  refs: UnifiedRef[],
): Map<string, string[]> {
  const mtime = new Map(refs.map((u) => [u.ref.sessionId, u.ref.mtimeMs]));
  const out = new Map<string, string[]>();
  for (const [from, to] of supersededBy) out.set(to, [...(out.get(to) ?? []), from]);
  for (const list of out.values()) list.sort((a, b) => (mtime.get(b) ?? 0) - (mtime.get(a) ?? 0));
  return out;
}

/**
 * {@link nameOf}, falling back to the name of a session this one took over: a
 * resume writes a new transcript, and the user's name belongs to the conversation.
 */
function inheritedNameOf(
  names: Map<string, string>,
  sessionId: string,
  ancestors: string[] | undefined,
): { customName?: string } {
  for (const id of [sessionId, ...(ancestors ?? [])]) {
    const name = names.get(id);
    if (name) return { customName: name };
  }
  return {};
}

@injectable()
export class SpexrDarkfactoryBackendService implements SpexrDarkfactoryService {
  private readonly configDirsSource: string[] | (() => string[]);
  private readonly resumableConfigDir: string;
  private readonly defaultAccountDir: string;
  private readonly now: () => number;
  private readonly listTranscripts: () => Promise<UnifiedRef[]>;
  private readonly liveDirs: () => Promise<Set<string> | null>;
  /** Test-injected synchronous detection; absent in production (login-shell probe). */
  private readonly detectSync: DetectFn | undefined;
  /** opencode storage dir (parent of opencode.db) to watch; injected in tests. */
  private readonly opencodeDataDirOf: () => string | undefined;
  /** Directory-watch seam (default: node:fs `watch`); tests capture the calls. */
  private readonly watchDir: (dir: string, recursive: boolean, onChange: () => void) => FSWatcher;
  /** Memoized installed-harness set — resolved lazily so injected seams never spawn a probe. */
  private installedCache?: Promise<HarnessAdapter[]>;
  /** True once setClient armed the wall watchers (guards re-entry). */
  private watching = false;

  private readonly generator: DescriptionGenerator | undefined;
  private client?: SpexrDarkfactoryClient;
  private loopMonitor?: ReturnType<typeof setInterval>;
  /** Periodic rescan timer; the watchers are the fast path, this is the floor. */
  private poll: ReturnType<typeof setInterval> | undefined;
  /** Set while power saving: the periodic rescan stays off, the watchers keep working. */
  private pollPaused = false;
  /** Backend consumers holding the periodic rescan on with no window open (see {@link requestScans}). */
  private scanHolds = 0;
  private readonly wallWatchers: FSWatcher[] = [];
  /** Single-flight push state: while a scan runs, events mark it dirty for one follow-up scan. */
  private scanInFlight = false;
  private scanDirty = false;
  /** TTL cache of the live-process dirs (one `ps` spawn per TTL, not per scan). */
  private liveCache?: { at: number; value: Set<string> | null };
  /** TTL cache of discovered config dirs (one $HOME readdir per TTL, not per scan). */
  private configDirsCache?: { at: number; value: string[] };
  private readonly index = new Map<string, SessionMeta>();
  private readonly scanned = new Emitter<AgentTile[]>();
  /**
   * Metadata for sessions reached through search, not through the scan.
   * `listTiles` clears `index` on every poll, so a hit registered there would
   * stop opening within one interval; this map is owned by the search path and
   * only grows, so a hit the user pinned stays openable after later queries.
   */
  private readonly searchMeta = new Map<string, SessionMeta>();
  /**
   * The tiles the last scan produced, so a hit inside the window is returned
   * as-is rather than re-parsed and re-classified with different inputs.
   */
  private readonly lastTiles = new Map<string, AgentTile>();
  /**
   * The newest completed scan, whole. `lastTiles` is refilled while a scan
   * runs, so it is no snapshot; this is assigned once a scan is done, and
   * only by a scan that started after the one it holds (see scanSeq).
   */
  private snapshot: AgentTile[] = [];
  /** Numbers each listTiles as it starts; scans can overlap (a push, the wall's own refresh). */
  private scanSeq = 0;
  /** The number of the scan {@link snapshot} came from; 0 until one completes. */
  private snapshotSeq = 0;
  /** Finds the transcripts a resume copied into a newer one (see {@link SessionLineage}). */
  private readonly lineage: SessionLineage;
  /** Groups sessions by project rather than by folder (see {@link ProjectGroups}). */
  private readonly projectGroups: ProjectGroups;
  /** Superseded session → the session that took it over, as of the last scan. */
  private supersededBy = new Map<string, string>();
  /**
   * sessionId → transcript mtime of a session the wall never shows (an SDK run,
   * no working directory). A finished SDK run never changes again, so later
   * scans skip its read instead of parsing it every time.
   */
  private readonly unshown = new Map<string, number>();
  /** Transcript path → its first genuine prompt, once found: it never changes. */
  private readonly firstPrompts = new Map<string, string>();
  /**
   * Enumeration is a full transcript scan plus an `opencode db` spawn; a query
   * must not pay for it on every debounce.
   */
  private enumCache?: { at: number; value: UnifiedRef[] };
  /** Per non-Claude harness: its session list, memoized (see harnessSessions). */
  private readonly harnessSessionMemos = new Map<string, () => Promise<HarnessSessionRef[]>>();
  private sessionIndex?: Promise<SessionIndex>;
  private indexing = false;
  private crawlTimer: ReturnType<typeof setTimeout> | undefined;
  /** Tool-call counts by transcript, kept up to date by the index crawl and by each scan for live sessions. */
  private readonly toolCounter: ToolCounter;
  private readonly embed: ((texts: string[]) => Promise<Float32Array[]>) | undefined;
  private readonly sessionIndexPath: string | undefined;
  private readonly sessionNameStore: NameStore;
  private readonly projectNameStore: NameStore;
  /** sessionId → the name the user gave it; loaded once, then kept in step with writes. */
  private sessionNames?: Promise<Map<string, string>>;
  /** The last queued names write; see {@link writeSessionNames}. */
  private sessionNamesWrite: Promise<void> = Promise.resolve();
  /** The last queued index write; see {@link writeSessionIndex}. */
  private sessionIndexWrite: Promise<void> = Promise.resolve();
  /** The last queued rename; renames apply one at a time, so the last one asked for wins everywhere. */
  private renameQueue: Promise<void> = Promise.resolve();
  /** projectPath → the name the user gave it; loaded once, then kept in step with writes. */
  private projectNames?: Promise<Map<string, string>>;
  private readonly dirExists: (path: string) => Promise<boolean>;
  /** When the name stores were last swept; 0 so the first scan opens the first sweep. */
  private lastNamePruneAt = 0;
  /** Named sessions the previous sweep could not find — the second strike the sweep waits for. */
  private missingSessionNames = new Set<string>();
  /** sessionId → { mtimeMs, summary } AI-summary cache, invalidated on transcript change. */
  private readonly summaryCache = new Map<string, { mtimeMs: number; summary: AgentSummary }>();
  /** sessionId → { watcher, cursor, emit } for active read-only follows. */
  private readonly follows = new Map<
    string,
    { watcher: FSWatcher; cursor: FollowCursor | undefined; emit: () => Promise<void> }
  >();
  /**
   * sessionId → incremental link scan of its transcript. The path is kept so a
   * pinned session that has slid out of the latest scan keeps its links.
   */
  private readonly linkScans = new Map<
    string,
    { path: string; cursor: FollowCursor | undefined; links: SessionLink[] }
  >();

  // @unmanaged(): inversify must not manage this optional test seam.
  constructor(@unmanaged() deps?: DarkfactoryDeps) {
    const d = deps ?? {};
    this.configDirsSource = d.configDirs ?? defaultConfigDirs;
    this.now = d.now ?? Date.now; // before currentConfigDirs(), which keys its TTL on it
    this.resumableConfigDir =
      d.resumableConfigDir ??
      process.env.CLAUDE_CONFIG_DIR?.trim() ??
      this.currentConfigDirs()[0] ??
      "";
    this.defaultAccountDir = d.defaultAccountDir ?? defaultAccountDir();
    this.detectSync = d.detect;
    this.opencodeDataDirOf = d.opencodeDataDir ?? defaultOpencodeDataDir;
    this.watchDir =
      d.watchDir ?? ((dir, recursive, onChange) => watch(dir, { recursive }, onChange));
    this.listTranscripts = d.listTranscripts ?? (() => this.defaultListTranscripts());
    this.liveDirs =
      d.liveProjectDirs ??
      (async () => {
        const installed = await this.installed();
        return defaultLiveProjectDirs(
          undefined,
          undefined,
          installed.flatMap((h) => h.processNames()),
        );
      });
    this.toolCounter = d.toolCounter ?? new ToolCounter();
    this.generator = d.generator;
    this.embed = d.embed;
    this.sessionIndexPath = d.sessionIndexPath;
    // An unset path stays undefined, so the stores resolve their default (and
    // its env override) on each call, as they did before the seam existed.
    this.sessionNameStore = d.sessionNameStore ?? {
      load: () => loadSessionNames(d.sessionNamesPath),
      save: (names) => saveSessionNames(names, d.sessionNamesPath),
    };
    this.projectNameStore = d.projectNameStore ?? {
      load: () => loadProjectNames(d.projectNamesPath),
      save: (names) => saveProjectNames(names, d.projectNamesPath),
    };
    this.dirExists = d.dirExists ?? defaultDirExists;
    this.lineage = d.lineage ?? new SessionLineage();
    this.projectGroups = d.projectGroups ?? new ProjectGroups(this.now);
    // Without an encoder the crawl only counts tool calls, which every tile wants.
    this.crawlTimer = setTimeout(() => void this.indexNow().catch(() => {}), FIRST_CRAWL_DELAY_MS);
    this.crawlTimer.unref?.();
  }

  /**
   * The Claude config dirs to scan, re-resolved on every call. Discovery used to
   * run once in the constructor, so an account dir created — or given its first
   * `projects/` — after startup stayed invisible for the life of the process.
   * Production discovery is memoized for {@link CONFIG_DIRS_TTL_MS} so a burst of
   * watcher events costs one $HOME readdir, not one per scan. Tests inject a
   * fixed list (or a provider) through {@link DarkfactoryDeps}.
   */
  private currentConfigDirs(): string[] {
    if (typeof this.configDirsSource !== "function") return this.configDirsSource;
    // An injected provider stays uncached: it is the seam that proves rediscovery
    // happens at all, and a TTL in front of it would hide exactly that.
    if (this.configDirsSource !== defaultConfigDirs) return this.configDirsSource();
    const now = this.now();
    if (this.configDirsCache && now - this.configDirsCache.at < CONFIG_DIRS_TTL_MS) {
      return this.configDirsCache.value;
    }
    const value = this.configDirsSource();
    this.configDirsCache = { at: now, value };
    return value;
  }

  /**
   * Which harnesses are installed, resolved once. Tests inject a synchronous
   * `detect`; in production each harness answers for itself, defaulting to a
   * login-shell `command -v` (opencode lives on the user's PATH, e.g.
   * /opt/homebrew/bin, which the app process may not inherit). Lazy + memoized
   * so injected-seam tests never spawn the probe.
   */
  private installed(): Promise<HarnessAdapter[]> {
    return (this.installedCache ??= this.detectSync
      ? Promise.resolve(installedHarnesses(ALL_HARNESSES, this.detectSync))
      : detectInstalledHarnesses(ALL_HARNESSES));
  }

  /**
   * Two-level AI description (now + overview) of a session, via the local model.
   * Cached by `sessionId + mtime`; returns empty fields when the model is unavailable.
   */
  /**
   * Session metadata from the last scan, falling back to what search resolved.
   * Search hits live outside the scan window, and `listTiles` clears its own map
   * on every poll, so without the fallback an older hit stops opening.
   */
  private meta(sessionId: string): SessionMeta | undefined {
    return this.index.get(sessionId) ?? this.searchMeta.get(sessionId);
  }

  async summarize(sessionId: string): Promise<AgentSummary> {
    const meta = this.meta(sessionId);
    if (!meta) return EMPTY_SUMMARY;
    const cached = this.summaryCache.get(sessionId);
    if (cached && cached.mtimeMs === meta.mtimeMs) return cached.summary;
    // Claude: read the transcript file fresh (bounded head+tail). Opencode has no
    // transcript file — its sessions live in the db — so use the scan's export
    // entries (already loaded and memoized on the indexed ref). Reading the empty
    // path used to hand the model an empty transcript, producing generic output.
    let summary = EMPTY_SUMMARY;
    let entries: TurnEntry[] = [];
    if (meta.transcriptPath) {
      const lines = await readBoundedLines(meta.transcriptPath);
      entries = lines.map(parseLine).filter((e): e is TurnEntry => !!e);
    } else if (meta.loadEntries) {
      entries = ((await meta.loadEntries()) ?? []) as TurnEntry[];
    }
    // Both lines are model-written from real content, via two SEPARATE single-clause
    // asks (the paired ask came back merged/first-person/echoing tool payloads):
    //  - Overview = the session goal grounded in recent progress prose (not a stale
    //    paraphrase of the first prompt; not the full turns digest, which made the
    //    model enumerate actions and overrun the token cap).
    //  - Now = the current task named from the most recent prose ("fixing the token
    //    expiry check") rather than the raw tool call.
    // Recent prose excludes tool chips, keeping the input small and enumeration-free.
    const goal = entries.length > 0 ? sessionGoal(entries) : "";
    const progress =
      entries.length > 0 ? recentAssistantProse(entries, SUMMARY_PROSE_TURNS).join("\n") : "";
    // Deterministic fallback for Now: always factual, used when the model is
    // unavailable, the context is thin, or the model returns nothing.
    let now = entries.length > 0 ? nowActionLine(entries) : "";
    let overview = "";
    // Thin-context guard on the combined goal+progress: below it the small model
    // fabricates rather than summarizes. The goal (real user text) dominates, so a
    // session with a substantial first prompt clears it even when prose is terse.
    const context = `${goal}\n${progress}`;
    if (this.generator?.isAvailable() && context.length >= MIN_SUMMARY_CHARS) {
      const [rawOverview, rawNow] = await Promise.all([
        goal
          ? this.generator.summarize(buildOverviewPrompt(goal, progress), "overview")
          : Promise.resolve(null),
        progress.trim()
          ? this.generator.summarize(buildNowPrompt(progress), "now")
          : Promise.resolve(null),
      ]);
      const modelOverview = rawOverview ? cleanSummaryLine(rawOverview) : "";
      const modelNow = rawNow ? cleanSummaryLine(rawNow) : "";
      if (modelOverview) overview = modelOverview;
      if (modelNow) now = modelNow;
    }
    if (now || overview) summary = { now, overview };
    this.summaryCache.set(sessionId, { mtimeMs: meta.mtimeMs, summary });
    return summary;
  }

  setClient(client: SpexrDarkfactoryClient): void {
    this.client = client;
    this.ensureWatching();
    this.startLoopMonitor();
  }

  /**
   * Diagnostic: log when the backend event loop was blocked well past the tick
   * interval, so a real main-thread stall (vs. a mere websocket drop) is visible
   * and attributable in time. Time asleep is not counted (see
   * {@link createLagProbe}). With SPEXR_LOOP_PROFILE=1 each stall also dumps a
   * .cpuprofile (see {@link stallProfiler}) to attribute the block to a hotspot.
   */
  private startLoopMonitor(): void {
    if (this.loopMonitor) return;
    const lagOf = createLagProbe(1000);
    const dumpProfile = process.env.SPEXR_LOOP_PROFILE ? stallProfiler() : undefined;
    this.loopMonitor = setInterval(() => {
      const lag = lagOf();
      if (lag > 750) {
        console.error(`[darkfactory] backend event loop blocked ~${lag}ms`);
        dumpProfile?.(lag);
      }
    }, 1000);
    this.loopMonitor.unref?.();
  }

  async listTiles(): Promise<AgentTile[]> {
    const seq = ++this.scanSeq;
    const [allRefs, live, names, projectNames] = await Promise.all([
      this.listTranscripts(),
      this.cachedLiveDirs(),
      this.loadNames(),
      this.loadProjectNames(),
    ]);
    const now = this.now();
    const { refs, parsed } = await this.scanWindow(allRefs);
    // Track the newest transcript mtime per project so "working" is attributed
    // to a single session per project.
    const newestByProject = new Map<string, number>();
    for (const u of refs) {
      const cwd = parsed.get(u.ref.sessionId)!.parsed.cwd!;
      const prev = newestByProject.get(cwd);
      if (prev === undefined || u.ref.mtimeMs > prev) newestByProject.set(cwd, u.ref.mtimeMs);
    }
    const ancestors = ancestorsBySuccessor(this.supersededBy, allRefs);

    this.index.clear();
    this.lastTiles.clear();
    const tiles: AgentTile[] = [];
    // Iterate refs (not the parse map) so tile order stays recency-based, not completion-order.
    for (const u of refs) {
      const item = parsed.get(u.ref.sessionId);
      if (!item) continue;
      const { entries, parsed: p } = item;
      const cwd = p.cwd!;
      const ref = u.ref;
      const isNewest = newestByProject.get(cwd) === ref.mtimeMs;
      const { state, needsYou, needsYouCertain } = classifySession(
        cwd,
        ref.mtimeMs,
        isNewest,
        live,
        now,
        entries,
        p.permissionMode,
      );
      this.index.set(ref.sessionId, {
        transcriptPath: u.claude?.transcriptPath ?? "",
        projectPath: cwd,
        configDir: u.claude?.configDir ?? "",
        state,
        mtimeMs: ref.mtimeMs,
        harnessId: u.harness.id,
        loadEntries: ref.loadEntries,
      });
      const group = await this.projectGroups.resolve(cwd);
      const tile = buildTile({
        sessionId: ref.sessionId,
        harness: u.harness.id,
        transcriptPath: u.claude?.transcriptPath ?? "",
        projectPath: cwd,
        group,
        mtimeMs: ref.mtimeMs,
        entries,
        parsed: p,
        state,
        needsYou,
        needsYouCertain,
        hashToIndex,
        ...this.toolCountOf(u.claude?.transcriptPath),
        ...inheritedNameOf(names, ref.sessionId, ancestors.get(ref.sessionId)),
        ...projectNameOf(projectNames, group.path, cwd),
        ...(ancestors.has(ref.sessionId) ? { supersedes: ancestors.get(ref.sessionId)! } : {}),
      });
      this.lastTiles.set(ref.sessionId, tile);
      tiles.push(tile);
    }
    this.refreshLiveToolCounts(tiles);
    // Evict AI-summary entries for sessions that no longer exist on disk, so the
    // cache tracks live sessions instead of growing unbounded over the process life.
    for (const id of this.summaryCache.keys()) {
      if (!this.index.has(id)) this.summaryCache.delete(id);
    }
    // The names on disk get the same treatment, on a much longer clock. A failed
    // sweep must not fail the scan: the wall is what the user asked for.
    await this.pruneNames(allRefs).catch(() => {});
    // An older scan that finishes after a newer one must not take the snapshot back.
    if (seq > this.snapshotSeq) {
      this.snapshot = tiles;
      this.snapshotSeq = seq;
    }
    this.scanned.fire(tiles);
    return tiles;
  }

  /**
   * Before any scan has completed there is nothing to hand back, and nothing
   * may be scanning: setClient only starts the 20s poll, and the folder
   * watcher is inert on Linux. So the first read starts the shared
   * single-flight push, unless one is already running, and its tiles reach
   * the caller through onTilesChanged. The caller never scans.
   */
  async currentTiles(): Promise<AgentTile[]> {
    if (this.snapshotSeq === 0 && !this.scanInFlight) void this.pushTiles();
    return [...this.snapshot];
  }

  /**
   * The sessions the wall shows, newest first, at most {@link RECENT_LIMIT}.
   * Reads the newest transcripts a batch at a time — reading all of history
   * stalled the event loop — skipping SDK runs and sessions a newer resume
   * copy took over, so neither pushes real work off the wall.
   */
  private async scanWindow(allRefs: UnifiedRef[]): Promise<{
    refs: UnifiedRef[];
    parsed: Map<string, { u: UnifiedRef; entries: TurnEntry[]; parsed: ParsedTranscript }>;
  }> {
    const sorted = [...allRefs].sort((a, b) => b.ref.mtimeMs - a.ref.mtimeMs).slice(0, SCAN_REACH);
    const parsed = new Map<
      string,
      { u: UnifiedRef; entries: TurnEntry[]; parsed: ParsedTranscript }
    >();
    let superseded = new Map<string, string>();
    for (let at = 0; at < sorted.length; at += RECENT_LIMIT) {
      // Parses run concurrently (bounded) — sequential parsing serialized ~60
      // harness calls, which for opencode is one CLI spawn per session (~30s total).
      await forEachConcurrent(sorted.slice(at, at + RECENT_LIMIT), PARSE_CONCURRENCY, async (u) => {
        const { sessionId, mtimeMs } = u.ref;
        if (this.unshown.get(sessionId) === mtimeMs) return;
        const p = await u.harness.parseTranscript(u.ref);
        // No real project path, or an SDK / one-shot subagent session → not followable.
        if (!p.cwd || !p.interactive) {
          this.unshown.set(sessionId, mtimeMs);
          return;
        }
        this.unshown.delete(sessionId);
        const entries = (await u.ref.loadEntries()) as TurnEntry[];
        parsed.set(sessionId, { u, entries, parsed: await this.withGoal(u, p) });
      });
      superseded = await this.lineage.superseded(lineageNodes(parsed));
      if (parsed.size - superseded.size >= RECENT_LIMIT) break;
    }
    const reached = new Set(sorted.map((u) => u.ref.sessionId));
    for (const id of this.unshown.keys()) if (!reached.has(id)) this.unshown.delete(id);
    const paths = new Set(sorted.map((u) => u.claude?.transcriptPath));
    for (const path of this.firstPrompts.keys())
      if (!paths.has(path)) this.firstPrompts.delete(path);
    this.supersededBy = superseded;
    // Iterate the sorted refs (not the parse map) so order stays recency-based, not completion-order.
    const refs = sorted
      .filter((u) => parsed.has(u.ref.sessionId) && !superseded.has(u.ref.sessionId))
      .slice(0, RECENT_LIMIT);
    return { refs, parsed };
  }

  /**
   * The parse, with a goal even when the bounded read found no prompt at all:
   * session-start hook output can run past the head read, and a long run of
   * tool calls fills the tail. The first prompt is then read from further in.
   */
  private async withGoal(u: UnifiedRef, p: ParsedTranscript): Promise<ParsedTranscript> {
    const path = u.claude?.transcriptPath;
    if (p.goal || p.lastPrompt || !path) return p;
    let goal = this.firstPrompts.get(path);
    if (goal === undefined) {
      goal = await readFirstPrompt(path);
      if (goal) this.firstPrompts.set(path, goal);
    }
    return goal ? { ...p, goal } : p;
  }

  /** Each finished scan's tiles, for backend consumers (the plant schedule's opencode tasks). */
  onScanned(listener: (tiles: AgentTile[]) => void): () => void {
    const d = this.scanned.event(listener);
    return () => d.dispose();
  }

  /**
   * Keep the periodic rescan running while a backend consumer (a scheduled
   * opencode task) needs fresh tiles, even with no window open. Every holder
   * shares the wall's one single-flight ticker, which still pauses for power
   * saving; each extra `opencode db` query would re-trigger the wall's own
   * watcher. Returns the release, which is idempotent.
   */
  requestScans(): () => void {
    this.scanHolds++;
    this.startPolling();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.scanHolds = Math.max(0, this.scanHolds - 1);
      if (this.scanHolds === 0 && !this.watching) this.stopPolling();
    };
  }

  /** Session ids the last scan knew. */
  knownSessionIds(): Set<string> {
    return new Set(this.index.keys());
  }

  /** A scanned session's entries through the loader the scan kept; [] when unknown. */
  async scanEntries(sessionId: string): Promise<unknown[]> {
    return (
      (await this.meta(sessionId)
        ?.loadEntries?.()
        .catch(() => [])) ?? []
    );
  }

  /**
   * Drop stored names that no longer name anything — a session whose transcript
   * the user deleted, a project whose folder is gone. Without this a name is
   * kept for the life of the machine, since nothing else ever revisits the file.
   *
   * Runs on the full enumeration, not the {@link RECENT_LIMIT} slice the wall
   * renders: judging by the slice would drop the name of every session older
   * than the sixty most recent. See {@link staleSessionNames} for why a single
   * absence is not enough to delete anything.
   *
   * The clock it keeps is one of successful scans, not of wall time: a scan
   * that threw never reaches here, which is the intended silence — with no
   * enumeration there is nothing to judge names against.
   */
  private async pruneNames(allRefs: UnifiedRef[]): Promise<void> {
    const now = this.now();
    if (now - this.lastNamePruneAt < NAME_PRUNE_INTERVAL_MS) return;
    this.lastNamePruneAt = now;

    const [names, projectNames] = await Promise.all([this.loadNames(), this.loadProjectNames()]);

    const enumerated = new Set(allRefs.map((u) => u.ref.sessionId));
    const { drop, missingNow } = staleSessionNames(names, enumerated, this.missingSessionNames);
    this.missingSessionNames = missingNow;
    if (drop.length > 0) {
      for (const id of drop) names.delete(id);
      await this.writeSessionNames(names);
    }

    const gone = staleProjectNames(
      projectNames,
      await this.projectDirState([...projectNames.keys()]),
    );
    if (gone.length > 0) {
      for (const path of gone) projectNames.delete(path);
      await this.projectNameStore.save(projectNames);
    }
  }

  /**
   * Whether each named project — and its parent folder — is still on disk. The
   * parent is what tells a deleted project from an unreachable one: an unplugged
   * volume takes the parent with it, and a name there is not the user's doing.
   */
  private async projectDirState(
    paths: string[],
  ): Promise<Map<string, { exists: boolean; parentExists: boolean }>> {
    const state = new Map<string, { exists: boolean; parentExists: boolean }>();
    await Promise.all(
      paths.map(async (path) => {
        const [exists, parentExists] = await Promise.all([
          this.dirExists(path),
          this.dirExists(dirname(path)),
        ]);
        state.set(path, { exists, parentExists });
      }),
    );
    return state;
  }

  /**
   * The Claude accounts a new session can be started under. Discovery re-runs
   * here (see currentConfigDirs), so an account added after startup shows up as
   * soon as the wall asks again — there is no push channel for this list.
   *
   * Marked against the default account rather than `resumableConfigDir`: SPEXR
   * is often launched from a shell that exports CLAUDE_CONFIG_DIR, and that
   * value would otherwise label the launcher's "(default)" — and pre-select it —
   * with an account no new session would have used.
   */
  async listConfigDirs(): Promise<ClaudeConfigDir[]> {
    return describeConfigDirs(this.currentConfigDirs(), this.defaultAccountDir);
  }

  /**
   * Bring the session index up to date; at most one crawl runs at a time. Also
   * callable directly, which is how tests index without waiting for the timer.
   */
  async indexNow(): Promise<void> {
    if (this.indexing) return;
    if (!this.embed) {
      // No encoder (no model): nothing to index, but the tool counts are still due.
      this.indexing = true;
      try {
        if (await syncToolCounts(this.toolCounter, await this.indexableSessions()))
          void this.pushTiles();
      } finally {
        this.indexing = false;
      }
      return;
    }
    this.indexing = true;
    try {
      const index = await this.loadIndex();
      await runSessionIndex({
        index,
        embed: this.embed,
        list: () => this.indexableSessions(),
        save: (i) => this.writeSessionIndex(i),
        onProgress: (done, total) => this.client?.onSessionIndexProgress(done, total),
        counter: this.toolCounter,
        onToolCounts: () => void this.pushTiles(),
      });
    } finally {
      this.indexing = false;
    }
  }

  async searchSessions(query: string): Promise<SessionHit[]> {
    if (!query.trim() || !this.embed) return [];
    const index = await this.loadIndex();
    if (index.size === 0) return [];

    const expanded = expandQuery(query);
    const [vector] = await this.embed([expanded]);
    if (!vector) return [];
    // A resume copy stands for the newest copy; copies older than the scan's reach stay as they are.
    const supersededBy = this.supersededBy;
    const ranked = rankSessions(index, vector, expanded, (id) => supersededBy.get(id) ?? id);
    if (ranked.length === 0) return [];

    // A hit the last scan already rendered is returned as that scan built it —
    // re-classifying it here would feed classifySession different inputs and
    // could demote a live session. Only sessions outside the window are parsed,
    // and only the hits among them, never the whole index.
    // The whole ranking is carried, not just the score: the archived branch
    // below builds its hits in a separate pass and needs the same match detail.
    const scored = new Map(ranked.map((r) => [r.sessionId, r]));
    const hits: SessionHit[] = [];
    const archived: string[] = [];
    for (const r of ranked) {
      const tile = this.lastTiles.get(r.sessionId);
      if (tile) hits.push({ tile, ...matchOf(r), archived: false });
      else archived.push(r.sessionId);
    }

    if (archived.length > 0) {
      const refs = new Map((await this.cachedTranscripts()).map((u) => [u.ref.sessionId, u]));
      const [live, names, projectNames] = await Promise.all([
        this.cachedLiveDirs(),
        this.loadNames(),
        this.loadProjectNames(),
      ]);
      const now = this.now();
      const built: SessionHit[] = [];
      await fanOut(archived, PARSE_CONCURRENCY, async (sessionId) => {
        const u = refs.get(sessionId);
        if (!u) return; // indexed but gone from disk; the next crawl drops it
        const p = await this.withGoal(u, await u.harness.parseTranscript(u.ref));
        if (!p.cwd || !p.interactive) return;
        const entries = (await u.ref.loadEntries()) as TurnEntry[];
        const { state, needsYou, needsYouCertain } = classifySession(
          p.cwd,
          u.ref.mtimeMs,
          false, // outside the scan window, so never its project's newest
          live,
          now,
          entries,
          p.permissionMode,
        );
        this.searchMeta.set(sessionId, {
          transcriptPath: u.claude?.transcriptPath ?? "",
          projectPath: p.cwd,
          configDir: u.claude?.configDir ?? "",
          state,
          mtimeMs: u.ref.mtimeMs,
          harnessId: u.harness.id,
          loadEntries: u.ref.loadEntries,
        });
        const group = await this.projectGroups.resolve(p.cwd);
        built.push({
          tile: buildTile({
            sessionId,
            harness: u.harness.id,
            transcriptPath: u.claude?.transcriptPath ?? "",
            projectPath: p.cwd,
            group,
            mtimeMs: u.ref.mtimeMs,
            entries,
            parsed: p,
            state,
            needsYou,
            needsYouCertain,
            hashToIndex,
            ...this.toolCountOf(u.claude?.transcriptPath),
            ...nameOf(names, sessionId),
            ...projectNameOf(projectNames, group.path, p.cwd),
          }),
          ...matchOf(scored.get(sessionId)!),
          archived: true,
        });
      });
      hits.push(...built);
    }

    hits.sort((a, b) => b.score - a.score);
    return hits;
  }

  /** Enumeration, cached briefly: one query must not rescan every transcript. */
  private async cachedTranscripts(): Promise<UnifiedRef[]> {
    const now = this.now();
    if (this.enumCache && now - this.enumCache.at < ENUM_TTL_MS) return this.enumCache.value;
    const value = await this.listTranscripts();
    this.enumCache = { at: now, value };
    return value;
  }

  /** `{ toolCount }` for a transcript the counter has scanned, else nothing: a tile never waits on a scan. */
  private toolCountOf(transcriptPath: string | undefined): { toolCount?: number } {
    const count = transcriptPath ? this.toolCounter.cached(transcriptPath) : undefined;
    return count === undefined ? {} : { toolCount: count };
  }

  /**
   * Keep the counts of sessions that are running current: they grow between
   * crawls. Only reads what each file gained, and hands the wall fresh tiles
   * when a count moved; the push scans again, finds nothing new and stops.
   */
  private refreshLiveToolCounts(tiles: readonly AgentTile[]): void {
    const live = tiles.filter((t) => t.state === "working" && t.transcriptPath);
    if (live.length === 0) return;
    void countSessions(this.toolCounter, live)
      .then((changed) => (changed ? this.pushTiles() : undefined))
      .catch(() => undefined);
  }

  /** The enumerated sessions, flattened into what the crawl needs. */
  private async indexableSessions(): Promise<IndexableSession[]> {
    const [refs, names] = await Promise.all([this.cachedTranscripts(), this.loadNames()]);
    return refs.map((u) => ({
      sessionId: u.ref.sessionId,
      harness: u.harness.id,
      transcriptPath: u.claude?.transcriptPath ?? "",
      configDir: u.claude?.configDir ?? "",
      mtimeMs: u.ref.mtimeMs,
      loadEntries: u.ref.loadEntries,
      parse: () => u.harness.parseTranscript(u.ref),
      ...(u.claude ? { readGoalHead: () => readFirstPrompt(u.claude!.transcriptPath) } : {}),
      ...nameOf(names, u.ref.sessionId),
    }));
  }

  /**
   * Save the session names, one write at a time: the store writes through a
   * temporary file with a fixed name, so two overlapping saves (a schedule
   * naming several sessions at once) raced on it and one failed with ENOENT.
   * A failed write does not block the ones queued after it.
   */
  private writeSessionNames(names: Map<string, string>): Promise<void> {
    const next = this.sessionNamesWrite.then(() => this.sessionNameStore.save(names));
    this.sessionNamesWrite = next.catch(() => undefined);
    return next;
  }

  private loadNames(): Promise<Map<string, string>> {
    if (!this.sessionNames) this.sessionNames = this.sessionNameStore.load();
    return this.sessionNames;
  }

  private loadProjectNames(): Promise<Map<string, string>> {
    if (!this.projectNames) this.projectNames = this.projectNameStore.load();
    return this.projectNames;
  }

  /**
   * Name a session, or clear the name when `name` is blank. The tiles the last
   * scan produced are patched in place and pushed, so the card renames now
   * rather than at the next poll — and every window sees it, not just the one
   * that asked.
   */
  async renameSession(sessionId: string, name: string): Promise<void> {
    const next = this.renameQueue.then(() => this.applyRename(sessionId, name));
    this.renameQueue = next.catch(() => undefined);
    return next;
  }

  /** One rename, applied to the names file, the search index and the last tiles. */
  private async applyRename(sessionId: string, name: string): Promise<void> {
    const names = await this.loadNames();
    const trimmed = name.trim().slice(0, MAX_SESSION_NAME_CHARS);
    if (trimmed) names.set(sessionId, trimmed);
    else names.delete(sessionId);
    await this.writeSessionNames(names);
    // A name the user just typed has served no strikes. Without this, naming a
    // session the scan cannot see — one whose transcript is not written yet —
    // between two sweeps would count as the second strike and delete it.
    this.missingSessionNames.delete(sessionId);

    await this.reindexName(sessionId, trimmed);

    const tile = this.lastTiles.get(sessionId);
    if (!tile) return;
    const { customName: _dropped, ...rest } = tile;
    this.lastTiles.set(sessionId, trimmed ? { ...rest, customName: trimmed } : rest);
    this.client?.onTilesChanged([...this.lastTiles.values()]);
  }

  /**
   * Name a project, or clear the name when `name` is blank. Every tile of the
   * project is patched, not just one: the name stands on the group header and on
   * each of its cards, so renaming one member would show the wall two names for
   * the same project until the next scan.
   *
   * The search index is left alone. A project name is a label on the wall, not
   * part of what a session says it did — reindexing would rebuild every record
   * of the project for a string no query is asked to match.
   */
  async renameProject(projectPath: string, name: string): Promise<void> {
    const names = await this.loadProjectNames();
    const key = projectNameKey(projectPath);
    const trimmed = name.trim().slice(0, MAX_PROJECT_NAME_CHARS);
    if (trimmed) names.set(key, trimmed);
    else names.delete(key);
    await this.projectNameStore.save(names);

    let changed = false;
    for (const [sessionId, tile] of this.lastTiles) {
      if (projectNameKey(tile.groupPath ?? tile.projectPath) !== key) continue;
      const { projectCustomName: _dropped, ...rest } = tile;
      this.lastTiles.set(sessionId, trimmed ? { ...rest, projectCustomName: trimmed } : rest);
      changed = true;
    }
    if (changed) this.client?.onTilesChanged([...this.lastTiles.values()]);
  }

  /**
   * Make a renamed session findable by its new name straight away. The crawl
   * would not: it skips a session whose transcript mtime has not moved, and a
   * rename touches no transcript. Only this one record is rebuilt — its lexical
   * half from the new text, its vector re-encoded when an encoder is available.
   * Without one, the record is marked stale so the next crawl re-encodes it,
   * which leaves the name searchable lexically in the meantime.
   */
  private async reindexName(sessionId: string, name: string): Promise<void> {
    // Loaded rather than skipped when cold: an index sitting on disk unread would
    // otherwise keep the old name until something else touched the transcript,
    // because the crawl skips a session whose mtime has not moved.
    const index = await this.loadIndex();
    const existing = index.get(sessionId);
    if (!existing) return; // not indexed yet → the next crawl builds it named

    const { customName: _dropped, ...rest } = existing;
    const record: SessionRecord = name ? { ...rest, customName: name } : rest;
    record.docHash = hashDoc(indexedText(record));
    if (this.embed) {
      const [vector] = await this.embed([indexedText(record)]);
      if (vector) record.vector = vector;
    } else {
      record.mtimeMs = 0; // no encoder here: let the next crawl rebuild the vector
    }
    index.upsert(record);
    await this.writeSessionIndex(index);
  }

  /** Save the search index one write at a time, for the same fixed-temp-file reason as {@link writeSessionNames}. */
  private writeSessionIndex(index: SessionIndex): Promise<void> {
    const next = this.sessionIndexWrite.then(() => saveSessionIndex(index, this.sessionIndexPath));
    this.sessionIndexWrite = next.catch(() => undefined);
    return next;
  }

  private loadIndex(): Promise<SessionIndex> {
    if (!this.sessionIndex) this.sessionIndex = loadSessionIndex(this.sessionIndexPath);
    return this.sessionIndex;
  }

  async planFocus(sessionId: string): Promise<FocusPlan> {
    const meta = this.meta(sessionId);
    const projectPath = meta?.projectPath ?? "";
    const configDir = meta?.configDir ?? "";
    // A WORKING session always opens read-only, on every harness: resuming it
    // would attach to (Claude) or risk disturbing the running session, and the
    // decision to fork is an explicit "Fork & continue" action in the pinned
    // card, never an automatic side effect of opening the tile. A session also
    // opens read-only when it lives in a config dir the launch command can't
    // resume against. Opencode has no per-account config dir (always resumable)
    // and no read-only follow yet (Slice 5), so its read-only view carries the
    // fork CTA with an empty transcript until then.
    const opencode = meta?.harnessId === "opencode";
    const resumable = !!meta && (opencode || meta.configDir === this.resumableConfigDir);
    const kind = meta?.state === "working" || !resumable ? "readonly-follow" : "resume-terminal";
    return { sessionId, projectPath, configDir, kind };
  }

  async startFollow(sessionId: string): Promise<void> {
    const existing = this.follows.get(sessionId);
    if (existing) {
      // Asked again by a window that reloaded: its view is empty while this
      // follow kept running, so send the current tail once more.
      existing.cursor = undefined;
      await existing.emit();
      return;
    }
    const meta = this.meta(sessionId);
    if (!meta) return;
    const emit = async (): Promise<void> => {
      const entry = this.follows.get(sessionId);
      if (!entry) return;
      const { lines: fresh, cursor } = await readFollowChunk(
        meta.transcriptPath,
        entry.cursor,
        FOLLOW_TAIL_BYTES,
      );
      entry.cursor = cursor;
      if (fresh.length === 0) return;
      const entries = fresh.map(parseLine).filter((e): e is TurnEntry => !!e);
      const events = buildFollowEvents(entries, FOLLOW_EVENTS);
      if (events.length) this.client?.onFollowChunk(sessionId, events);
    };
    let watcher: FSWatcher;
    try {
      watcher = watch(
        meta.transcriptPath,
        debounce(() => void emit().catch(() => {}), 250),
      );
    } catch {
      return; // transcript vanished (or no file-backed transcript — opencode, Slice 5)
    }
    // A watcher that fails after establishment emits `error`; unhandled, that
    // throws out of the backend. Drop the follow instead — stopFollow and a
    // later startFollow both stay correct against an absent entry.
    watcher.on("error", () => {
      void this.stopFollow(sessionId);
    });
    this.follows.set(sessionId, { watcher, cursor: undefined, emit });
    await emit(); // send the current tail immediately
  }

  async listSessionLinks(sessionId: string): Promise<SessionLink[]> {
    const known = this.linkScans.get(sessionId);
    const path = this.meta(sessionId)?.transcriptPath || known?.path;
    if (!path) return [];
    const { lines, cursor } = await readFollowChunk(path, known?.cursor, LINK_SCAN_TAIL_BYTES);
    const fresh = extractLinks(lines.map(parseLine).filter((e): e is TurnEntry => !!e));
    const freshUrls = new Set(fresh.map((l) => l.url));
    const links = [...fresh, ...(known?.links ?? []).filter((l) => !freshUrls.has(l.url))];
    this.linkScans.set(sessionId, { path, cursor, links });
    return links;
  }

  async stopFollow(sessionId: string): Promise<void> {
    const entry = this.follows.get(sessionId);
    if (entry) {
      entry.watcher.close();
      this.follows.delete(sessionId);
    }
  }

  private ensureWatching(): void {
    if (this.watching) return;
    this.watching = true;
    const onChange = debounce(() => {
      void this.pushTiles();
    }, 400);
    for (const dir of this.currentConfigDirs()) {
      try {
        // NOTE: `recursive` is implemented only on macOS and Windows; on Linux it
        // throws and is swallowed here, so live push-refresh is inert there (the
        // wall still refreshes on its own listTiles calls). Known follow-up.
        this.wallWatchers.push(this.armWallWatcher(projectsDirOf(dir), true, onChange));
      } catch {
        /* directory missing (or recursive unsupported) → no live push for it */
      }
    }
    void this.armOpencodeWatch(onChange);
    this.startPolling();
  }

  /**
   * Periodic full rescan, the safety net under the watchers (see
   * {@link POLL_INTERVAL_MS}), run while a window is watching or a backend
   * consumer holds it ({@link requestScans}). A tick landing on an in-flight
   * scan is skipped: that scan's tiles are fresh enough.
   */
  private startPolling(): void {
    if (this.poll || this.pollPaused || (!this.watching && this.scanHolds === 0)) return;
    this.poll = setInterval(() => {
      if (!this.scanInFlight) void this.pushTiles();
    }, POLL_INTERVAL_MS);
    this.poll.unref?.();
  }

  /** Clear the periodic rescan timer, if one runs. */
  private stopPolling(): void {
    if (!this.poll) return;
    clearInterval(this.poll);
    this.poll = undefined;
  }

  /**
   * Watch a wall directory with its `error` event handled. An FSWatcher that
   * fails after being established emits `error`, and an unhandled `error` on
   * an EventEmitter throws out of the backend process. The wall degrades to
   * refreshing on its own `listTiles` calls, which is what an unwatchable
   * directory already does.
   */
  private armWallWatcher(dir: string, recursive: boolean, onChange: () => void): FSWatcher {
    const watcher = this.watchDir(dir, recursive, onChange);
    watcher.on("error", () => {
      try {
        watcher.close();
      } catch {
        /* already closed */
      }
      const i = this.wallWatchers.indexOf(watcher);
      if (i >= 0) this.wallWatchers.splice(i, 1);
    });
    return watcher;
  }

  /**
   * opencode keeps every session in one SQLite db (per-slice spike R1) — there
   * is no per-session file to tail — so the wall watches the db's parent data
   * dir instead: an OS notification on the directory, never an open of the db
   * itself. Armed only when opencode is installed; detection is async, so this
   * lands a tick after the Claude watchers and shares their debounced push.
   * Non-recursive on purpose: the db and its -wal/-shm siblings live directly
   * in the data dir, and this keeps Linux inotify working (see NOTE above).
   */
  private async armOpencodeWatch(onChange: () => void): Promise<void> {
    const installed = await this.installed();
    if (!this.watching) return; // disposed while detection was in flight
    if (!installed.some((h) => h.id === "opencode")) return;
    const dir = this.opencodeDataDirOf();
    if (!dir) return;
    try {
      this.wallWatchers.push(this.armWallWatcher(dir, false, onChange));
    } catch {
      /* directory missing → no live push for it */
    }
  }

  /**
   * Push a fresh tile snapshot, single-flight. An active opencode session can
   * fire the db watcher faster than a scan finishes; without coalescing each
   * event queued another full scan, so scans piled up and their `ps`/`opencode`
   * spawns stacked into a process-spawn storm. Here at most one scan runs at a
   * time; events arriving mid-scan only mark it dirty, so at most one follow-up
   * scan is queued no matter how many events land.
   */
  private async pushTiles(): Promise<void> {
    if (!this.client && this.scanHolds === 0) return;
    this.scanDirty = true;
    if (this.scanInFlight) return;
    this.scanInFlight = true;
    try {
      while (this.scanDirty) {
        this.scanDirty = false;
        try {
          const tiles = await this.listTiles();
          this.client?.onTilesChanged(tiles);
        } catch {
          /* transient scan failure → skip this tick */
        }
      }
    } finally {
      this.scanInFlight = false;
    }
  }

  /**
   * Live-process dirs with a TTL: each miss spawns `ps`, and scans re-run far
   * more often than liveness changes. Keyed on the injected clock so tests can
   * drive expiry deterministically.
   */
  private async cachedLiveDirs(): Promise<Set<string> | null> {
    const now = this.now();
    if (this.liveCache && now - this.liveCache.at < LIVE_DIRS_TTL_MS) return this.liveCache.value;
    const value = await this.liveDirs();
    this.liveCache = { at: now, value };
    return value;
  }

  /**
   * A non-Claude harness's session list, re-read at most once per
   * {@link HARNESS_SESSIONS_TTL_MS}. The refs carry their memoized transcript
   * loaders, so `opencode export` is not re-run within the window either.
   */
  private harnessSessions(h: HarnessAdapter): () => Promise<HarnessSessionRef[]> {
    let memo = this.harnessSessionMemos.get(h.id);
    if (!memo) {
      memo = memoizeFor(HARNESS_SESSIONS_TTL_MS, this.now, () => h.listSessions());
      this.harnessSessionMemos.set(h.id, memo);
    }
    return memo;
  }

  /** Merge every installed harness's session list (Claude: disk walk, opencode: db query). */
  private async defaultListTranscripts(): Promise<UnifiedRef[]> {
    const out: UnifiedRef[] = [];
    const installed = await this.installed();
    if (installed.includes(claudeHarness)) {
      const claudeRefs = await scanClaudeTranscripts(this.currentConfigDirs());
      for (const r of claudeRefs) {
        out.push({
          harness: claudeHarness,
          ref: {
            sessionId: r.sessionId,
            projectPath: "", // resolved from the transcript's cwd at parse time (as today)
            mtimeMs: r.mtimeMs,
            loadEntries: once(async () => {
              const lines = await readBoundedLines(r.transcriptPath);
              return lines.map(parseLine).filter((e): e is TurnEntry => !!e);
            }),
          },
          claude: r,
        });
      }
    }
    for (const h of installed) {
      if (h.id === "claude") continue;
      const refs = await this.harnessSessions(h)();
      for (const ref of refs) out.push({ harness: h, ref });
    }
    return out;
  }

  /**
   * Stop or restart the periodic rescan, for power saving. The directory
   * watchers stay armed, so the wall still follows the sessions that write;
   * only the safety-net full scan (with its `ps` and `lsof` runs) pauses.
   */
  setPollingPaused(paused: boolean): void {
    this.pollPaused = paused;
    if (paused) this.stopPolling();
    else this.startPolling();
  }

  dispose(): void {
    this.watching = false;
    if (this.loopMonitor) clearInterval(this.loopMonitor);
    this.scanHolds = 0;
    if (this.crawlTimer) clearTimeout(this.crawlTimer);
    this.crawlTimer = undefined;
    this.stopPolling();
    for (const w of this.wallWatchers) w.close();
    this.wallWatchers.length = 0;
    for (const { watcher } of this.follows.values()) watcher.close();
    this.follows.clear();
  }
}

function parseLine(line: string): TurnEntry | undefined {
  try {
    return JSON.parse(line) as TurnEntry;
  } catch {
    return undefined;
  }
}

/**
 * Whether `bin` resolves on the user's login-shell PATH. Runs the same kind of
 * login+interactive shell the resume terminals use, so detection matches where
 * the resume actually finds the binary (e.g. /opt/homebrew/bin for opencode,
 * which the Electron backend's own PATH may not include). `bin` comes from the
 * hardcoded harness list, never user input.
 */
function commandExists(bin: string): Promise<boolean> {
  const shell = process.env.SHELL || "/bin/zsh";
  return new Promise((resolve) => {
    execFile(shell, ["-lic", `command -v ${bin}`], { timeout: 5000 }, (err, stdout) => {
      resolve(!err && stdout.trim().length > 0);
    });
  });
}

/**
 * Which of `adapters` are installed. The rule is uniform — each harness answers
 * for itself, falling back to a login-shell `command -v <id>` — so the detector
 * carries no knowledge of any particular harness.
 */
export async function detectInstalledHarnesses(
  adapters: HarnessAdapter[],
): Promise<HarnessAdapter[]> {
  const flags = await Promise.all(adapters.map((a) => a.isInstalled?.() ?? commandExists(a.id)));
  return adapters.filter((_, i) => flags[i]);
}

/**
 * opencode's storage dir — the parent of its single `opencode.db` — where every
 * session write lands. Follows opencode's XDG convention (verified against
 * `opencode debug paths`); watched by the wall for live tile pushes.
 */
export function defaultOpencodeDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_DATA_HOME?.trim();
  return xdg ? join(xdg, "opencode") : join(homedir(), ".local", "share", "opencode");
}

/**
 * Continuous CPU profiler for stall attribution: runs from watchdog start and,
 * each time the watchdog fires, dumps the profile collected so far to the system
 * temp dir (open in DevTools or Speedscope to find the synchronous hotspot),
 * then restarts to capture the next stall. Opt-in via SPEXR_LOOP_PROFILE=1.
 */
function stallProfiler(): ((lagMs: number) => void) | undefined {
  try {
    const session = new InspectorSession();
    session.connect();
    session.post("Profiler.enable");
    session.post("Profiler.start");
    return (lagMs: number): void => {
      session.post("Profiler.stop", (err, params) => {
        if (err || !params) return;
        const file = join(tmpdir(), `spexr-stall-${Math.round(lagMs)}ms-${Date.now()}.cpuprofile`);
        void writeFile(file, JSON.stringify(params.profile)).then(() =>
          console.error(`[darkfactory] stall profile → ${file}`),
        );
        session.post("Profiler.start"); // keep capturing the next stall
      });
    };
  } catch {
    return undefined; // inspector unavailable → watchdog keeps logging only
  }
}

/** Stable 32-bit string hash mapped into [0, n). */
export function hashToIndex(s: string, n: number): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % n;
}

function debounce<T extends (...a: never[]) => void>(fn: T, ms: number): T {
  let t: ReturnType<typeof setTimeout> | undefined;
  return ((...a: Parameters<T>) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  }) as T;
}
