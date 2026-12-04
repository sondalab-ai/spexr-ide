import { describe, expect, test } from "vitest";
import {
  relativeTime,
  formatClock,
  dayKey,
  formatDay,
  stateLabel,
  sortTiles,
  permissionLabel,
  modeLabel,
  groupTiles,
  placeInGroup,
  summaryTargets,
  launchTargets,
  projectDisplayName,
  defaultSessionName,
  matchShares,
  statusOf,
  liveOf,
} from "./darkfactory-format.js";
import type { AgentTile } from "../../common/darkfactory-protocol.js";
import { MAX_SESSION_NAME_CHARS } from "../../common/darkfactory-protocol.js";

const tile = (
  id: string,
  state: AgentTile["state"],
  needsYou = false,
  lastActivityMs = 0,
  over: Partial<AgentTile> = {},
): AgentTile => ({
  sessionId: id,
  harness: "claude",
  transcriptPath: `/p/${id}.jsonl`,
  projectPath: "/p",
  projectName: "p",
  state,
  needsYou,
  needsYouCertain: false,
  lastFailed: false,
  goal: "",
  actionLine: "",
  recentActions: [],
  lastActivityMs,
  turnCount: 0,
  accentId: 0,
  ...over,
});

describe("darkfactory-format", () => {
  test("relativeTime renders coarse buckets", () => {
    const now = 1_000_000_000_000;
    expect(relativeTime(now - 30_000, now)).toBe("just now");
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5m ago");
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3h ago");
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe("2d ago");
  });

  test("stateLabel maps v2 states to copy", () => {
    expect(stateLabel("working")).toBe("Working");
    expect(stateLabel("idle")).toBe("Idle");
    expect(stateLabel("done")).toBe("Done");
  });

  test("sortTiles: needs-you first (by state), then working, idle, done", () => {
    const out = sortTiles([
      tile("a", "done"),
      tile("b", "working"),
      tile("c", "idle", true),
      tile("d", "working", true),
    ]);
    expect(out.map((x) => x.sessionId)).toEqual(["d", "c", "b", "a"]);
  });

  test("permissionLabel maps modes to human copy", () => {
    expect(permissionLabel("auto")).toBe("Auto-approve tools");
    expect(permissionLabel("default")).toBe("Ask each time");
    expect(permissionLabel("plan")).toBe("Plan mode");
  });

  test("modeLabel hides the default mode", () => {
    expect(modeLabel("normal")).toBeUndefined();
    expect(modeLabel("accept-edits")).toBe("Accept edits");
  });

  test("groupTiles buckets sessions by projectPath, ordering members by attention", () => {
    const out = groupTiles([
      tile("a", "idle", false, 10, { projectPath: "/x", projectName: "x" }),
      tile("b", "working", false, 20, { projectPath: "/y", projectName: "y" }),
      tile("c", "working", true, 5, { projectPath: "/x", projectName: "x" }),
    ]);
    expect(out.map((g) => g.projectPath)).toEqual(["/x", "/y"]);
    expect(out[0]!.tiles.map((t) => t.sessionId)).toEqual(["c", "a"]);
    expect(out[1]!.tiles.map((t) => t.sessionId)).toEqual(["b"]);
  });

  test("groupTiles puts every worktree and subfolder of a repository in the repository's group", () => {
    const hub = "/src/hub";
    const out = groupTiles(
      [
        tile("a", "idle", false, 10, {
          projectPath: "/src/hub/.claude/worktrees/ds-729",
          projectName: "ds-729",
          groupPath: hub,
        }),
        tile("b", "idle", false, 20, {
          projectPath: "/src/hub/e2e",
          projectName: "e2e",
          groupPath: hub,
        }),
        tile("c", "idle", false, 30, { projectPath: "/src/other", projectName: "other" }),
      ],
      "/src/hub/.claude/worktrees/ds-729",
    );
    expect(out.map((g) => [g.projectPath, g.label, g.tiles.length, g.isCurrent])).toEqual([
      [hub, "hub", 2, true],
      ["/src/other", "other", 1, false],
    ]);
  });

  test("groupTiles names temp-directory sessions Scratch and sorts them last", () => {
    const out = groupTiles([
      tile("probe", "working", true, 99, {
        projectPath: "/tmp/spexr-probe-x",
        projectName: "spexr-probe-x",
        groupPath: "/tmp",
        scratch: true,
      }),
      tile("real", "done", false, 1, { projectPath: "/src/app", projectName: "app" }),
    ]);
    expect(out.map((g) => [g.label, !!g.scratch])).toEqual([
      ["app", false],
      ["Scratch", true],
    ]);
  });

  test("placeInGroup names a worktree, a subfolder or a sibling checkout, and nothing at the root", () => {
    const at = (projectPath: string) =>
      placeInGroup(tile("t", "idle", false, 0, { projectPath, groupPath: "/src/hub" }));
    expect(at("/src/hub")).toBe("");
    expect(at("/src/hub/.claude/worktrees/ds-729/e2e")).toBe("ds-729");
    expect(at("/src/hub/packages/ui")).toBe("packages/ui");
    expect(at("/src/hub-wt-perf")).toBe("hub-wt-perf");
    expect(placeInGroup(tile("old", "idle"))).toBe("");
  });

  test("groupTiles orders groups by their best attention rank", () => {
    const out = groupTiles([
      tile("a", "done", false, 100, { projectPath: "/x", projectName: "x" }),
      tile("b", "idle", false, 50, { projectPath: "/y", projectName: "y" }),
      tile("c", "working", false, 10, { projectPath: "/z", projectName: "z" }),
    ]);
    expect(out.map((g) => g.projectPath)).toEqual(["/z", "/y", "/x"]);
  });

  test("groupTiles breaks an attention tie with the most recent activity", () => {
    const out = groupTiles([
      tile("a", "idle", false, 10, { projectPath: "/x", projectName: "x" }),
      tile("b", "idle", false, 99, { projectPath: "/y", projectName: "y" }),
    ]);
    expect(out.map((g) => g.projectPath)).toEqual(["/y", "/x"]);
  });

  test("groupTiles lifts the current project above everything else", () => {
    const out = groupTiles(
      [
        tile("a", "working", true, 100, { projectPath: "/x", projectName: "x" }),
        tile("b", "done", false, 1, { projectPath: "/y", projectName: "y" }),
      ],
      "/y",
    );
    expect(out.map((g) => g.projectPath)).toEqual(["/y", "/x"]);
    expect(out[0]!.isCurrent).toBe(true);
    expect(out[1]!.isCurrent).toBe(false);
  });

  test("groupTiles matches the current project despite a trailing slash", () => {
    const out = groupTiles(
      [tile("a", "idle", false, 0, { projectPath: "/x", projectName: "x" })],
      "/x/",
    );
    expect(out[0]!.isCurrent).toBe(true);
  });

  test("groupTiles disambiguates same-named projects with their parent folder", () => {
    const out = groupTiles([
      tile("a", "working", false, 20, { projectPath: "/home/me/work/spexr", projectName: "spexr" }),
      tile("b", "working", false, 10, { projectPath: "/home/me/mine/spexr", projectName: "spexr" }),
      tile("c", "working", false, 5, { projectPath: "/home/me/other", projectName: "other" }),
    ]);
    expect(out.map((g) => g.label)).toEqual(["spexr — work", "spexr — mine", "other"]);
  });

  test("groupTiles labels a group with the name the user gave the project", () => {
    const out = groupTiles([
      tile("a", "idle", false, 0, {
        projectPath: "/home/me/work/spexr",
        projectName: "spexr",
        projectCustomName: "The wall",
      }),
    ]);
    expect(out[0]!.label).toBe("The wall");
    expect(out[0]!.customName).toBe("The wall");
  });

  test("groupTiles drops the parent suffix once a rename ends the collision", () => {
    const out = groupTiles([
      tile("a", "working", false, 20, {
        projectPath: "/home/me/work/spexr",
        projectName: "spexr",
        projectCustomName: "Day job",
      }),
      tile("b", "working", false, 10, { projectPath: "/home/me/mine/spexr", projectName: "spexr" }),
    ]);
    expect(out.map((g) => g.label)).toEqual(["Day job", "spexr"]);
  });

  test("groupTiles disambiguates two projects renamed to the same thing", () => {
    const out = groupTiles([
      tile("a", "working", false, 20, {
        projectPath: "/home/me/work/one",
        projectName: "one",
        projectCustomName: "Wall",
      }),
      tile("b", "working", false, 10, {
        projectPath: "/home/me/mine/two",
        projectName: "two",
        projectCustomName: "Wall",
      }),
    ]);
    expect(out.map((g) => g.label)).toEqual(["Wall — work", "Wall — mine"]);
  });

  test("groupTiles ignores a blank project name, so the folder name stands", () => {
    const out = groupTiles([
      tile("a", "idle", false, 0, { projectPath: "/x", projectName: "x", projectCustomName: "  " }),
    ]);
    expect(out[0]!.label).toBe("x");
    expect(out[0]!.customName).toBeUndefined();
  });

  test("groupTiles carries the shared accent of its members", () => {
    const out = groupTiles([
      tile("a", "idle", false, 0, { projectPath: "/x", projectName: "x", accentId: 3 }),
    ]);
    expect(out[0]!.accentId).toBe(3);
  });

  test("groupTiles returns nothing for no sessions", () => {
    expect(groupTiles([])).toEqual([]);
  });

  test("summaryTargets takes the most urgent sessions, flat", () => {
    const out = summaryTargets(
      [
        tile("a", "done", false, 30, { projectPath: "/x", projectName: "x" }),
        tile("b", "working", false, 20, { projectPath: "/x", projectName: "x" }),
        tile("c", "idle", false, 10, { projectPath: "/x", projectName: "x" }),
      ],
      undefined,
      2,
      0,
    );
    expect(out).toEqual(["b", "c"]);
  });

  test("summaryTargets also covers the lead session of every visible group", () => {
    const out = summaryTargets(
      [
        tile("a", "working", true, 90, { projectPath: "/x", projectName: "x" }),
        tile("b", "working", false, 80, { projectPath: "/x", projectName: "x" }),
        tile("c", "idle", false, 70, { projectPath: "/y", projectName: "y" }),
        tile("d", "done", false, 60, { projectPath: "/z", projectName: "z" }),
      ],
      undefined,
      2,
      3,
    );
    expect(out).toEqual(["a", "b", "c", "d"]);
  });

  test("summaryTargets always covers an expanded card, past every budget", () => {
    const out = summaryTargets(
      [
        tile("a", "working", false, 90, { projectPath: "/x", projectName: "x" }),
        tile("b", "idle", false, 80, { projectPath: "/x", projectName: "x" }),
        tile("pin", "done", false, 10, { projectPath: "/x", projectName: "x" }),
      ],
      undefined,
      1,
      1,
      ["pin"],
    );
    expect(out).toEqual(["pin", "a"]);
  });

  test("summaryTargets puts expanded cards first, without repeating them", () => {
    const out = summaryTargets(
      [
        tile("a", "working", false, 90, { projectPath: "/x", projectName: "x" }),
        tile("b", "idle", false, 80, { projectPath: "/x", projectName: "x" }),
      ],
      undefined,
      2,
      1,
      ["b"],
    );
    expect(out).toEqual(["b", "a"]);
  });

  test("summaryTargets drops an expanded card whose session has left the wall", () => {
    const out = summaryTargets(
      [tile("a", "working", false, 90, { projectPath: "/x", projectName: "x" })],
      undefined,
      1,
      0,
      ["gone"],
    );
    expect(out).toEqual(["a"]);
  });

  test("summaryTargets ignores groups past the visible limit", () => {
    const out = summaryTargets(
      [
        tile("a", "working", false, 90, { projectPath: "/x", projectName: "x" }),
        tile("b", "idle", false, 80, { projectPath: "/y", projectName: "y" }),
        tile("c", "done", false, 70, { projectPath: "/z", projectName: "z" }),
      ],
      undefined,
      1,
      2,
    );
    expect(out).toEqual(["a", "b"]);
  });
});

describe("launchTargets", () => {
  test("offers every project on the wall, alphabetically", () => {
    const targets = launchTargets([
      tile("a", "idle", false, 0, { projectPath: "/w/beta", projectName: "beta" }),
      tile("b", "idle", false, 0, { projectPath: "/w/alpha", projectName: "alpha" }),
    ]);
    expect(targets.map((t) => t.name)).toEqual(["alpha", "beta"]);
  });

  test("puts the window's own project first", () => {
    const targets = launchTargets(
      [
        tile("a", "idle", false, 0, { projectPath: "/w/alpha", projectName: "alpha" }),
        tile("b", "idle", false, 0, { projectPath: "/w/beta", projectName: "beta" }),
      ],
      "/w/beta",
    );
    expect(targets.map((t) => t.name)).toEqual(["beta", "alpha"]);
    expect(targets.map((t) => t.kind)).toEqual(["current", "session"]);
  });

  test("names the current project after its tile when it has one", () => {
    const targets = launchTargets(
      [tile("a", "idle", false, 0, { projectPath: "/w/repo", projectName: "Pretty Name" })],
      "/w/repo",
    );
    expect(targets).toEqual([{ path: "/w/repo", name: "Pretty Name", kind: "current" }]);
  });

  test("includes the current project even with no session on the wall", () => {
    expect(launchTargets([], "/w/fresh/proj")).toEqual([
      { path: "/w/fresh/proj", name: "proj", kind: "current" },
    ]);
  });

  test("lists a project once however many sessions it has", () => {
    const targets = launchTargets([
      tile("a", "idle", false, 0, { projectPath: "/w/one", projectName: "one" }),
      tile("b", "idle", false, 0, { projectPath: "/w/one", projectName: "one" }),
    ]);
    expect(targets).toHaveLength(1);
  });

  test("is empty when there is nothing to start in", () => {
    expect(launchTargets([])).toEqual([]);
  });

  test("appends recent workspaces after the projects with sessions", () => {
    const targets = launchTargets(
      [tile("a", "idle", false, 0, { projectPath: "/w/zeta", projectName: "zeta" })],
      "/w/here",
      ["/w/recent-one", "/w/recent-two"],
    );
    expect(targets.map((t) => t.name)).toEqual(["here", "zeta", "recent-one", "recent-two"]);
    expect(targets.map((t) => t.kind)).toEqual(["current", "session", "recent", "recent"]);
  });

  test("keeps the recents in the order given, most recent first", () => {
    const targets = launchTargets([], undefined, ["/w/zeta", "/w/alpha"]);
    expect(targets.map((t) => t.name)).toEqual(["zeta", "alpha"]);
  });

  test("drops a recent that already has a session or is the current project", () => {
    const targets = launchTargets(
      [tile("a", "idle", false, 0, { projectPath: "/w/live", projectName: "live" })],
      "/w/here",
      ["/w/live", "/w/here", "/w/fresh"],
    );
    expect(targets.map((t) => t.path)).toEqual(["/w/here", "/w/live", "/w/fresh"]);
  });

  test("matches a recent to a session project across trailing slashes", () => {
    const targets = launchTargets(
      [tile("a", "idle", false, 0, { projectPath: "/w/live", projectName: "live" })],
      undefined,
      ["/w/live/"],
    );
    expect(targets).toHaveLength(1);
  });

  test("ignores an empty recent path", () => {
    expect(launchTargets([], undefined, ["", "   "])).toEqual([]);
  });
});

describe("projectDisplayName", () => {
  test("is the last path segment", () => {
    expect(projectDisplayName("/Users/me/src/spexr")).toBe("spexr");
  });

  test("ignores a trailing slash", () => {
    expect(projectDisplayName("/Users/me/src/spexr/")).toBe("spexr");
  });
});

describe("defaultSessionName", () => {
  const goal = (text: string): AgentTile => tile("a", "idle", false, 0, { goal: text });

  test("prefers the name the user already gave the session", () => {
    const named = tile("a", "idle", false, 0, { goal: "Fix the login form", customName: "A name" });
    expect(defaultSessionName(named, "Reworking auth")).toBe("A name");
  });

  test("falls back to the AI headline when the session has no name", () => {
    expect(defaultSessionName(goal("Fix the login form"), "Reworking auth")).toBe("Reworking auth");
  });

  test("falls back to the first sentence of the goal when there is no headline", () => {
    expect(defaultSessionName(goal("Fix the login form. Then ship it."))).toBe(
      "Fix the login form",
    );
  });

  test("does not break a sentence on the dots inside a URL", () => {
    expect(defaultSessionName(goal("Tackle https://github.com/a/b/issues/4 with care"))).toBe(
      "Tackle https://github.com/a/b/issues/4 with care",
    );
  });

  test("keeps a goal that never terminates a sentence, cut to a heading's width", () => {
    expect(defaultSessionName(goal("x".repeat(200)))).toBe("x".repeat(MAX_SESSION_NAME_CHARS));
  });

  test("cuts a long first sentence on a word boundary", () => {
    const long = `${"word ".repeat(30)}end.`;
    const name = defaultSessionName(goal(long));
    expect(name.length).toBeLessThanOrEqual(MAX_SESSION_NAME_CHARS);
    expect(name.endsWith("word")).toBe(true);
  });

  test("keeps a whole model headline, which is what the field opens with", () => {
    // 16 words, the model's own cap for an overview line.
    const headline =
      "Session pushes the branch and opens a pull request describing the rename work it just finished";
    expect(headline.length).toBeGreaterThan(60);
    expect(defaultSessionName(goal("irrelevant"), headline)).toBe(headline);
  });

  test("falls back to the action line for a session with no goal", () => {
    const t = tile("a", "idle", false, 0, { goal: "", actionLine: "Editing auth.ts" });
    expect(defaultSessionName(t)).toBe("Editing auth.ts");
  });

  test("is empty when the session says nothing at all", () => {
    expect(defaultSessionName(tile("a", "idle", false, 0, { goal: "", actionLine: "" }))).toBe("");
  });
});

describe("matchShares", () => {
  test("splits a mixed hit into the two passes that produced it", () => {
    expect(matchShares({ score: 0.5, dense: 0.29, lexical: 0.21 })).toEqual({
      meaning: 58,
      words: 42,
    });
  });

  test("gives the whole score to meaning when no literal term matched", () => {
    expect(matchShares({ score: 0.4, dense: 0.4, lexical: 0 })).toEqual({ meaning: 100, words: 0 });
  });

  test("gives the whole score to words when the dense pass missed", () => {
    expect(matchShares({ score: 0.2, dense: 0, lexical: 0.2 })).toEqual({ meaning: 0, words: 100 });
  });

  test("always sums to 100, so the two rows never contradict each other", () => {
    const { meaning, words } = matchShares({ score: 0.3, dense: 0.1, lexical: 0.2 });
    expect(meaning + words).toBe(100);
  });

  test("is empty for a hit with no score, rather than dividing by zero", () => {
    expect(matchShares({ score: 0, dense: 0, lexical: 0 })).toEqual({ meaning: 0, words: 0 });
  });
});

describe("liveOf", () => {
  const tile = (over: Partial<AgentTile>): AgentTile =>
    ({
      state: "working",
      needsYou: false,
      needsYouCertain: false,
      lastFailed: false,
      ...over,
    }) as AgentTile;

  test("lights a tile only while its agent is working", () => {
    expect(liveOf(statusOf(tile({})))).toEqual({ "data-sl-fx-live": "run", "aria-busy": true });
    expect(liveOf(statusOf(tile({ state: "idle" })))).toEqual({});
    expect(liveOf(statusOf(tile({ state: "done" })))).toEqual({});
  });

  test("a working agent that waits on you or failed is not lit", () => {
    expect(liveOf(statusOf(tile({ needsYou: true })))).toEqual({});
    expect(liveOf(statusOf(tile({ lastFailed: true })))).toEqual({});
  });
});

describe("formatClock", () => {
  test("writes hours, minutes and seconds in the local zone, each as two digits", () => {
    const at = new Date(2026, 9, 9, 4, 3, 7).getTime();
    expect(formatClock(at)).toBe("04:03:07");
    expect(formatClock(new Date(2026, 9, 9, 23, 59, 59).getTime())).toBe("23:59:59");
  });
});

describe("dayKey / formatDay", () => {
  test("change at midnight, not at 24 hours", () => {
    const late = new Date(2026, 9, 9, 23, 59, 59).getTime();
    const early = new Date(2026, 9, 10, 0, 0, 1).getTime();
    expect(dayKey(late)).not.toBe(dayKey(early));
    expect(dayKey(late)).toBe(dayKey(new Date(2026, 9, 9, 0, 0, 0).getTime()));
  });

  test("formatDay names the weekday, the day and the month", () => {
    expect(formatDay(new Date(2026, 9, 9, 12).getTime())).toBe("Fri 9 Oct");
  });
});
