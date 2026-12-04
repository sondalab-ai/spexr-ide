import * as React from "@theia/core/shared/react";
import { Widget } from "@theia/core/lib/browser/widgets/widget";
import { MessageLoop } from "@theia/core/shared/@lumino/messaging";
import type { TerminalWidget } from "@theia/terminal/lib/browser/base/terminal-widget";
import type {
  AgentSummary,
  AgentTile,
  ClaudeConfigDir,
  FollowEvent,
} from "../../common/darkfactory-protocol.js";
import type { HarnessId } from "../../common/harness/harness-types.js";
import {
  relativeTime,
  projectDisplayName,
  projectLabel,
  matchShares,
  statusOf,
  liveOf,
  placeInGroup,
  formatClock,
  dayKey,
  formatDay,
} from "./darkfactory-format.js";
import type { TileGroup, LaunchTarget, LaunchTargetKind } from "./darkfactory-format.js";
import { cacheFreshness, expiryLabel, formatTokens } from "./cache-freshness.js";
import { readPinnedHeight, startHeightDrag, writePinnedHeight } from "./pinned-card-height.js";
import { readConfigDirChoice, writeConfigDirChoice } from "./new-session-config.js";
import type { WallLayout } from "./wall-layout.js";
import { CardBrowserPane, type CardBrowserProps } from "./card-browser-pane.js";
import { clampSplit, readSplitRatio, writeSplitRatio } from "./card-browser.js";
import { CARD_KEY_ATTRIBUTE } from "./card-link-target.js";
import { attachWidget, detachWidget, redrawShownTerminal } from "../terminal/terminal-attach.js";
import { LUMINO_ATTACH_OPS } from "../terminal/lumino-attach-ops.js";
import {
  launchOptionLabel,
  profileForConfigDir,
  type ClaudeLaunchProfile,
} from "../../common/claude-launch-profiles.js";

/**
 * Mount a Theia TerminalWidget into a React-owned host div: attach its Lumino node
 * imperatively (a non-body host), keep it fitted with a ResizeObserver, and
 * detach on unmount. React never reconciles the host's children, so the terminal
 * survives the widget's re-renders. Disposal of the terminal itself stays with
 * the manager that created it.
 *
 * A layout effect, not a passive one: React runs layout cleanups of a removed
 * card before taking its DOM out of the document, so the terminal is detached
 * while still connected. A passive cleanup runs after the removal, the strict
 * detach refuses the node, and the terminal is left flagged attached.
 */
function TerminalMount(props: { term: TerminalWidget }): React.ReactElement {
  const hostRef = React.useRef<HTMLDivElement | null>(null);
  React.useLayoutEffect(() => {
    const host = hostRef.current;
    const term = props.term;
    if (!host) return undefined;
    attachWidget(term, host, LUMINO_ATTACH_OPS);
    redrawShownTerminal(term);
    const fit = (): void => {
      try {
        MessageLoop.sendMessage(term, Widget.ResizeMessage.UnknownSize);
      } catch {
        /* terminal not ready yet */
      }
    };
    fit();
    term.activate();
    const ro = new ResizeObserver(() => fit());
    ro.observe(host);
    return () => {
      ro.disconnect();
      try {
        detachWidget(term, LUMINO_ATTACH_OPS);
      } catch {
        /* disposed meanwhile */
      }
    };
  }, [props.term]);
  return <div className="spexr-df-termhost" ref={hostRef} />;
}

/** Distance (px) from the bottom still counted as following the live tail. */
const TAIL_SLACK = 24;

/** Terminal-like prefix glyph per follow-event kind. */
const FOLLOW_PREFIX: Record<FollowEvent["kind"], string> = {
  prompt: "❯",
  assistant: "●",
  tool: "$",
  result: "",
  error: "✗",
};

/** Render the read-only follow as distinct, terminal-styled lines (prompts, replies, commands, output). */
export function FollowTranscript(props: {
  events: FollowEvent[];
  /** The agent log's clock: a time before each line, and a date line where the day changes. */ showTime?: boolean;
}): React.ReactElement {
  const { events, showTime } = props;
  if (events.length === 0) {
    return <div className="spexr-df-term spexr-df-term--empty">Waiting for activity…</div>;
  }
  let day: string | undefined;
  return (
    <div className="spexr-df-term">
      {events.map((e, i) => {
        let separator: React.ReactNode = null;
        if (showTime && e.atMs !== undefined) {
          const key = dayKey(e.atMs);
          if (day !== undefined && key !== day) {
            separator = (
              <div className="spexr-df-term__day" role="separator">
                {formatDay(e.atMs)}
              </div>
            );
          }
          day = key;
        }
        return (
          <React.Fragment key={`${e.atMs ?? "-"}:${i}`}>
            {separator}
            <div className="spexr-df-term__line" data-kind={e.kind}>
              {showTime &&
                (e.atMs !== undefined ? (
                  <time className="spexr-df-term__time" dateTime={new Date(e.atMs).toISOString()}>
                    {formatClock(e.atMs)}
                  </time>
                ) : (
                  // A line with no stamp keeps the column, so the lines stay aligned.
                  <span className="spexr-df-term__time" aria-hidden="true" />
                ))}
              {FOLLOW_PREFIX[e.kind] && (
                <span className="spexr-df-term__glyph">{FOLLOW_PREFIX[e.kind]}</span>
              )}
              <span className="spexr-df-term__text">{e.text}</span>
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
}

/** Capitalize the first letter (prompts often start lowercase). */
function capitalize(s: string): string {
  return s.length > 0 ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/**
 * Order the two AI clauses by visual weight: the session goal (overview) is the
 * headline, the moment-to-moment activity (now) the muted sub-line. Falls back to
 * `now` as the headline when there is no overview, and never repeats a line.
 */
function summaryLines(s: AgentSummary): { headline: string; sub: string } {
  const headline = s.overview || s.now;
  const sub = s.overview ? s.now : "";
  return { headline, sub };
}

/** How much conversation resuming this session would re-send; empty when unknown. */
function contextNote(tile: AgentTile): string {
  return tile.contextTokens === undefined
    ? ""
    : `${formatTokens(tile.contextTokens)} tokens of context`;
}

/**
 * Countdown to the end of a session's prompt cache, drawn only in the last
 * minutes of it. Opening the session refreshes that cache; letting it lapse
 * means the next turn re-sends the whole conversation instead of reading it
 * back. Deliberately not a control of its own — every card is already a button
 * that resumes, and that is the action being asked for.
 */
function CacheChip(props: {
  tile: AgentTile;
  now: number;
  /** Which BEM block the chip belongs to: the cards, or the condensed row. */
  block: "card" | "row";
}): React.ReactElement | null {
  const { tile, now, block } = props;
  const freshness = cacheFreshness(tile, now);
  if (freshness?.kind !== "expiring") return null;
  const left = expiryLabel(freshness.remainingMs);
  const note = contextNote(tile);
  const explanation = `Prompt cache expires in about ${left} — open the session to keep it, or the next turn re-sends ${note || "the whole conversation"}`;
  return (
    <span className={`spexr-df-${block}__cache`} title={explanation} aria-label={explanation}>
      <i className="codicon codicon-watch" aria-hidden="true" />
      {`cache ${left}`}
    </span>
  );
}

/** Marks the tile whose project this window has loaded. */
function CurrentProjectChip(): React.ReactElement {
  return (
    <span className="spexr-df-card__current" title="This is the project loaded in this window">
      current
    </span>
  );
}

/**
 * Load the tile's project in this window. Rendered as a `span` because the card
 * itself is a `button` and nested buttons are invalid HTML; the click is stopped
 * so it does not also pin the session.
 */
function OpenProjectAction(props: {
  tile: AgentTile;
  onOpenProject: (t: AgentTile) => void;
}): React.ReactElement {
  const { tile, onOpenProject } = props;
  return (
    <span
      className="spexr-df-card__open"
      role="button"
      title={`Open ${tile.projectPath} — reloads the window`}
      onClick={(e) => {
        e.stopPropagation();
        onOpenProject(tile);
      }}
    >
      <i className="codicon codicon-folder-opened" />
    </span>
  );
}

/**
 * Rename the session. A `span` for the same reason as {@link OpenProjectAction},
 * and only ever shown next to a heading the name would replace.
 */
function RenameAction(props: {
  tile: AgentTile;
  onRename: (t: AgentTile) => void;
}): React.ReactElement {
  const { tile, onRename } = props;
  return (
    <span
      className="spexr-df-card__rename"
      role="button"
      title={tile.customName ? "Rename this session" : "Name this session"}
      onClick={(e) => {
        e.stopPropagation();
        onRename(tile);
      }}
    >
      <i className="codicon codicon-edit" />
    </span>
  );
}

/**
 * Rename the project a group stands for. Kept next to the group's own name and
 * apart from a session's pencil: this one renames every card under the header,
 * not the one it was clicked from.
 */
function RenameProjectAction(props: {
  group: TileGroup;
  onRename: (g: TileGroup) => void;
}): React.ReactElement {
  const { group, onRename } = props;
  return (
    <span
      className="spexr-df-card__rename"
      role="button"
      title={group.customName ? "Rename this project" : "Name this project"}
      onClick={(e) => {
        e.stopPropagation();
        onRename(group);
      }}
    >
      <i className="codicon codicon-edit" />
    </span>
  );
}

/**
 * Move a session to the trash, or take it back out. A `span` for the same reason
 * as {@link OpenProjectAction}: the card and the condensed row are both buttons.
 * Nothing on disk is touched — the trash is only the wall's way of forgetting a
 * session it no longer needs to show.
 */
function TrashAction(props: {
  tile: AgentTile;
  mode: "trash" | "restore";
  onAct: (t: AgentTile) => void;
}): React.ReactElement {
  const { tile, mode, onAct } = props;
  const trashing = mode === "trash";
  return (
    <span
      className={`spexr-df-card__trash${trashing ? "" : " spexr-df-card__trash--restore"}`}
      role="button"
      title={
        trashing
          ? "Move to the trash — the session keeps running, the wall stops showing it"
          : "Take this session back out of the trash"
      }
      onClick={(e) => {
        e.stopPropagation();
        onAct(tile);
      }}
    >
      <i className={`codicon codicon-${trashing ? "trash" : "history"}`} />
    </span>
  );
}

/**
 * Header for one project's sessions. Carries the identity the member tiles no
 * longer need to repeat, plus the group's aggregate state, and toggles the group
 * open or shut.
 */
export function AgentGroupHeader(props: {
  group: TileGroup;
  collapsed: boolean;
  onToggle: (projectPath: string) => void;
  onOpenProject: (t: AgentTile) => void;
  onRename: (g: TileGroup) => void;
}): React.ReactElement {
  const { group, collapsed, onToggle, onOpenProject, onRename } = props;
  const head = group.tiles[0]!;
  // Same precedence as a tile's own status: a failure outranks a wait, and the two
  // keep the wall's colours apart — accent for waiting, danger for failed.
  const failed = group.tiles.filter((t) => t.lastFailed).length;
  const waiting = group.tiles.filter((t) => !t.lastFailed && t.needsYou).length;
  const state = group.tiles.some((t) => t.state === "working") ? "working" : head.state;
  return (
    <header
      className="spexr-df-group__bar"
      data-state={state}
      style={{ ["--tile-accent" as string]: `var(--sl-df-accent-${group.accentId})` }}
    >
      <button
        className="sl-icon-btn spexr-df-group__toggle sl-fx-glass sl-fx-glass--pane sl-fx-press"
        aria-expanded={!collapsed}
        title={collapsed ? "Expand this project" : "Collapse this project"}
        onClick={() => onToggle(group.projectPath)}
      >
        <i className={`codicon codicon-chevron-${collapsed ? "right" : "down"}`} />
      </button>
      <span className="spexr-df-card__led" />
      <span className="spexr-df-group__name" title={group.projectPath}>
        {group.label}
      </span>
      <RenameProjectAction group={group} onRename={onRename} />
      {group.isCurrent ? (
        <CurrentProjectChip />
      ) : (
        <OpenProjectAction tile={head} onOpenProject={onOpenProject} />
      )}
      <span className="spexr-df-group__count">
        {group.tiles.length} {group.tiles.length === 1 ? "session" : "sessions"}
      </span>
      {waiting > 0 && (
        <span className="spexr-df-group__attn" data-kind="attn">
          {waiting} need you
        </span>
      )}
      {failed > 0 && (
        <span className="spexr-df-group__attn" data-kind="error">
          {failed} failed
        </span>
      )}
    </header>
  );
}

/** How a search hit scored, as the card reports it. */
export interface TileMatch {
  /** Blended score for this hit. */
  score: number;
  /** The weighted halves of `score`: meaning and literal words. */
  dense: number;
  lexical: number;
  /** Query terms that moved the lexical half, strongest first. */
  terms: string[];
  /** Best score in the same result set — the bar is drawn relative to it. */
  best: number;
}

/**
 * Why this session is in the results, and how strongly.
 *
 * The bar is scaled against the best hit of the same query rather than against
 * an absolute: scores are a blend whose lexical half is already normalised per
 * query, so an absolute scale would render every result as a short stub and
 * read as "nothing matched". Within one result set the comparison is the one
 * that matters anyway — which of these is the better answer.
 *
 * The fill is split at the point where meaning stops accounting for the score
 * and literal words start, so a hit found by paraphrase looks different from
 * one found by its file names.
 */
function MatchBadge({ match }: { match: TileMatch }): React.ReactElement {
  const share = match.best > 0 ? Math.min(1, match.score / match.best) : 0;
  const shares = matchShares(match);
  const pct = (n: number): string => `${Math.round(n * 100)}%`;
  return (
    <span
      className="spexr-df-match"
      title={`Relevance ${pct(share)} of the best match in these results`}
    >
      {/*
        Two named rows rather than one two-coloured bar: the bar carried the
        split as a change of hue partway along three pixels, which nothing on
        screen explained. Each pass now says its own name and its own number.
      */}
      <MatchRow kind="meaning" label="meaning" percent={shares.meaning} />
      <MatchRow kind="words" label="words" percent={shares.words} />
      {/*
        No fallback chip when nothing matched literally: the words row already
        reads 0%, and a "by meaning" chip beside it would say it twice.
      */}
      {match.terms.length > 0 && (
        <span className="spexr-df-match__terms">
          {match.terms.map((t) => (
            <span key={t} className="spexr-df-match__term">
              {t}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

/**
 * One pass of the hybrid score: its name, how much of this hit it accounts for,
 * and that same figure as a bar. A `span` grid, not a description list — the
 * card around it is a `button`, which may only contain phrasing content.
 */
function MatchRow(props: {
  kind: "meaning" | "words";
  label: string;
  percent: number;
}): React.ReactElement {
  const { kind, label, percent } = props;
  return (
    <span className="spexr-df-match__row" data-kind={kind}>
      <span className="spexr-df-match__label">{label}</span>
      <span className="spexr-df-match__track">
        <span className="spexr-df-match__fill" style={{ width: `${percent}%` }} />
      </span>
      <span className="spexr-df-match__pct">{percent > 0 ? `${percent}%` : "—"}</span>
    </span>
  );
}

/** Full agent card: goal (anchor, expandable), then AI now/overview lines, then branch. */
export function AgentTileCard(props: {
  tile: AgentTile;
  now: number;
  summary?: { summary: AgentSummary; loading: boolean } | undefined;
  onOpen: (t: AgentTile) => void;
  onOpenProject: (t: AgentTile) => void;
  /** True when this tile's project is the one loaded in the window. */
  isCurrent: boolean;
  /** False inside a project group, whose header already names the project. */
  showProject: boolean;
  /** Move this session to the trash, out of the wall's project groups. */
  onTrash: (t: AgentTile) => void;
  /** Give this session a name, or change the one it has. */
  onRename: (t: AgentTile) => void;
  /** True for a search hit that lives outside the wall's recent-session window. */
  archived?: boolean;
  /** Set only when the card is a search hit: why it matched, and how strongly. */
  match?: TileMatch;
}): React.ReactElement {
  const {
    tile,
    now,
    summary,
    onOpen,
    onOpenProject,
    isCurrent,
    showProject,
    onTrash,
    onRename,
    archived,
    match,
  } = props;
  const [expanded, setExpanded] = React.useState(false);
  const status = statusOf(tile);
  // Inside a project group the header already names the project, so an unnamed
  // card there has no heading of its own.
  const heading = tile.customName || (showProject ? projectLabel(tile) : "");
  // A worktree or subfolder of the project the group is named after.
  const place = placeInGroup(tile);
  const primary = capitalize(tile.goal || tile.actionLine);
  const expandable = primary.length > 90;
  const ai = summary && !summary.loading ? summaryLines(summary.summary) : undefined;

  return (
    <button
      className="spexr-df-card sl-fx-glass sl-fx-glass--pane sl-fx-aurora"
      data-state={tile.state}
      data-status={status.kind}
      {...liveOf(status)}
      style={{ ["--tile-accent" as string]: `var(--sl-df-accent-${tile.accentId})` }}
      onClick={() => onOpen(tile)}
      title={[tile.projectPath, contextNote(tile)].filter(Boolean).join("\n")}
    >
      <span className="spexr-df-card__head">
        <span className="spexr-df-card__led" />
        {/*
          A named session keeps its heading inside a project group, where the
          project name is dropped as the group header already carries it. The
          project actions stay tied to that header, not to the name.
        */}
        {heading && (
          <>
            <span className="spexr-df-card__project" title={tile.projectPath}>
              {heading}
            </span>
            <RenameAction tile={tile} onRename={onRename} />
          </>
        )}
        {showProject &&
          (isCurrent ? (
            <CurrentProjectChip />
          ) : (
            <OpenProjectAction tile={tile} onOpenProject={onOpenProject} />
          ))}
        <span className="spexr-df-card__harness">{tile.harness}</span>
        {archived && (
          <span className="spexr-df-card__archived" title="Found by search, outside the wall">
            archived
          </span>
        )}
        <span className="spexr-df-card__status" data-kind={status.kind}>
          {status.label}
        </span>
        <CacheChip tile={tile} now={now} block="card" />
        <time className="spexr-df-card__time">{relativeTime(tile.lastActivityMs, now)}</time>
        {/* With no heading to sit beside, naming joins the row's other actions. */}
        {!heading && <RenameAction tile={tile} onRename={onRename} />}
        <TrashAction tile={tile} mode="trash" onAct={onTrash} />
      </span>

      {primary && (
        <span className={`spexr-df-card__goal${expandable && !expanded ? " is-clamped" : ""}`}>
          {primary}
        </span>
      )}
      {expandable && (
        <span
          className="spexr-df-card__more"
          role="button"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((v) => !v);
          }}
        >
          {expanded ? "Show less" : "Show full prompt"}
        </span>
      )}

      {summary?.loading && (
        <span className="spexr-df-card__ai is-loading" title="Local model summarizing the session…">
          <i className="codicon codicon-sparkle" />
          Summarizing…
        </span>
      )}
      {ai?.headline && (
        <span className="spexr-df-card__ai" title={ai.headline}>
          <i className="codicon codicon-sparkle" />
          <span className="spexr-df-card__ai-text">{ai.headline}</span>
        </span>
      )}
      {ai?.sub && (
        <span className="spexr-df-card__overview" title={ai.sub}>
          {ai.sub}
        </span>
      )}

      {place && (
        <span className="spexr-df-card__branch" title={tile.projectPath}>
          <i className="codicon codicon-folder" />
          <span className="spexr-df-card__branch-name">{place}</span>
        </span>
      )}
      {tile.gitBranch && (
        <span className="spexr-df-card__branch" title={tile.gitBranch}>
          <i className="codicon codicon-git-branch" />
          <span className="spexr-df-card__branch-name">{tile.gitBranch}</span>
        </span>
      )}
      {match && <MatchBadge match={match} />}
    </button>
  );
}

/**
 * Expanded, pinned card lifted above the grid: a large read-only live view of one
 * session's transcript, with an action to continue it in an interactive terminal.
 */
/**
 * Drag-to-resize height for an expanded card, remembered across sessions. The
 * height is returned rather than applied, because a user-set one has to
 * override `min-height` and `max-height` too: the CSS bounds would otherwise
 * keep fighting the value being dragged.
 */
function usePinnedHeight(layout: WallLayout): {
  ref: React.MutableRefObject<HTMLElement | null>;
  height: number | undefined;
  onResizeStart: (event: React.PointerEvent<HTMLDivElement>) => void;
} {
  const ref = React.useRef<HTMLElement | null>(null);
  const [height, setHeight] = React.useState<number | undefined>(() =>
    readPinnedHeight(window.localStorage, window.innerHeight, layout),
  );
  // Each arrangement keeps its own height, so switching adopts the other one's
  // — a stack height carried into the mosaic would make every cell a full row tall.
  React.useEffect(() => {
    setHeight(readPinnedHeight(window.localStorage, window.innerHeight, layout));
  }, [layout]);
  const onResizeStart = (event: React.PointerEvent<HTMLDivElement>): void => {
    const el = ref.current;
    if (!el) return;
    event.preventDefault();
    const handle = event.currentTarget;
    // The card is border-box (see .spexr-df-pinned), so its rendered height is
    // the same quantity the inline height sets.
    const drag = startHeightDrag(
      el.getBoundingClientRect().height,
      event.clientY,
      window.innerHeight,
    );
    const onMove = (e: PointerEvent): void => {
      setHeight(drag.move(e.clientY));
    };
    const onEnd = (e: PointerEvent): void => {
      if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onEnd);
      handle.removeEventListener("pointercancel", onEnd);
      handle.removeEventListener("lostpointercapture", onEnd);
      const final = drag.end();
      if (final !== undefined) writePinnedHeight(window.localStorage, final, layout);
    };
    handle.setPointerCapture(event.pointerId);
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onEnd);
    handle.addEventListener("pointercancel", onEnd);
    // Capture can be lost without an up or cancel (the window losing focus
    // mid-drag); left listening, every later hover over the handle would
    // resize the card from the old starting point.
    handle.addEventListener("lostpointercapture", onEnd);
  };
  return { ref, height, onResizeStart };
}

/** The strip along a card's bottom edge that {@link usePinnedHeight} listens on. */
function CardResizeHandle(props: {
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
}): React.ReactElement {
  return (
    <div
      className="spexr-df-pinned__resize"
      onPointerDown={props.onPointerDown}
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize card"
      title="Drag to resize"
    />
  );
}

/** A user-set card height, as the style that overrides the CSS bounds. */
function heightStyle(height: number | undefined): React.CSSProperties {
  return height !== undefined ? { height, minHeight: height, maxHeight: height } : {};
}

/**
 * A card's body, with its browser below when that is open (spec 0016). The
 * wrapper and the body's position inside it never change, whether the browser
 * is open or not, so toggling it never remounts the terminal above.
 */
function CardSplit(props: {
  browser?: CardBrowserProps | undefined;
  children: React.ReactNode;
}): React.ReactElement {
  const { browser, children } = props;
  const split = React.useRef<HTMLDivElement | null>(null);
  const [ratio, setRatio] = React.useState(() => readSplitRatio(window.localStorage));
  const [dragging, setDragging] = React.useState(false);
  const open = browser?.state.open === true;
  const onDividerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    const el = split.current;
    if (!el) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const rect = el.getBoundingClientRect();
    let latest: number | undefined;
    const onMove = (e: PointerEvent): void => {
      latest = clampSplit((e.clientY - rect.top) / rect.height);
      setRatio(latest);
    };
    const onEnd = (e: PointerEvent): void => {
      if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onEnd);
      handle.removeEventListener("pointercancel", onEnd);
      handle.removeEventListener("lostpointercapture", onEnd);
      setDragging(false);
      if (latest !== undefined) writeSplitRatio(window.localStorage, latest);
    };
    handle.setPointerCapture(event.pointerId);
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onEnd);
    handle.addEventListener("pointercancel", onEnd);
    handle.addEventListener("lostpointercapture", onEnd);
    setDragging(true);
  };
  return (
    <div
      ref={split}
      {...(browser ? { [CARD_KEY_ATTRIBUTE]: browser.cardKey } : {})}
      className={`spexr-df-split${open ? " spexr-df-split--open" : ""}${dragging ? " spexr-df-split--dragging" : ""}`}
      style={{ ["--df-split" as string]: `${Math.round(ratio * 1000) / 10}%` }}
    >
      <div className="spexr-df-split__top">{children}</div>
      {open && browser && (
        <>
          <div
            className="sl-resizer sl-resizer--horizontal spexr-df-split__divider"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize the browser"
            title="Drag to resize"
            onPointerDown={onDividerDown}
          />
          <CardBrowserPane {...browser} />
        </>
      )}
    </div>
  );
}

/** The card action that opens and closes its browser. */
function BrowserToggle(props: {
  browser: CardBrowserProps | undefined;
}): React.ReactElement | null {
  const { browser } = props;
  if (!browser) return null;
  return (
    <label
      className="sl-switch spexr-df-switch"
      title={
        browser.state.open
          ? "Close the browser"
          : "Open a browser under the terminal, on the pages this session produces (a pull request, a local server)"
      }
    >
      <input
        type="checkbox"
        role="switch"
        className="sl-switch__input"
        checked={browser.state.open}
        onChange={browser.onToggle}
      />
      <span className="sl-switch__track" aria-hidden="true" />
      <span className="sl-switch__label">
        <i className="codicon codicon-globe" />
        Browser
      </span>
    </label>
  );
}

export function AgentPinnedCard(props: {
  tile: AgentTile;
  now: number;
  summary?: { summary: AgentSummary; loading: boolean } | undefined;
  events: FollowEvent[];
  /** When present, the card hosts this interactive terminal instead of the read-only view. */
  terminal?: TerminalWidget | undefined;
  onClose: () => void;
  onFork: (t: AgentTile) => void;
  onOpenProject: (t: AgentTile) => void;
  /** Open a plain shell terminal in the bottom panel, at this session's project. */
  onOpenTerminal: (t: AgentTile) => void;
  /** Close this card and move its session to the trash. */
  onTrash: (t: AgentTile) => void;
  /** Give this session a name, or change the one it has. */
  onRename: (t: AgentTile) => void;
  /** True when this tile's project is the one loaded in the window. */
  isCurrent: boolean;
  /** How the wall arranges active cards; the card's height is remembered per arrangement. */
  layout: WallLayout;
  /** The card's browser; absent where the wall offers none. */
  browser?: CardBrowserProps | undefined;
}): React.ReactElement {
  const {
    tile,
    now,
    summary,
    events,
    terminal,
    onClose,
    onFork,
    onOpenProject,
    onOpenTerminal,
    onTrash,
    onRename,
    isCurrent,
    layout,
    browser,
  } = props;
  const status = statusOf(tile);
  // Both clauses, like a grid tile: the overview alone is the session goal, which
  // barely moves between inferences, so a card showing only it reads as frozen
  // while the work below it changes. `now` is the clause that tracks the session.
  const ai = summary && !summary.loading ? summaryLines(summary.summary) : undefined;
  // The card is height-bounded so its CTAs stay in view, which makes the
  // transcript the scrolling region — keep it on the newest line, unless the
  // user has scrolled up to read back.
  const scroller = React.useRef<HTMLDivElement | null>(null);
  const followTail = React.useRef(true);
  React.useEffect(() => {
    const el = scroller.current;
    if (el && followTail.current) el.scrollTop = el.scrollHeight;
  }, [events.length]);
  const onScroll = (): void => {
    const el = scroller.current;
    if (el) followTail.current = el.scrollHeight - el.scrollTop - el.clientHeight <= TAIL_SLACK;
  };
  const { ref: card, height, onResizeStart } = usePinnedHeight(layout);
  return (
    <section
      ref={card}
      className="spexr-df-pinned sl-fx-aurora"
      data-state={tile.state}
      data-status={status.kind}
      {...liveOf(status)}
      style={{
        ["--tile-accent" as string]: `var(--sl-df-accent-${tile.accentId})`,
        ...heightStyle(height),
      }}
    >
      <header className="spexr-df-pinned__bar">
        <div className="spexr-df-pinned__head">
          <span className="spexr-df-card__led" />
          <span className="spexr-df-pinned__project" title={tile.projectPath}>
            {tile.customName || projectLabel(tile)}
          </span>
          <RenameAction tile={tile} onRename={onRename} />
          {isCurrent && <CurrentProjectChip />}
          <span className="spexr-df-card__harness">{tile.harness}</span>
          <span className="spexr-df-card__status" data-kind={status.kind}>
            {status.label}
          </span>
          <CacheChip tile={tile} now={now} block="card" />
          <time className="spexr-df-card__time">{relativeTime(tile.lastActivityMs, now)}</time>
          <button
            className="sl-icon-btn sl-icon-btn--danger spexr-df-pinned__close spexr-df-pinned__trash sl-fx-glass sl-fx-glass--pane sl-fx-press"
            title="Move to the trash — closes this card and hides the session"
            onClick={() => onTrash(tile)}
          >
            <i className="codicon codicon-trash" />
          </button>
          <button
            className="sl-icon-btn spexr-df-pinned__close sl-fx-glass sl-fx-glass--pane sl-fx-press"
            title="Close"
            onClick={onClose}
          >
            <i className="codicon codicon-close" />
          </button>
        </div>
        <div className="spexr-df-pinned__actions">
          <span className="spexr-df-pinned__tag">
            {terminal ? (
              <>
                <i className="codicon codicon-terminal" /> interactive — resumed in this card
              </>
            ) : tile.harness === "opencode" ? (
              <>
                <i className="codicon codicon-run" /> live elsewhere
              </>
            ) : (
              <>
                <i className="codicon codicon-eye" /> read-only live view
              </>
            )}
          </span>
          {!isCurrent && (
            <button
              className="sl-btn sl-btn--ghost sl-fx-glass sl-fx-glass--pane sl-fx-press"
              onClick={() => onOpenProject(tile)}
              title={tile.projectPath}
            >
              <i className="codicon codicon-folder-opened" />
              Open project
            </button>
          )}
          <button
            className="sl-btn sl-btn--ghost sl-fx-glass sl-fx-glass--pane sl-fx-press"
            onClick={() => onOpenTerminal(tile)}
            title={`Open a shell in the bottom panel at ${tile.projectPath}`}
          >
            <i className="codicon codicon-terminal" />
            Terminal here
          </button>
          <BrowserToggle browser={browser} />
          {!terminal && (
            <button
              className="sl-btn sl-btn--primary sl-fx-glass sl-fx-glass--pane sl-fx-press"
              onClick={() => onFork(tile)}
            >
              Fork &amp; continue
            </button>
          )}
        </div>
      </header>
      {ai?.headline && (
        <span className="spexr-df-card__ai" title={ai.headline}>
          <i className="codicon codicon-sparkle" />
          <span className="spexr-df-card__ai-text">{ai.headline}</span>
        </span>
      )}
      {ai?.sub && (
        <span className="spexr-df-card__overview" title={ai.sub}>
          {ai.sub}
        </span>
      )}
      <CardSplit browser={browser}>
        {terminal ? (
          <TerminalMount term={terminal} />
        ) : tile.harness === "opencode" ? (
          <div className="spexr-df-pinned__nofollow">
            This session is live elsewhere — a read-only transcript view for opencode isn&apos;t
            available yet. Fork it to continue the work in this card.
          </div>
        ) : (
          <div className="spexr-df-pinned__scroll" ref={scroller} onScroll={onScroll}>
            <FollowTranscript events={events} />
          </div>
        )}
      </CardSplit>
      <CardResizeHandle onPointerDown={onResizeStart} />
    </section>
  );
}

/** How each arrangement is named and explained in the launcher's toggle. */
const LAYOUTS: readonly { id: WallLayout; label: string; title: string }[] = [
  { id: "stack", label: "Stack", title: "One full-width card per running terminal" },
  { id: "mosaic", label: "Mosaic", title: "Running terminals side by side, as a grid" },
];

/** Segmented control that switches how the active terminal cards are arranged. */
function WallLayoutToggle(props: {
  layout: WallLayout;
  onChange: (layout: WallLayout) => void;
}): React.ReactElement {
  const { layout, onChange } = props;
  return (
    <div
      className="sl-segmented spexr-df-layout"
      role="group"
      aria-label="Arrangement of running terminals"
    >
      {LAYOUTS.map((l) => (
        <button
          key={l.id}
          className={`sl-segmented__item sl-fx-press${l.id === layout ? " sl-fx-aurora sl-fx-aurora--rim" : ""}`}
          aria-pressed={l.id === layout}
          title={l.title}
          onClick={() => onChange(l.id)}
        >
          {l.label}
        </button>
      ))}
    </div>
  );
}

/** Heading each group of projects gets in the launcher's Project dropdown. */
const TARGET_GROUPS: readonly { kind: LaunchTargetKind; label: string }[] = [
  { kind: "current", label: "This window" },
  { kind: "session", label: "With sessions" },
  { kind: "recent", label: "Recent" },
  { kind: "picked", label: "Browsed" },
];

/**
 * The card at the head of the stack that starts a session instead of showing
 * one. The project list is the wall's own projects plus the recent workspaces,
 * so starting work on another checkout costs no window switch, and Browse
 * reaches a project this window has never opened at all. The harness is picked
 * here because both are first-class on the wall.
 */
export function NewSessionLauncher(props: {
  targets: readonly LaunchTarget[];
  /** Pre-selected project — the window's own, when it has one. */
  defaultPath: string;
  /** Claude accounts to choose between; a single one needs no control. */
  configs: readonly ClaudeConfigDir[];
  /** Launch profiles, so an account can show the command it will start. */
  profiles: readonly ClaudeLaunchProfile[];
  /** Current arrangement of the active cards, and the way to change it. */
  layout: WallLayout;
  onLayoutChange: (layout: WallLayout) => void;
  /** True while a rescan is running — the control shows it rather than queueing clicks. */
  refreshing: boolean;
  onRefresh: () => void;
  /** Ask for a folder; resolves to its normalized path, or undefined if cancelled. */
  onBrowse: () => Promise<string | undefined>;
  onStart: (projectPath: string, harness: HarnessId, configDir: string) => void;
}): React.ReactElement {
  const {
    targets,
    defaultPath,
    configs,
    profiles,
    layout,
    onLayoutChange,
    refreshing,
    onRefresh,
    onBrowse,
    onStart,
  } = props;
  const first = targets[0]?.path ?? "";
  const [path, setPath] = React.useState(defaultPath || first);
  const [harness, setHarness] = React.useState<HarnessId>("claude");
  const [configDir, setConfigDir] = React.useState("");
  // Folders browsed to during this session. They are kept here rather than
  // pushed back to the wall because a browsed folder is a choice, not a
  // discovery: it must stay in the dropdown so the controlled select keeps an
  // option matching `path`, but it has no business outliving the widget.
  const [picked, setPicked] = React.useState<readonly LaunchTarget[]>([]);
  // The wall's projects arrive asynchronously: adopt a real one as soon as there is one.
  React.useEffect(() => {
    if (!path && (defaultPath || first)) setPath(defaultPath || first);
  }, [defaultPath, first, path]);
  // Accounts arrive asynchronously too; re-pick whenever the current choice is
  // not among them, which also covers the first render (nothing chosen yet).
  React.useEffect(() => {
    setConfigDir((cur) =>
      cur && configs.some((c) => c.path === cur)
        ? cur
        : readConfigDirChoice(window.localStorage, configs),
    );
  }, [configs]);
  // Opencode has no config-dir override, so the account is Claude's alone.
  const pickableConfigs = harness === "claude" && configs.length > 1;
  // With nothing to pick between, the account is left unset on purpose: the
  // terminal manager then falls back to the SPEXR preference, which is what a
  // single-account machine has always done.
  const start = (): void => {
    if (!path) return;
    const dir = pickableConfigs ? configDir : "";
    if (dir) writeConfigDirChoice(window.localStorage, dir);
    onStart(path, harness, dir);
  };
  const browse = (): void => {
    void onBrowse().then((chosen) => {
      if (!chosen) return; // cancelled: leave the current choice alone
      setPicked((cur) =>
        cur.some((t) => t.path === chosen)
          ? cur
          : [...cur, { path: chosen, name: projectDisplayName(chosen), kind: "picked" }],
      );
      setPath(chosen);
    });
  };
  // A browsed folder the wall has meanwhile discovered is dropped: it is the
  // same project, and two options with one value confuse a controlled select.
  const all = [...targets, ...picked.filter((t) => !targets.some((o) => o.path === t.path))];
  return (
    <section className="spexr-df-launcher">
      <div className="spexr-df-launcher__head">
        <i className="codicon codicon-add" />
        <span className="spexr-df-launcher__title">Start a new session</span>
        <WallLayoutToggle layout={layout} onChange={onLayoutChange} />
        <button
          className="sl-icon-btn spexr-df-refresh sl-fx-glass sl-fx-glass--pane sl-fx-press"
          onClick={onRefresh}
          disabled={refreshing}
          title="Rescan for agent sessions started outside SPEXR"
          aria-label="Rescan agent sessions"
        >
          <i className={`codicon codicon-refresh${refreshing ? " codicon-modifier-spin" : ""}`} />
        </button>
      </div>
      <div className="spexr-df-launcher__controls">
        <label className="sl-field spexr-df-launcher__field">
          <span className="sl-field__label">Project</span>
          <div className="spexr-df-launcher__project">
            <span className="sl-field__control spexr-df-launcher__select sl-fx-glass sl-fx-glass--field sl-fx-aurora sl-fx-aurora--field">
              <span className="sl-select">
                <select
                  className="sl-field__input"
                  value={path}
                  title={path}
                  onChange={(e) => setPath(e.target.value)}
                >
                  {TARGET_GROUPS.map(({ kind, label }) => {
                    const group = all.filter((t) => t.kind === kind);
                    return group.length === 0 ? null : (
                      <optgroup key={kind} label={label}>
                        {group.map((t) => (
                          <option key={t.path} value={t.path} title={t.path}>
                            {t.name}
                          </option>
                        ))}
                      </optgroup>
                    );
                  })}
                </select>
              </span>
            </span>
            <button
              className="sl-icon-btn spexr-df-launcher__browse sl-fx-glass sl-fx-glass--pane sl-fx-press"
              title="Start in a folder that is not listed"
              onClick={browse}
            >
              <i className="codicon codicon-folder-opened" />
            </button>
          </div>
        </label>
        <label className="sl-field spexr-df-launcher__field">
          <span className="sl-field__label">Harness</span>
          <span className="sl-field__control spexr-df-launcher__select sl-fx-glass sl-fx-glass--field sl-fx-aurora sl-fx-aurora--field">
            <span className="sl-select">
              <select
                className="sl-field__input"
                value={harness}
                onChange={(e) => setHarness(e.target.value as HarnessId)}
              >
                <option value="claude">claude</option>
                <option value="opencode">opencode</option>
              </select>
            </span>
          </span>
        </label>
        {pickableConfigs && (
          <label className="sl-field spexr-df-launcher__field">
            <span className="sl-field__label">Config</span>
            <span className="sl-field__control spexr-df-launcher__select sl-fx-glass sl-fx-glass--field sl-fx-aurora sl-fx-aurora--field">
              <span className="sl-select">
                <select
                  className="sl-field__input"
                  value={configDir}
                  title={configDir}
                  onChange={(e) => setConfigDir(e.target.value)}
                >
                  {configs.map((c) => (
                    <option key={c.path} value={c.path}>
                      {launchOptionLabel(
                        c.label,
                        c.isDefault,
                        profileForConfigDir(profiles, c.path),
                      )}
                    </option>
                  ))}
                </select>
              </span>
            </span>
          </label>
        )}
        <button
          className="sl-btn sl-btn--primary spexr-df-launcher__start sl-fx-glass sl-fx-glass--pane sl-fx-press"
          disabled={!path}
          onClick={start}
        >
          <i className="codicon codicon-play" /> Start
        </button>
      </div>
      {all.length === 0 && (
        <p className="spexr-df-launcher__empty">
          No project to start in yet — browse to a folder, open a workspace, or wait for the scan to
          find one.
        </p>
      )}
    </section>
  );
}

/**
 * A session this window has just started. It is deliberately not an
 * {@link AgentPinnedCard}: there is no tile to describe it until the scan finds
 * its transcript, and inventing a status for it would be a lie. Once the scan
 * does find it, the wall swaps this card for the real one.
 */
export function LaunchedSessionCard(props: {
  projectName: string;
  /** Absolute path the session was started in; what the two actions below act on. */
  projectPath: string;
  harness: HarnessId;
  terminal?: TerminalWidget | undefined;
  onClose: () => void;
  /** Load this card's project into the window. */
  onOpenProject: () => void;
  /** Open a plain shell in the bottom panel, at this card's project. */
  onOpenTerminal: () => void;
  /** True when this card's project is the one loaded in the window. */
  isCurrent: boolean;
  /** How the wall arranges active cards; the card's height is remembered per arrangement. */
  layout: WallLayout;
  /** The card's browser; absent where the wall offers none. */
  browser?: CardBrowserProps | undefined;
}): React.ReactElement {
  const {
    projectName,
    projectPath,
    harness,
    terminal,
    onClose,
    onOpenProject,
    onOpenTerminal,
    isCurrent,
    layout,
    browser,
  } = props;
  const { ref: card, height, onResizeStart } = usePinnedHeight(layout);
  return (
    <section
      className="spexr-df-pinned"
      ref={card}
      data-state="working"
      style={heightStyle(height)}
    >
      <header className="spexr-df-pinned__bar">
        <div className="spexr-df-pinned__head">
          <span className="spexr-df-card__led" />
          <span className="spexr-df-pinned__project">{projectName}</span>
          <span className="spexr-df-card__harness">{harness}</span>
          <span className="spexr-df-card__status" data-kind="working">
            new session
          </span>
          <button
            className="sl-icon-btn spexr-df-pinned__close sl-fx-glass sl-fx-glass--pane sl-fx-press"
            title="Close"
            onClick={onClose}
          >
            <i className="codicon codicon-close" />
          </button>
        </div>
        {/*
          The same actions an AgentPinnedCard offers: they act on the project
          directory, which this card knows from the moment it is launched — long
          before the scan gives the session an id. Only the trash is missing,
          and that one genuinely needs a session to hide.
        */}
        <div className="spexr-df-pinned__actions">
          {isCurrent ? (
            <CurrentProjectChip />
          ) : (
            <button
              className="sl-btn sl-btn--ghost sl-fx-glass sl-fx-glass--pane sl-fx-press"
              onClick={onOpenProject}
              title={projectPath}
            >
              Open project
            </button>
          )}
          <button
            className="sl-btn sl-btn--ghost sl-fx-glass sl-fx-glass--pane sl-fx-press"
            onClick={onOpenTerminal}
            title={`Open a shell in the bottom panel at ${projectPath}`}
          >
            <i className="codicon codicon-terminal" /> Terminal here
          </button>
          <BrowserToggle browser={browser} />
        </div>
      </header>
      <CardSplit browser={browser}>
        {terminal ? (
          <TerminalMount term={terminal} />
        ) : (
          <div className="spexr-df-pinned__nofollow">Starting the session…</div>
        )}
      </CardSplit>
      <CardResizeHandle onPointerDown={onResizeStart} />
    </section>
  );
}

/** Condensed one-line row for lower-priority sessions below the card grid. */
export function AgentCondensedRow(props: {
  tile: AgentTile;
  now: number;
  onOpen: (t: AgentTile) => void;
  /** True when this tile's project is the one loaded in the window. */
  isCurrent: boolean;
  /** False inside a project group, whose header already names the project. */
  showProject: boolean;
  /** Move this session to the trash; absent for a row already in the trash. */
  onTrash?: ((t: AgentTile) => void) | undefined;
  /** Take this session back out of the trash; only passed inside the trash section. */
  onRestore?: ((t: AgentTile) => void) | undefined;
}): React.ReactElement {
  const { tile, now, onOpen, isCurrent, showProject, onTrash, onRestore } = props;
  const status = statusOf(tile);
  return (
    <button
      type="button"
      className="sl-list__row spexr-df-row"
      data-state={tile.state}
      data-status={status.kind}
      style={{ ["--tile-accent" as string]: `var(--sl-df-accent-${tile.accentId})` }}
      onClick={() => onOpen(tile)}
      title={[`${tile.projectPath} · ${status.label}`, contextNote(tile)]
        .filter(Boolean)
        .join("\n")}
    >
      <span className="spexr-df-row__led" />
      {(showProject || tile.customName) && (
        <span className="spexr-df-row__project">{tile.customName || projectLabel(tile)}</span>
      )}
      {showProject && isCurrent && <CurrentProjectChip />}
      <span className="spexr-df-row__harness">{tile.harness}</span>
      <span className="spexr-df-row__action">{tile.goal || tile.actionLine}</span>
      {(tile.lastFailed || tile.needsYou) && (
        <span className="spexr-df-row__status" data-kind={status.kind}>
          {status.label}
        </span>
      )}
      <CacheChip tile={tile} now={now} block="row" />
      <time className="spexr-df-row__time">{relativeTime(tile.lastActivityMs, now)}</time>
      {onTrash && <TrashAction tile={tile} mode="trash" onAct={onTrash} />}
      {onRestore && <TrashAction tile={tile} mode="restore" onAct={onRestore} />}
    </button>
  );
}

/**
 * Header for the sessions the user has set aside. Modelled on
 * {@link AgentGroupHeader}, but it names no project and starts shut: the trash is
 * a place to stop looking at, not a group to scan.
 */
export function TrashSectionHeader(props: {
  count: number;
  collapsed: boolean;
  onToggle: () => void;
}): React.ReactElement {
  const { count, collapsed, onToggle } = props;
  return (
    <header className="spexr-df-group__bar spexr-df-trash__bar">
      <button
        className="sl-icon-btn spexr-df-group__toggle sl-fx-glass sl-fx-glass--pane sl-fx-press"
        aria-expanded={!collapsed}
        title={collapsed ? "Show the trashed sessions" : "Hide the trashed sessions"}
        onClick={onToggle}
      >
        <i className={`codicon codicon-chevron-${collapsed ? "right" : "down"}`} />
      </button>
      <i className="codicon codicon-trash spexr-df-trash__icon" />
      <span className="spexr-df-group__name">Trash</span>
      <span className="spexr-df-group__count">
        {count} {count === 1 ? "session" : "sessions"}
      </span>
    </header>
  );
}
