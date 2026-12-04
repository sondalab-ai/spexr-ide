import type { AgentTile, AgentState } from "../../common/darkfactory-protocol.js";
import { MAX_SESSION_NAME_CHARS } from "../../common/darkfactory-protocol.js";
import { normalizeProjectPath } from "../project/project-switch-targets.js";

/** Coarse "time ago" bucket for a past epoch-ms timestamp. */
export function relativeTime(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

/** A clock time, `14:03:27`, in the user's zone: the agent log's stamp before a line. */
export function formatClock(ms: number): string {
  const d = new Date(ms);
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** The local calendar day of a time, as a key that changes at midnight. */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** The separator the agent log draws when the day changes: `Fri 9 Oct`. */
export function formatDay(ms: number): string {
  return new Date(ms).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

/** Human label for a session state. */
export function stateLabel(state: AgentState): string {
  return state === "working" ? "Working" : state === "idle" ? "Idle" : "Done";
}

/**
 * The kit's live light for a tile: "run" while the agent is working, and nothing
 * once it waits, fails or stops, so the light means work is happening now.
 */
export function liveOf(status: { kind: string }): {
  "data-sl-fx-live"?: "run";
  "aria-busy"?: true;
} {
  return status.kind === "working" ? { "data-sl-fx-live": "run", "aria-busy": true } : {};
}

/** The single most important status word for a tile, with its visual class. */
export function statusOf(tile: AgentTile): { label: string; kind: string } {
  if (tile.lastFailed) return { label: "Failed", kind: "error" };
  if (tile.needsYou) return { label: tile.needsYouCertain ? "Needs you" : "Waiting", kind: "attn" };
  return { label: stateLabel(tile.state), kind: tile.state };
}

const STATE_RANK: Record<AgentState, number> = { working: 0, idle: 1, done: 2 };

/** Lower = higher attention. Needs-you always outranks state. */
export function attentionRank(state: AgentState, needsYou: boolean): number {
  return (needsYou ? 0 : 1) * 10 + STATE_RANK[state];
}

/** Needs-you → working → idle → done, then most-recently-active first. */
export function sortTiles(tiles: AgentTile[]): AgentTile[] {
  return [...tiles].sort(
    (a, b) =>
      attentionRank(a.state, a.needsYou) - attentionRank(b.state, b.needsYou) ||
      b.lastActivityMs - a.lastActivityMs,
  );
}

/** Human label for a permission mode; never a bare token. */
export function permissionLabel(mode: string | undefined): string {
  switch (mode) {
    case "auto":
      return "Auto-approve tools";
    case "plan":
      return "Plan mode";
    case "default":
      return "Ask each time";
    default:
      return mode ? mode : "Ask each time";
  }
}

/** Human label for a non-default `mode`; undefined for the default so it stays hidden. */
export function modeLabel(mode: string | undefined): string | undefined {
  if (!mode || mode === "normal") return undefined;
  return mode.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/** One project's sessions, as rendered under a single header on the wall. */
export interface TileGroup {
  /**
   * Group identity — two checkouts may share a name, never a path. The
   * project's folder (see {@link groupKey}), not necessarily any member's.
   */
  projectPath: string;
  /** Header copy: the project's name, suffixed with its parent folder when the name is ambiguous. */
  label: string;
  /** The name the user gave the project; absent until they rename it. */
  customName?: string;
  /** True when this is the project loaded in the window. */
  isCurrent: boolean;
  /** Shared by every member, since the accent derives from `projectPath`. */
  accentId: number;
  /** Members in {@link sortTiles} order. */
  tiles: AgentTile[];
  /** True for the group of throwaway sessions run in a temporary directory. */
  scratch?: boolean;
}

/** Drop trailing slashes so `/x` and `/x/` name the same project. */
function trimPath(path: string): string {
  return path.replace(/\/+$/, "");
}

/** Name of the folder containing `path`; empty when there is none. */
function parentFolder(path: string): string {
  const parts = path.split("/").filter((p) => p.length > 0);
  return parts.length >= 2 ? parts[parts.length - 2]! : "";
}

/**
 * What a project is called on the wall: the name the user gave it, else the
 * folder name the scan derived. Every surface that shows a project goes through
 * this, so a renamed project cannot read as two projects across the wall.
 */
export function projectLabel(tile: AgentTile): string {
  return (tile.projectCustomName ?? "").trim() || tile.projectName;
}

/** The folder a tile is grouped under: its project, else (an older saved tile) its own folder. */
export function groupKey(tile: AgentTile): string {
  return tile.groupPath ?? tile.projectPath;
}

/** Last segment of a path. */
function folderName(path: string): string {
  return trimPath(path).split("/").pop() || path;
}

/**
 * Where a session sits inside its group, when that is not the project folder
 * itself: a worktree's name, or the subfolder it works in. Empty otherwise.
 */
export function placeInGroup(tile: AgentTile): string {
  const group = trimPath(groupKey(tile));
  const own = trimPath(tile.projectPath);
  if (own === group) return "";
  const worktree = /\/\.claude\/worktrees\/([^/]+)/.exec(own);
  if (worktree) return worktree[1]!;
  return own.startsWith(`${group}/`) ? own.slice(group.length + 1) : folderName(own);
}

/**
 * Bucket sessions by project — every worktree and subfolder of a repository
 * together, throwaway temp-directory sessions in one Scratch group. Members keep the flat attention order; groups lead
 * with the project loaded in this window, then by their most urgent member, then
 * by the most recent activity — so a group only moves when its own state does.
 */
export function groupTiles(tiles: AgentTile[], currentProjectPath?: string): TileGroup[] {
  const byPath = new Map<string, AgentTile[]>();
  for (const tile of tiles) {
    const key = groupKey(tile);
    const bucket = byPath.get(key);
    if (bucket) bucket.push(tile);
    else byPath.set(key, [tile]);
  }
  // A name shared by two checkouts is not an identity — say which one this is.
  // Counted on the name actually shown: renaming one of two same-named checkouts
  // ends the collision, and two projects renamed alike start one.
  const nameOf = (projectPath: string, head: AgentTile): string =>
    (head.projectCustomName ?? "").trim() || (head.scratch ? "Scratch" : folderName(projectPath));
  const nameCount = new Map<string, number>();
  for (const [projectPath, members] of byPath) {
    const name = nameOf(projectPath, members[0]!);
    nameCount.set(name, (nameCount.get(name) ?? 0) + 1);
  }
  const groups: TileGroup[] = [];
  for (const [projectPath, members] of byPath) {
    const sorted = sortTiles(members);
    const head = sorted[0]!;
    const name = nameOf(projectPath, head);
    const parent = parentFolder(projectPath);
    const ambiguous = (nameCount.get(name) ?? 0) > 1 && parent !== "";
    const custom = (head.projectCustomName ?? "").trim();
    groups.push({
      projectPath,
      label: ambiguous ? `${name} — ${parent}` : name,
      ...(custom ? { customName: custom } : {}),
      isCurrent:
        currentProjectPath !== undefined &&
        [projectPath, ...members.map((t) => t.projectPath)].some(
          (p) => trimPath(p) === trimPath(currentProjectPath),
        ),
      accentId: head.accentId,
      tiles: sorted,
      ...(head.scratch ? { scratch: true } : {}),
    });
  }
  // Scratch goes last: it holds test runs, never the work the wall is for.
  return groups.sort(
    (a, b) =>
      Number(!!a.scratch) - Number(!!b.scratch) ||
      Number(b.isCurrent) - Number(a.isCurrent) ||
      attentionRank(a.tiles[0]!.state, a.tiles[0]!.needsYou) -
        attentionRank(b.tiles[0]!.state, b.tiles[0]!.needsYou) ||
      Math.max(...b.tiles.map((t) => t.lastActivityMs)) -
        Math.max(...a.tiles.map((t) => t.lastActivityMs)),
  );
}

/**
 * Which sessions are worth an AI summary. Expanded cards come first and
 * unconditionally: that card is the surface the user is actively watching, so an
 * empty summary there is the most visible gap the budget could leave — and being
 * expanded is no guarantee of ranking high enough to earn one. The flat attention
 * order follows, so one churning project cannot starve the rest; the lead session
 * of each visible group is then added, because a group's first card is a headline
 * position and an empty summary there reads as broken rather than as a budget.
 *
 * @param pinned Sessions lifted into expanded cards, in the order they are shown.
 */
export function summaryTargets(
  tiles: AgentTile[],
  currentProjectPath: string | undefined,
  flatCount: number,
  groupCount: number,
  pinned: readonly string[] = [],
): string[] {
  // A card whose session has left the wall is about to be closed; summarizing an
  // id with no tile behind it would only queue an inference the backend drops.
  const onWall = new Set(tiles.map((t) => t.sessionId));
  const ids = pinned.filter((id) => onWall.has(id));
  const seen = new Set(ids);
  for (const tile of sortTiles(tiles).slice(0, flatCount)) {
    if (seen.has(tile.sessionId)) continue;
    seen.add(tile.sessionId);
    ids.push(tile.sessionId);
  }
  for (const group of groupTiles(tiles, currentProjectPath).slice(0, groupCount)) {
    const head = group.tiles[0]!;
    if (!seen.has(head.sessionId)) {
      seen.add(head.sessionId);
      ids.push(head.sessionId);
    }
  }
  return ids;
}

/**
 * Where a launch target came from, so the launcher can group the list: the
 * window's own project, a project with a session on the wall, one of Theia's
 * recent workspaces, or a folder the user has just browsed to.
 */
export type LaunchTargetKind = "current" | "session" | "recent" | "picked";

/** A project the new-session launcher can start in. */
export interface LaunchTarget {
  readonly path: string;
  readonly name: string;
  readonly kind: LaunchTargetKind;
}

/** Last path segment, for a project the wall has never scanned. */
export function projectDisplayName(path: string): string {
  const parts = normalizeProjectPath(path).split("/");
  return parts[parts.length - 1] || path;
}

/**
 * Projects the launcher offers, in the order they are shown: the window's own
 * first, then every project with a session on the wall (alphabetical), then
 * Theia's recent workspaces in the order given, which is already most-recent
 * first. A project appears once whichever sources name it.
 *
 * Recents are the reason this takes a third argument: without them the launcher
 * could only start a session where one is already running, which is no help when
 * the point is to pick up work on a checkout that has none.
 *
 * @param recentPaths Recent workspace roots as filesystem paths, most recent first.
 */
export function launchTargets(
  tiles: AgentTile[],
  currentProjectPath?: string,
  recentPaths: readonly string[] = [],
): LaunchTarget[] {
  const current = currentProjectPath ? normalizeProjectPath(currentProjectPath) : undefined;
  const seen = new Set<string>(current ? [current] : []);

  const sessions: LaunchTarget[] = [];
  let currentName = current ? projectDisplayName(current) : "";
  for (const tile of tiles) {
    const path = normalizeProjectPath(tile.projectPath);
    if (!path) continue;
    if (path === current) {
      currentName = projectLabel(tile) || currentName;
      continue;
    }
    if (seen.has(path)) continue;
    seen.add(path);
    sessions.push({ path, name: projectLabel(tile) || projectDisplayName(path), kind: "session" });
  }
  sessions.sort((a, b) => a.name.localeCompare(b.name));

  const recents: LaunchTarget[] = [];
  for (const raw of recentPaths) {
    const path = normalizeProjectPath(raw);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    recents.push({ path, name: projectDisplayName(path), kind: "recent" });
  }

  const head: LaunchTarget[] = current
    ? [{ path: current, name: currentName, kind: "current" }]
    : [];
  return [...head, ...sessions, ...recents];
}

/**
 * What the rename field opens with. The name the user already gave wins; then
 * the AI headline, which is the shortest true description the wall has; then the
 * session's own first sentence. Sentence detection ignores a dot that is inside
 * a word, so a URL in the prompt does not cut the name in half.
 */
export function defaultSessionName(tile: AgentTile, headline = ""): string {
  const named = (tile.customName ?? "").trim();
  if (named) return named;
  if (headline.trim()) return clip(headline.trim());
  const text = (tile.goal || tile.actionLine).trim();
  if (!text) return "";
  const end = text.search(/[.!?](\s|$)/);
  return clip(end === -1 ? text : text.slice(0, end));
}

/** Cut to {@link MAX_SESSION_NAME_CHARS}, on the last word boundary when there is one. */
function clip(text: string): string {
  if (text.length <= MAX_SESSION_NAME_CHARS) return text;
  const cut = text.slice(0, MAX_SESSION_NAME_CHARS);
  const space = cut.lastIndexOf(" ");
  return space > MAX_SESSION_NAME_CHARS / 2 ? cut.slice(0, space) : cut;
}

/** The two halves of a search hit's score, as percentages of the score itself. */
export interface MatchShares {
  /** What the meaning pass contributed, 0-100. */
  meaning: number;
  /** What the literal words contributed, 0-100. */
  words: number;
}

/**
 * Split a hit's score into the two passes that produced it. Percentages of the
 * hit's own score, not of the best result: the question the rows answer is "why
 * is this here", and a share of the winner would answer a different one. They
 * sum to 100 except when a hit has no score at all.
 */
export function matchShares(match: { score: number; dense: number; lexical: number }): MatchShares {
  const total = match.dense + match.lexical;
  if (total <= 0) return { meaning: 0, words: 0 };
  const meaning = Math.round((match.dense / total) * 100);
  return { meaning, words: 100 - meaning };
}
