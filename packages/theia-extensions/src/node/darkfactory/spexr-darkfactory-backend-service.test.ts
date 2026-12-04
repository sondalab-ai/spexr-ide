import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FSWatcher } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import {
  SpexrDarkfactoryBackendService,
  defaultOpencodeDataDir,
  forEachConcurrent,
  type DarkfactoryDeps,
  type NameStore,
} from "./spexr-darkfactory-backend-service.js";
import { stitchBoundedLines } from "./bounded-read.js";
import { configDirs as discoverConfigDirs } from "./config-dirs.js";
import { claudeHarness } from "../../common/harness/claude-harness.js";
import { loadSessionNames } from "./session-names-store.js";
import { loadProjectNames } from "./project-names-store.js";
import { ProjectGroups } from "./project-group.js";
import type { AgentTile, SpexrDarkfactoryClient } from "../../common/darkfactory-protocol.js";
import {
  MAX_PROJECT_NAME_CHARS,
  MAX_SESSION_NAME_CHARS,
} from "../../common/darkfactory-protocol.js";

const NOW = 100 * 3_600_000;

// Every service built here would otherwise read the developer's real
// ~/.spexr/session-names.json and ~/.spexr/project-names.json when it builds tiles.
let namesDir: string;
beforeAll(async () => {
  namesDir = await mkdtemp(join(tmpdir(), "spexr-df-names-"));
  process.env["SPEXR_SESSION_NAMES"] = join(namesDir, "session-names.json");
  process.env["SPEXR_PROJECT_NAMES"] = join(namesDir, "project-names.json");
});
afterAll(async () => {
  delete process.env["SPEXR_SESSION_NAMES"];
  delete process.env["SPEXR_PROJECT_NAMES"];
  await rm(namesDir, { recursive: true, force: true });
});

type ServiceOptions = NonNullable<ConstructorParameters<typeof SpexrDarkfactoryBackendService>[0]>;

/** The one working Claude session svc() lists by default: s1 in /Users/x/src/proj. */
const defaultTranscripts: NonNullable<ServiceOptions["listTranscripts"]> = () =>
  Promise.resolve([
    {
      harness: claudeHarness,
      ref: {
        sessionId: "s1",
        projectPath: "",
        mtimeMs: NOW - 5_000,
        loadEntries: async () => [
          { type: "mode", mode: "normal" },
          {
            cwd: "/Users/x/src/proj",
            type: "assistant",
            message: {
              role: "assistant",
              content: [{ type: "tool_use", name: "Edit", input: { file_path: "/x/auth.ts" } }],
            },
          },
          {
            type: "user",
            message: {
              role: "user",
              content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }],
            },
          },
        ],
      },
      claude: {
        sessionId: "s1",
        transcriptPath: "/PD/-proj/s1.jsonl",
        configDir: "/Users/x/.claude",
        mtimeMs: NOW - 5_000,
        readLines: () =>
          Promise.resolve([
            `{"type":"mode","mode":"normal"}`,
            `{"cwd":"/Users/x/src/proj","type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","name":"Edit","input":{"file_path":"/x/auth.ts"}}]}}`,
            `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}`,
          ]),
      },
    },
  ]);

function svc(over: Partial<ServiceOptions> = {}) {
  return new SpexrDarkfactoryBackendService({
    now: () => NOW,
    resumableConfigDir: "/Users/x/.claude",
    listTranscripts: defaultTranscripts,
    liveProjectDirs: () => Promise.resolve(new Set(["/Users/x/src/proj"])),
    ...over,
  });
}

/**
 * Keep the first crawl (S6g: it runs without an encoder too, to count tool
 * calls) out of a poll-counting test: it lists the transcripts once at
 * FIRST_CRAWL_DELAY_MS, which the poll's own scan count must not include.
 */
function withoutCrawl<T extends SpexrDarkfactoryBackendService>(s: T): T {
  vi.spyOn(s, "indexNow").mockResolvedValue(undefined);
  return s;
}

describe("SpexrDarkfactoryBackendService v2", () => {
  it("listTiles builds a working tile with a distilled action", async () => {
    const tiles = await svc().listTiles();
    expect(tiles).toHaveLength(1);
    expect(tiles[0]).toMatchObject({
      sessionId: "s1",
      harness: "claude",
      projectName: "proj",
      state: "working",
      actionLine: "Editing auth.ts",
      tool: "Edit",
    });
    expect(typeof tiles[0]!.accentId).toBe("number");
  });

  it("gives a working session's tile its exact tool count: absent on the first scan, then pushed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-count-"));
    const transcriptPath = join(dir, "s1.jsonl");
    const use = `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"a","name":"Bash","input":{}}]}}`;
    await writeFile(transcriptPath, [use, use, use, ""].join("\n"));
    try {
      const pushed: AgentTile[][] = [];
      const s = svc({
        configDirs: [],
        listTranscripts: async () =>
          (await defaultTranscripts()).map((u) => ({
            ...u,
            claude: { ...u.claude!, transcriptPath },
          })),
      });
      s.setClient({ ...fakeClient, onTilesChanged: (tiles) => pushed.push(tiles) });
      expect((await s.listTiles())[0]!.toolCount).toBeUndefined();
      await vi.waitFor(() => expect(pushed.some((tiles) => tiles[0]?.toolCount === 3)).toBe(true), {
        timeout: 2000,
      });
      expect((await s.listTiles())[0]!.toolCount).toBe(3);
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("counts tool calls on a crawl with no encoder, so idle and done tiles carry their count", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-count-"));
    const transcriptPath = join(dir, "s1.jsonl");
    const use = `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"a","name":"Bash","input":{}}]}}`;
    await writeFile(transcriptPath, [use, use, ""].join("\n"));
    try {
      const s = svc({
        configDirs: [],
        liveProjectDirs: () => Promise.resolve(new Set<string>()),
        listTranscripts: async () =>
          (await defaultTranscripts()).map((u) => ({
            ...u,
            claude: { ...u.claude!, transcriptPath },
          })),
      });
      await s.indexNow();
      expect((await s.listTiles())[0]).toMatchObject({ state: "idle", toolCount: 2 });
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("currentTiles starts one push before the first scan, and no other while it runs", async () => {
    let scans = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const pushed: AgentTile[][] = [];
    const s = svc({
      configDirs: [],
      detect: () => false,
      listTranscripts: async () => {
        scans++;
        await gate;
        return defaultTranscripts();
      },
    });
    s.setClient({ ...fakeClient, onTilesChanged: (tiles) => pushed.push(tiles) });
    expect(await s.currentTiles()).toEqual([]);
    expect(await s.currentTiles()).toEqual([]);
    expect(scans).toBe(1);
    release();
    await vi.waitFor(() => expect(pushed).toHaveLength(1), { timeout: 1000 });
    expect(pushed[0]).toHaveLength(1);
    expect(await s.currentTiles()).toEqual(pushed[0]);
    await new Promise((r) => setTimeout(r, 20));
    expect(scans).toBe(1);
    s.dispose();
  });

  it("currentTiles keeps the newest scan when an older one finishes last", async () => {
    let calls = 0;
    let releaseOlder!: () => void;
    const olderGate = new Promise<void>((r) => (releaseOlder = r));
    const s = svc({
      listTranscripts: async () => {
        calls++;
        if (calls === 1) {
          await olderGate;
          return defaultTranscripts();
        }
        return [];
      },
    });
    const older = s.listTiles();
    expect(await s.listTiles()).toEqual([]);
    releaseOlder();
    expect(await older).toHaveLength(1);
    expect(await s.currentTiles()).toEqual([]);
  });

  it("currentTiles hands back the last completed scan, without scanning or announcing one", async () => {
    let transcriptReads = 0;
    const unscanned = svc({
      listTranscripts: () => {
        transcriptReads++;
        return Promise.resolve([]);
      },
    });
    expect(await unscanned.currentTiles()).toEqual([]);
    expect(transcriptReads).toBe(0);

    const s = svc();
    const tiles = await s.listTiles();
    const announced: AgentTile[][] = [];
    s.onScanned((t) => announced.push(t));
    expect(await s.currentTiles()).toEqual(tiles);
    expect(await s.currentTiles()).toEqual(tiles);
    expect(announced).toHaveLength(0);
  });

  it("planFocus returns readonly-follow for a working session, resume-terminal for an idle one", async () => {
    const s = svc();
    await s.listTiles();
    expect((await s.planFocus("s1")).kind).toBe("readonly-follow"); // working elsewhere

    const idle = svc({ liveProjectDirs: () => Promise.resolve(new Set()) });
    await idle.listTiles();
    const plan = await idle.planFocus("s1");
    expect(plan.kind).toBe("resume-terminal");
    expect(plan.configDir).toBe("/Users/x/.claude");
  });

  it("summarize parses now/overview from the model and caches by mtime", async () => {
    let calls = 0;
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-"));
    const transcriptPath = join(dir, "s1.jsonl");
    await writeFile(
      transcriptPath,
      [
        `{"type":"mode","mode":"normal"}`,
        `{"cwd":"/Users/x/src/proj","type":"user","message":{"role":"user","content":[{"type":"text","text":"fix the login page: the session cookie is dropped after the redirect and users get logged out"}]}}`,
        `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"I will inspect the redirect handler."}]}}`,
        `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","name":"Edit","input":{"file_path":"/x/auth.ts"}}]}}`,
        `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}`,
      ].join("\n"),
    );
    try {
      const s = svc({
        listTranscripts: () =>
          Promise.resolve([
            {
              harness: claudeHarness,
              ref: {
                sessionId: "s1",
                projectPath: "",
                mtimeMs: NOW - 5_000,
                loadEntries: async () => [
                  { type: "mode", mode: "normal" },
                  {
                    cwd: "/Users/x/src/proj",
                    type: "user",
                    message: {
                      role: "user",
                      content: [
                        {
                          type: "text",
                          text: "fix the login page: the session cookie is dropped after the redirect and users get logged out",
                        },
                      ],
                    },
                  },
                  {
                    type: "assistant",
                    message: {
                      role: "assistant",
                      content: [{ type: "text", text: "I will inspect the redirect handler." }],
                    },
                  },
                  {
                    type: "assistant",
                    message: {
                      role: "assistant",
                      content: [
                        { type: "tool_use", name: "Edit", input: { file_path: "/x/auth.ts" } },
                      ],
                    },
                  },
                  {
                    type: "user",
                    message: {
                      role: "user",
                      content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }],
                    },
                  },
                ],
              },
              claude: {
                sessionId: "s1",
                transcriptPath,
                configDir: "/Users/x/.claude",
                mtimeMs: NOW - 5_000,
                readLines: () => Promise.resolve([]),
              },
            },
          ]),
        generator: {
          generate: async () => null,
          isAvailable: () => true,
          summarize: async (_prompt, kind) => {
            calls++;
            return kind === "overview"
              ? "migrating browse-blueprints to the design system"
              : "inspecting the redirect handler that drops the cookie";
          },
        },
      });
      await s.listTiles();
      // Both lines are model-written (two separate single-clause asks), cleaned.
      expect(await s.summarize("s1")).toEqual({
        now: "Inspecting the redirect handler that drops the cookie",
        overview: "Migrating browse-blueprints to the design system",
      });
      await s.summarize("s1");
      expect(calls).toBe(2); // two asks (now + overview) on the first call; cached by mtime after
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("summarize returns empty fields when no model is available", async () => {
    const s = svc();
    await s.listTiles();
    expect(await s.summarize("s1")).toEqual({ now: "", overview: "" });
  });

  it("stitchBoundedLines returns whole lines untouched when not truncated", () => {
    expect(stitchBoundedLines("a\nb\nc", "", false)).toEqual(["a", "b", "c"]);
  });

  it("stitchBoundedLines drops the partial line at each cut and skips the middle", () => {
    // head ends mid-line ("par"), tail starts mid-line ("tial") — both dropped.
    expect(stitchBoundedLines('{"a":1}\n{"b":2}\npar', 'tial\n{"y":9}\n{"z":10}', true)).toEqual([
      '{"a":1}',
      '{"b":2}',
      '{"y":9}',
      '{"z":10}',
    ]);
  });

  it("planFocus routes a working opencode session to readonly-follow (fork stays an explicit CTA)", async () => {
    const { opencodeHarness } = await import("../../common/harness/opencode-harness.js");
    const s = svc({
      listTranscripts: () =>
        Promise.resolve([
          {
            harness: opencodeHarness,
            ref: {
              sessionId: "ses_live",
              projectPath: "/Users/x/src/oc-live",
              mtimeMs: NOW - 5_000,
              loadEntries: async () => [
                {
                  message: {
                    role: "user",
                    content: [{ type: "text", text: "keep building the dashboard widgets" }],
                  },
                },
                {
                  message: {
                    role: "assistant",
                    content: [{ type: "tool_use", name: "Bash", input: { command: "pnpm test" } }],
                  },
                },
                { message: { role: "user", content: [{ type: "tool_result", is_error: false }] } },
              ],
            },
          },
        ]),
      liveProjectDirs: () => Promise.resolve(new Set(["/Users/x/src/oc-live"])),
    });
    const tiles = await s.listTiles();
    expect(tiles[0]).toMatchObject({ sessionId: "ses_live", state: "working" });
    expect((await s.planFocus("ses_live")).kind).toBe("readonly-follow");
  });

  it("listConfigDirs names every discovered account, the default one first", async () => {
    const s = svc({
      configDirs: ["/Users/x/.claude-perso", "/Users/x/.claude"],
      defaultAccountDir: "/Users/x/.claude",
    });
    expect(await s.listConfigDirs()).toEqual([
      { path: "/Users/x/.claude", label: ".claude", isDefault: true },
      { path: "/Users/x/.claude-perso", label: ".claude-perso", isDefault: false },
    ]);
  });

  // SPEXR is often started from a shell that exports CLAUDE_CONFIG_DIR. That
  // value decides what an inherited --resume attaches to, and nothing else: a
  // new session gets the account exported into its own shell line, so labelling
  // the launcher with it pre-selected an account the user never picked.
  it("listConfigDirs ignores the inherited config dir when marking the default", async () => {
    const s = svc({
      configDirs: ["/Users/x/.claude", "/Users/x/.claude-perso"],
      resumableConfigDir: "/Users/x/.claude-perso",
      defaultAccountDir: "/Users/x/.claude",
    });
    expect(await s.listConfigDirs()).toEqual([
      { path: "/Users/x/.claude", label: ".claude", isDefault: true },
      { path: "/Users/x/.claude-perso", label: ".claude-perso", isDefault: false },
    ]);
  });

  it("planFocus falls back to readonly-follow when the session's config dir isn't resumable", async () => {
    const s = svc({
      liveProjectDirs: () => Promise.resolve(new Set()),
      resumableConfigDir: "/Users/x/.claude-perso", // session is in /Users/x/.claude
    });
    await s.listTiles();
    expect((await s.planFocus("s1")).kind).toBe("readonly-follow");
  });

  it("merges opencode sessions from the harness and marks them always resumable", async () => {
    const { opencodeHarness } = await import("../../common/harness/opencode-harness.js");
    const s = svc({
      listTranscripts: () =>
        Promise.resolve([
          {
            harness: opencodeHarness,
            ref: {
              sessionId: "ses_abc123",
              projectPath: "/Users/x/src/oc-proj",
              mtimeMs: NOW - 60_000,
              loadEntries: async () => [
                { message: { role: "user", content: [{ type: "text", text: "fix the login" }] } },
                {
                  message: {
                    role: "assistant",
                    content: [{ type: "tool_use", name: "Bash", input: { command: "pnpm test" } }],
                  },
                },
              ],
            },
          },
        ]),
      liveProjectDirs: () => Promise.resolve(new Set()),
    });
    const tiles = await s.listTiles();
    expect(tiles).toHaveLength(1);
    expect(tiles[0]).toMatchObject({
      sessionId: "ses_abc123",
      harness: "opencode",
      projectName: "oc-proj",
      goal: "fix the login",
    });
    // idle + opencode → always resumable (no config-dir mismatch possible)
    expect((await s.planFocus("ses_abc123")).kind).toBe("resume-terminal");
  });

  it("summarizes opencode sessions from their export entries (no transcript file)", async () => {
    const { opencodeHarness } = await import("../../common/harness/opencode-harness.js");
    const seen: Record<string, string> = {};
    const s = svc({
      listTranscripts: () =>
        Promise.resolve([
          {
            harness: opencodeHarness,
            ref: {
              sessionId: "ses_sum",
              projectPath: "/Users/x/src/oc-proj",
              mtimeMs: NOW - 60_000,
              // enough rendered context to clear MIN_SUMMARY_CHARS (thin sessions are skipped)
              loadEntries: async () => [
                {
                  message: {
                    role: "user",
                    content: [
                      {
                        type: "text",
                        text: "fix the login page: the session cookie is dropped after the redirect and users get logged out",
                      },
                    ],
                  },
                },
                {
                  message: {
                    role: "assistant",
                    content: [{ type: "text", text: "I will inspect the redirect handler." }],
                  },
                },
                {
                  message: {
                    role: "assistant",
                    content: [{ type: "tool_use", name: "Bash", input: { command: "pnpm test" } }],
                  },
                },
              ],
            },
          },
        ]),
      liveProjectDirs: () => Promise.resolve(new Set()),
      generator: {
        generate: async () => null,
        isAvailable: () => true,
        summarize: async (prompt, kind) => {
          seen[kind] = prompt;
          return kind === "overview" ? "fixing the login bug" : "running the login tests";
        },
      },
    });
    await s.listTiles();
    // Both lines model-written from real content (two separate single-clause asks).
    expect(await s.summarize("ses_sum")).toEqual({
      now: "Running the login tests",
      overview: "Fixing the login bug",
    });
    expect(seen.overview).toContain("fix the login page"); // overview is grounded in the session goal
    expect(seen.overview).toContain("inspect the redirect handler"); // …plus recent progress prose
    expect(seen.overview).not.toContain("[Bash:"); // tool chips stay out — no enumeration temptation
    expect(seen.now).toContain("inspect the redirect handler"); // now is fed only the recent prose
    expect(seen.now).not.toContain("fix the login page"); // …not the goal
  });

  it("summarizes a resumed session with a terse goal but substantial recent work", async () => {
    const { opencodeHarness } = await import("../../common/harness/opencode-harness.js");
    let calls = 0;
    const s = svc({
      listTranscripts: () =>
        Promise.resolve([
          {
            harness: opencodeHarness,
            ref: {
              sessionId: "ses_resumed",
              projectPath: "/Users/x/src/oc-proj",
              mtimeMs: NOW - 60_000,
              // Terse goal ("continua") — the old turns-digest gate cleared 120 only
              // because it added tool-chip lines; chip-free prose must still qualify.
              loadEntries: async () => [
                { message: { role: "user", content: [{ type: "text", text: "continua" }] } },
                {
                  message: {
                    role: "assistant",
                    content: [
                      {
                        type: "text",
                        text: "tracing the redirect handler that drops the session cookie",
                      },
                    ],
                  },
                },
                {
                  message: {
                    role: "assistant",
                    content: [
                      {
                        type: "text",
                        text: "the cookie flag is cleared before the 302 response is written",
                      },
                    ],
                  },
                },
                {
                  message: {
                    role: "assistant",
                    content: [
                      { type: "tool_use", name: "Edit", input: { file_path: "/x/auth.ts" } },
                    ],
                  },
                },
              ],
            },
          },
        ]),
      liveProjectDirs: () => Promise.resolve(new Set()),
      generator: {
        generate: async () => null,
        isAvailable: () => true,
        summarize: async (_prompt, kind) => {
          calls++;
          return kind === "overview"
            ? "restoring the dropped session cookie on redirect"
            : "editing the auth redirect handler";
        },
      },
    });
    await s.listTiles();
    expect(await s.summarize("ses_resumed")).toEqual({
      now: "Editing the auth redirect handler",
      overview: "Restoring the dropped session cookie on redirect",
    });
    expect(calls).toBe(2); // terse goal did not gate the model out
  });

  it("skips inference on thin context but still shows the deterministic action line", async () => {
    const { opencodeHarness } = await import("../../common/harness/opencode-harness.js");
    let calls = 0;
    const s = svc({
      listTranscripts: () =>
        Promise.resolve([
          {
            harness: opencodeHarness,
            ref: {
              sessionId: "ses_thin",
              projectPath: "/Users/x/src/oc-proj",
              mtimeMs: NOW - 60_000,
              loadEntries: async () => [
                { message: { role: "user", content: [{ type: "text", text: "test" }] } },
                {
                  message: {
                    role: "assistant",
                    content: [{ type: "text", text: "Test ricevuto." }],
                  },
                },
              ],
            },
          },
        ]),
      liveProjectDirs: () => Promise.resolve(new Set()),
      generator: {
        generate: async () => null,
        isAvailable: () => true,
        summarize: async () => {
          calls++;
          return "Now: x\nOverview: y";
        },
      },
    });
    await s.listTiles();
    expect(await s.summarize("ses_thin")).toEqual({ now: "Test ricevuto.", overview: "" });
    expect(calls).toBe(0); // thin context → no inference, no fabrication
  });

  it("keeps the pipeline intact when an opencode session has no cwd", async () => {
    const { opencodeHarness } = await import("../../common/harness/opencode-harness.js");
    const s = svc({
      listTranscripts: () =>
        Promise.resolve([
          {
            harness: opencodeHarness,
            ref: {
              sessionId: "ses_empty",
              projectPath: "",
              mtimeMs: NOW - 5_000,
              loadEntries: async () => [],
            },
          },
        ]),
    });
    const tiles = await s.listTiles();
    expect(tiles).toHaveLength(0); // no cwd → skipped; nothing crashes
  });
});

interface WatchCall {
  dir: string;
  recursive: boolean;
}

function fakeWatch(
  calls: WatchCall[],
): (dir: string, recursive: boolean, onChange: () => void) => FSWatcher {
  return (dir, recursive) => {
    calls.push({ dir, recursive });
    return { close: () => {}, on: () => {} } as unknown as FSWatcher;
  };
}

const fakeClient: SpexrDarkfactoryClient = {
  onTilesChanged: () => {},
  onFollowChunk: () => {},
  onSessionIndexProgress: () => {},
};

type NameStoreDeps = Required<Pick<DarkfactoryDeps, "sessionNameStore" | "projectNameStore">>;

/**
 * In-memory name stores for the fake-timer tests. The default stores read a
 * file, which is real I/O `advanceTimersByTimeAsync` cannot drive: on a busy
 * runner the first scan was still in flight at the next tick, the poll skips a
 * tick while a scan runs, and the test counted one scan where it expected two.
 */
function memoryNameStores(): NameStoreDeps {
  const store = (): NameStore => {
    let saved = new Map<string, string>();
    return {
      load: () => Promise.resolve(new Map(saved)),
      save: (names) => {
        saved = new Map(names);
        return Promise.resolve();
      },
    };
  };
  return { sessionNameStore: store(), projectNameStore: store() };
}

describe("wall watcher", () => {
  it("watches the opencode data dir alongside the Claude config dirs when opencode is installed", async () => {
    const calls: WatchCall[] = [];
    const s = svc({
      configDirs: ["/c1", "/c2"],
      detect: (h) => h.id === "opencode",
      opencodeDataDir: () => "/oc/data",
      watchDir: fakeWatch(calls),
    });
    s.setClient(fakeClient);
    await vi.waitFor(() => expect(calls.some((c) => c.dir === "/oc/data")).toBe(true), {
      timeout: 1000,
    });
    expect(calls).toContainEqual({ dir: "/c1/projects", recursive: true });
    expect(calls).toContainEqual({ dir: "/c2/projects", recursive: true });
    expect(calls).toContainEqual({ dir: "/oc/data", recursive: false });
    s.dispose();
  });

  it("skips the opencode data dir when opencode is not installed", async () => {
    const calls: WatchCall[] = [];
    const s = svc({
      configDirs: ["/c1"],
      detect: (h) => h.id === "claude",
      opencodeDataDir: () => "/oc/data",
      watchDir: fakeWatch(calls),
    });
    s.setClient(fakeClient);
    await vi.waitFor(() => expect(calls.some((c) => c.dir === "/c1/projects")).toBe(true), {
      timeout: 1000,
    });
    await new Promise((r) => setTimeout(r, 50)); // let the async arm complete before asserting absence
    expect(calls.some((c) => c.dir === "/oc/data")).toBe(false);
    s.dispose();
  });

  it("derives the opencode data dir from XDG_DATA_HOME, falling back to ~/.local/share/opencode", () => {
    expect(defaultOpencodeDataDir({ XDG_DATA_HOME: "/xdg" })).toBe("/xdg/opencode");
    expect(defaultOpencodeDataDir({ XDG_DATA_HOME: "  " })).toBe(
      join(homedir(), ".local", "share", "opencode"),
    );
    expect(defaultOpencodeDataDir({})).toBe(join(homedir(), ".local", "share", "opencode"));
  });
});

describe("forEachConcurrent", () => {
  it("processes every item without exceeding the concurrency limit", async () => {
    let inFlight = 0;
    let maxSeen = 0;
    const done: number[] = [];
    const items = Array.from({ length: 25 }, (_, i) => i);
    await forEachConcurrent(items, 8, async (i) => {
      inFlight++;
      maxSeen = Math.max(maxSeen, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      done.push(i);
      inFlight--;
    });
    expect(maxSeen).toBeLessThanOrEqual(8);
    expect(maxSeen).toBeGreaterThan(1); // genuinely parallel, not serialized
    expect([...done].sort((a, b) => a - b)).toEqual(items);
  });

  it("handles empty input", async () => {
    await forEachConcurrent([], 4, async () => {});
  });
});

type Pushable = { pushTiles(): Promise<void> };

describe("pushTiles coalescing + live-dir cache", () => {
  it("is single-flight: pushes during an in-flight scan coalesce into one follow-up scan", async () => {
    let scans = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const s = svc({
      configDirs: [],
      detect: () => false,
      listTranscripts: async () => {
        scans++;
        await gate;
        return [];
      },
    });
    s.setClient(fakeClient);
    const push = s as unknown as Pushable;
    const first = push.pushTiles(); // starts scan #1, holds on the gate
    push.pushTiles(); // in flight → only marks dirty
    push.pushTiles(); // in flight → only marks dirty
    await new Promise((r) => setTimeout(r, 10));
    release();
    await first;
    expect(scans).toBe(2); // #1 + exactly one coalesced follow-up, not three
    s.dispose();
  });

  it("reuses live-project dirs within the TTL and re-checks after it expires", async () => {
    let t = 1_000;
    let psCalls = 0;
    const s = svc({
      now: () => t,
      listTranscripts: () => Promise.resolve([]),
      liveProjectDirs: async () => {
        psCalls++;
        return new Set<string>();
      },
    });
    await s.listTiles();
    await s.listTiles();
    expect(psCalls).toBe(1); // within TTL → served from cache
    t += 15_000; // LIVE_DIRS_TTL_MS
    await s.listTiles();
    expect(psCalls).toBe(2); // TTL expired → re-checked
  });
});

/** A minimal but real Claude transcript: has a cwd, a mode line (→ interactive) and a prompt. */
async function writeSession(home: string, configDir: string, sessionId: string): Promise<void> {
  const projectDir = join(home, configDir, "projects", "-tmp-proj");
  await mkdir(projectDir, { recursive: true });
  await writeFile(
    join(projectDir, `${sessionId}.jsonl`),
    [
      `{"type":"mode","mode":"normal"}`,
      `{"cwd":"${join(home, "proj")}","type":"user","message":{"role":"user","content":[{"type":"text","text":"fix the auth check"}]}}`,
      `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"on it"}]}}`,
    ].join("\n"),
  );
}

describe("config-dir rediscovery", () => {
  // The regression this guards: config dirs used to be discovered once, in the
  // constructor. A session started outside SPEXR under an account dir that did
  // not exist (or had no `projects/`) at startup was then invisible for the life
  // of the process — no watcher covered it, and no rescan would ever look there.
  it("picks up a session under a config dir that appeared after construction", async () => {
    const home = await mkdtemp(join(tmpdir(), "spexr-df-home-"));
    try {
      await writeSession(home, ".claude", "s-known");
      const s = new SpexrDarkfactoryBackendService({
        // Stands in for production's per-scan discovery, running the real one.
        configDirs: () => discoverConfigDirs({}, { home }),
        detect: (h) => h.id === "claude",
        liveProjectDirs: () => Promise.resolve(null),
      });
      expect((await s.listTiles()).map((t) => t.sessionId)).toEqual(["s-known"]);

      await writeSession(home, ".claude-later", "s-outside");
      const after = (await s.listTiles()).map((t) => t.sessionId);
      expect(after).toContain("s-outside");
      expect(after).toContain("s-known");
      expect(await s.listConfigDirs()).toContainEqual({
        path: join(home, ".claude-later"),
        label: ".claude-later",
        isDefault: false,
      });
      s.dispose();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("wall polling", () => {
  it("rescans on the poll interval without any watcher event", async () => {
    vi.useFakeTimers();
    try {
      let scans = 0;
      const s = withoutCrawl(
        svc({
          configDirs: [],
          detect: () => false,
          watchDir: fakeWatch([]),
          ...memoryNameStores(),
          listTranscripts: async () => {
            scans++;
            return [];
          },
        }),
      );
      s.setClient(fakeClient);
      expect(scans).toBe(0); // arming the watchers alone does not scan
      await vi.advanceTimersByTimeAsync(20_000); // POLL_INTERVAL_MS
      expect(scans).toBe(1);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(scans).toBe(2);
      s.dispose();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(scans).toBe(2); // disposed → the timer is gone
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("requestScans (the plant schedule's shared scan ticker)", () => {
  const counting = () => {
    const c = { scans: 0, gate: undefined as Promise<void> | undefined };
    const s = withoutCrawl(
      svc({
        configDirs: [],
        detect: () => false,
        watchDir: fakeWatch([]),
        ...memoryNameStores(),
        listTranscripts: async () => {
          c.scans++;
          await c.gate;
          return [];
        },
      }),
    );
    return { s, c };
  };

  it("two holders share one ticker that scans every poll interval with no window open, until both release", async () => {
    vi.useFakeTimers();
    try {
      const { s, c } = counting();
      const releaseA = s.requestScans();
      const releaseB = s.requestScans();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(c.scans).toBe(1);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(c.scans).toBe(2);
      releaseA();
      releaseA(); // idempotent: it must not release B's hold too
      await vi.advanceTimersByTimeAsync(20_000);
      expect(c.scans).toBe(3);
      releaseB();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(c.scans).toBe(3);
      s.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("with a window open, a hold adds no second ticker, and releasing it leaves the wall's poll running", async () => {
    vi.useFakeTimers();
    try {
      const { s, c } = counting();
      s.setClient(fakeClient);
      const release = s.requestScans();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(c.scans).toBe(1);
      release();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(c.scans).toBe(2);
      s.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays quiet while polling is paused and resumes after", async () => {
    vi.useFakeTimers();
    try {
      const { s, c } = counting();
      s.setPollingPaused(true);
      const release = s.requestScans();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(c.scans).toBe(0);
      s.setPollingPaused(false);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(c.scans).toBe(1);
      release();
      s.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips a tick while a scan is still in flight", async () => {
    vi.useFakeTimers();
    try {
      const { s, c } = counting();
      let open!: () => void;
      c.gate = new Promise<void>((r) => (open = r));
      const release = s.requestScans();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(c.scans).toBe(1);
      c.gate = undefined;
      open();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(c.scans).toBe(2);
      release();
      s.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("setPollingPaused", () => {
  it("stops the rescan while paused and restarts it after", async () => {
    vi.useFakeTimers();
    try {
      let scans = 0;
      const s = withoutCrawl(
        svc({
          configDirs: [],
          detect: () => false,
          watchDir: fakeWatch([]),
          ...memoryNameStores(),
          listTranscripts: async () => {
            scans++;
            return [];
          },
        }),
      );
      s.setClient(fakeClient);
      s.setPollingPaused(true);
      await vi.advanceTimersByTimeAsync(40_000);
      expect(scans).toBe(0);
      s.setPollingPaused(false);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(scans).toBe(1);
      s.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("searchSessions", () => {
  /**
   * `count` sessions, the last of which carries the OLDEST mtime: listTiles
   * sorts descending and keeps the first RECENT_LIMIT (60), so only that one
   * ends up outside the scan window and comes back as an archived hit.
   */
  function searchSvc(count: number, archivedGoal: string, indexPath: string) {
    const refs = Array.from({ length: count }, (_, i) => {
      const last = i === count - 1;
      const id = last ? "archived" : `s${i}`;
      const goal = last ? archivedGoal : `unrelated maintenance chore number ${i}`;
      const cwd = last ? "/Users/x/src/mine/spexr" : `/Users/x/src/proj${i}`;
      const mtimeMs = last ? NOW - 10_000_000 : NOW - 1_000 * i;
      const lines = [
        `{"type":"mode","mode":"normal"}`,
        `{"cwd":"${cwd}","type":"user","message":{"role":"user","content":[{"type":"text","text":"${goal}"}]}}`,
        `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","name":"Edit","input":{"file_path":"${cwd}/src/theme.css"}}]}}`,
      ];
      return {
        harness: claudeHarness,
        ref: {
          sessionId: id,
          projectPath: "",
          mtimeMs,
          loadEntries: async () => lines.map((l) => JSON.parse(l)),
        },
        claude: {
          sessionId: id,
          transcriptPath: `/PD/-proj/${id}.jsonl`,
          configDir: "/Users/x/.claude",
          mtimeMs,
          readLines: () => Promise.resolve(lines),
        },
      };
    });
    return svc({
      listTranscripts: () => Promise.resolve(refs),
      liveProjectDirs: () => Promise.resolve(new Set<string>()),
      sessionIndexPath: indexPath,
      // Two directions only: anything about effects, and everything else.
      embed: async (texts: string[]) =>
        texts.map((t) =>
          /effect/i.test(t) ? Float32Array.from([1, 0]) : Float32Array.from([0, 1]),
        ),
    });
  }

  it("returns [] for an empty query", async () => {
    expect(await svc().searchSessions("   ")).toEqual([]);
  });

  it("opens an archived hit even after a scan has cleared the live index", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-search-"));
    try {
      const s = searchSvc(61, "adding new effects to the spexr design system", join(dir, "i.json"));
      await s.indexNow();
      await s.listTiles(); // clears the scan-owned index, as every poll does

      const hits = await s.searchSessions("new effects in the design system");
      const archived = hits.find((h) => h.archived);
      expect(archived).toBeDefined();
      expect(archived!.tile.projectName).toBe("spexr");
      expect(archived!.tile.goal).toContain("effects");
      expect(hits[0]!.tile.sessionId).toBe("archived");
      // The archived branch builds its hits in a pass of its own, so it is the
      // one that can silently lose a match field the other still carries.
      expect(archived!.dense + archived!.lexical).toBeCloseTo(archived!.score, 10);
      expect(archived!.terms).toContain("effects");

      const plan = await s.planFocus("archived");
      expect(plan.projectPath).toBe("/Users/x/src/mine/spexr");
      expect(plan.configDir).toBe("/Users/x/.claude");
      expect(plan.kind).toBe("resume-terminal");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("returns a session inside the scan window as the scan built it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-search-"));
    try {
      const s = searchSvc(3, "adding new effects to the spexr design system", join(dir, "i.json"));
      await s.indexNow();
      const tiles = await s.listTiles();
      const hits = await s.searchSessions("new effects in the design system");
      const hit = hits.find((h) => h.tile.sessionId === "archived");
      expect(hit!.archived).toBe(false);
      expect(hit!.tile).toBe(tiles.find((t) => t.sessionId === "archived"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("renameSession", () => {
  async function namedSvc(): Promise<{
    s: ReturnType<typeof svc>;
    pushed: AgentTile[][];
    dir: string;
  }> {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-rename-"));
    const s = svc({ sessionNamesPath: join(dir, "names.json") });
    const pushed: AgentTile[][] = [];
    s.setClient({
      onTilesChanged: (tiles) => pushed.push(tiles),
      onFollowChunk: () => {},
      onSessionIndexProgress: () => {},
    } as SpexrDarkfactoryClient);
    return { s, pushed, dir };
  }

  it("names a session and pushes the renamed tile without waiting for a scan", async () => {
    const { s, pushed, dir } = await namedSvc();
    try {
      await s.listTiles();
      pushed.length = 0;
      await s.renameSession("s1", "  Typography fix  ");
      expect(pushed.at(-1)!.find((t) => t.sessionId === "s1")!.customName).toBe("Typography fix");
      expect((await s.listTiles())[0]!.customName).toBe("Typography fix");
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("renames that overlap (a schedule naming several sessions at once) all land, one write at a time", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-rename-"));
    try {
      const s = svc({ sessionNamesPath: join(dir, "names.json") });
      const ids = Array.from({ length: 12 }, (_, i) => `s${i}`);
      await Promise.all(ids.map((id) => s.renameSession(id, `Name ${id}`)));
      const onDisk = JSON.parse(await readFile(join(dir, "names.json"), "utf8")) as Record<
        string,
        string
      >;
      expect(Object.keys(onDisk).sort()).toEqual([...ids].sort());
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("survives a restart, because the name is on disk and not in the tile", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-rename-"));
    try {
      const first = svc({ sessionNamesPath: join(dir, "names.json") });
      await first.listTiles();
      await first.renameSession("s1", "Typography fix");
      first.dispose();

      const second = svc({ sessionNamesPath: join(dir, "names.json") });
      expect((await second.listTiles())[0]!.customName).toBe("Typography fix");
      second.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("clears the name on an empty string, leaving no blank heading behind", async () => {
    const { s, pushed, dir } = await namedSvc();
    try {
      await s.listTiles();
      await s.renameSession("s1", "Typography fix");
      await s.renameSession("s1", "   ");
      expect(pushed.at(-1)!.find((t) => t.sessionId === "s1")).not.toHaveProperty("customName");
      expect((await s.listTiles())[0]).not.toHaveProperty("customName");
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("caps a name at the width a card head can carry", async () => {
    const { s, dir } = await namedSvc();
    try {
      await s.listTiles();
      await s.renameSession("s1", "x".repeat(200));
      expect((await s.listTiles())[0]!.customName).toHaveLength(MAX_SESSION_NAME_CHARS);
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("stores a name for a session the wall has not scanned, and pushes nothing", async () => {
    const { s, pushed, dir } = await namedSvc();
    try {
      await s.renameSession("never-scanned", "Old work");
      expect(pushed).toEqual([]);
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("renameProject", () => {
  /** Two sessions in one project, plus one in another, so a rename has a scope to respect. */
  function ref(sessionId: string, cwd: string) {
    return {
      harness: claudeHarness,
      ref: {
        sessionId,
        projectPath: "",
        mtimeMs: NOW - 5_000,
        loadEntries: async () => [
          { type: "mode", mode: "normal" },
          {
            cwd,
            type: "assistant",
            message: {
              role: "assistant",
              content: [{ type: "tool_use", name: "Edit", input: { file_path: "/x/a.ts" } }],
            },
          },
        ],
      },
      claude: {
        sessionId,
        transcriptPath: `/PD/-p/${sessionId}.jsonl`,
        configDir: "/Users/x/.claude",
        mtimeMs: NOW - 5_000,
        readLines: () => Promise.resolve([]),
      },
    };
  }

  async function projectSvc(): Promise<{
    s: ReturnType<typeof svc>;
    pushed: AgentTile[][];
    dir: string;
  }> {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-project-rename-"));
    const s = svc({
      projectNamesPath: join(dir, "projects.json"),
      listTranscripts: () =>
        Promise.resolve([
          ref("a", "/Users/x/src/proj"),
          ref("b", "/Users/x/src/proj"),
          ref("c", "/Users/x/src/other"),
        ]),
    });
    const pushed: AgentTile[][] = [];
    s.setClient({
      onTilesChanged: (tiles) => pushed.push(tiles),
      onFollowChunk: () => {},
      onSessionIndexProgress: () => {},
    } as SpexrDarkfactoryClient);
    return { s, pushed, dir };
  }

  const named = (tiles: AgentTile[], id: string) =>
    tiles.find((t) => t.sessionId === id)!.projectCustomName;

  it("names every session of the project in one push, and leaves the others alone", async () => {
    const { s, pushed, dir } = await projectSvc();
    try {
      await s.listTiles();
      pushed.length = 0;
      await s.renameProject("/Users/x/src/proj", "  Day job  ");
      expect(pushed).toHaveLength(1);
      expect(named(pushed[0]!, "a")).toBe("Day job");
      expect(named(pushed[0]!, "b")).toBe("Day job");
      expect(named(pushed[0]!, "c")).toBeUndefined();
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("survives a restart, because the name is on disk and not in the tile", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-project-rename-"));
    try {
      const first = svc({ projectNamesPath: join(dir, "projects.json") });
      await first.listTiles();
      await first.renameProject("/Users/x/src/proj", "Day job");
      first.dispose();

      const second = svc({ projectNamesPath: join(dir, "projects.json") });
      expect((await second.listTiles())[0]!.projectCustomName).toBe("Day job");
      second.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("matches the project despite a trailing slash on the path it is given", async () => {
    const { s, dir } = await projectSvc();
    try {
      await s.listTiles();
      await s.renameProject("/Users/x/src/proj/", "Day job");
      expect(named(await s.listTiles(), "a")).toBe("Day job");
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("clears the name on an empty string, leaving the folder name to stand", async () => {
    const { s, pushed, dir } = await projectSvc();
    try {
      await s.listTiles();
      await s.renameProject("/Users/x/src/proj", "Day job");
      await s.renameProject("/Users/x/src/proj", "   ");
      expect(pushed.at(-1)!.find((t) => t.sessionId === "a")).not.toHaveProperty(
        "projectCustomName",
      );
      expect((await s.listTiles()).find((t) => t.sessionId === "a")).not.toHaveProperty(
        "projectCustomName",
      );
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("caps a name at the width a group header can carry", async () => {
    const { s, dir } = await projectSvc();
    try {
      await s.listTiles();
      await s.renameProject("/Users/x/src/proj", "x".repeat(200));
      expect(named(await s.listTiles(), "a")).toHaveLength(MAX_PROJECT_NAME_CHARS);
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("stores a name for a project the wall has not scanned, and pushes nothing", async () => {
    const { s, pushed, dir } = await projectSvc();
    try {
      await s.renameProject("/Users/x/src/never-scanned", "Old work");
      expect(pushed).toEqual([]);
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("the name sweep", () => {
  /** A clock the test moves, so a second sweep can come due without waiting ten minutes. */
  function clock(): { now: () => number; advance: (ms: number) => void } {
    let at = NOW;
    return { now: () => at, advance: (ms) => (at += ms) };
  }

  const TEN_MINUTES = 10 * 60_000;

  /** A session of some other project, so a scan can be short of `s1` without being empty. */
  function otherRef(sessionId: string) {
    return {
      harness: claudeHarness,
      ref: {
        sessionId,
        projectPath: "",
        mtimeMs: NOW - 5_000,
        loadEntries: async () => [
          { cwd: "/Users/x/src/other", type: "user", message: { role: "user", content: "hi" } },
        ],
      },
      claude: {
        sessionId,
        transcriptPath: `/PD/-other/${sessionId}.jsonl`,
        configDir: "/Users/x/.claude",
        mtimeMs: NOW - 5_000,
        readLines: () => Promise.resolve([]),
      },
    };
  }

  async function storeDir(): Promise<string> {
    return mkdtemp(join(tmpdir(), "spexr-df-sweep-"));
  }

  it("forgets the name of a session whose transcript is gone, once a second sweep agrees", async () => {
    const dir = await storeDir();
    const namesPath = join(dir, "names.json");
    try {
      const c = clock();
      const named = svc({ now: c.now, sessionNamesPath: namesPath });
      await named.listTiles();
      await named.renameSession("s1", "Typography fix");
      named.dispose();

      const gone = svc({
        now: c.now,
        sessionNamesPath: namesPath,
        listTranscripts: () => Promise.resolve([otherRef("s2")]),
      });
      await gone.listTiles(); // first strike: the name is kept
      expect((await loadSessionNames(namesPath)).get("s1")).toBe("Typography fix");
      c.advance(TEN_MINUTES + 1);
      await gone.listTiles(); // second strike: the name goes
      expect(await loadSessionNames(namesPath)).toEqual(new Map());
      gone.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps a name the sweep has missed only once, so a flaky scan costs nothing", async () => {
    const dir = await storeDir();
    const namesPath = join(dir, "names.json");
    try {
      const c = clock();
      const named = svc({ now: c.now, sessionNamesPath: namesPath });
      await named.listTiles();
      await named.renameSession("s1", "Typography fix");
      named.dispose();

      const flaky = svc({
        now: c.now,
        sessionNamesPath: namesPath,
        listTranscripts: () => Promise.resolve([otherRef("s2")]),
      });
      await flaky.listTiles();
      c.advance(TEN_MINUTES + 1);
      flaky.dispose();

      // The session is back on the second sweep: the first strike is forgotten.
      const back = svc({ now: c.now, sessionNamesPath: namesPath });
      await back.listTiles();
      expect((await loadSessionNames(namesPath)).get("s1")).toBe("Typography fix");
      back.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("gives a name typed between two sweeps its strikes back, rather than deleting it", async () => {
    const dir = await storeDir();
    const namesPath = join(dir, "names.json");
    try {
      const c = clock();
      // The scan never sees `s1`: naming a session whose transcript is not
      // written yet is supported, and it is the case this regression is about.
      const s = svc({
        now: c.now,
        sessionNamesPath: namesPath,
        listTranscripts: () => Promise.resolve([otherRef("s2")]),
      });
      await s.renameSession("s1", "Typography fix");
      await s.listTiles(); // first strike

      c.advance(TEN_MINUTES + 1);
      await s.renameSession("s1", "Typography fix, take two"); // the strike is spent
      await s.listTiles();
      expect((await loadSessionNames(namesPath)).get("s1")).toBe("Typography fix, take two");
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps every name when the scan came back empty, which is never proof", async () => {
    const dir = await storeDir();
    const namesPath = join(dir, "names.json");
    try {
      const c = clock();
      const named = svc({ now: c.now, sessionNamesPath: namesPath });
      await named.listTiles();
      await named.renameSession("s1", "Typography fix");
      named.dispose();

      const blind = svc({
        now: c.now,
        sessionNamesPath: namesPath,
        listTranscripts: () => Promise.resolve([]),
      });
      await blind.listTiles();
      c.advance(TEN_MINUTES + 1);
      await blind.listTiles();
      expect((await loadSessionNames(namesPath)).get("s1")).toBe("Typography fix");
      blind.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("forgets the name of a project whose folder was deleted", async () => {
    const dir = await storeDir();
    const projectsPath = join(dir, "projects.json");
    try {
      const c = clock();
      const named = svc({ now: c.now, projectNamesPath: projectsPath });
      await named.listTiles();
      await named.renameProject("/Users/x/src/proj", "Day job");
      named.dispose();

      const swept = svc({
        now: c.now,
        projectNamesPath: projectsPath,
        // The project folder is gone; its parent is still there.
        dirExists: (p) => Promise.resolve(p === "/Users/x/src"),
      });
      await swept.listTiles();
      expect(await loadProjectNames(projectsPath)).toEqual(new Map());
      swept.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps a project name when the parent is unreachable too, as an unplugged volume is", async () => {
    const dir = await storeDir();
    const projectsPath = join(dir, "projects.json");
    try {
      const c = clock();
      const named = svc({ now: c.now, projectNamesPath: projectsPath });
      await named.listTiles();
      await named.renameProject("/Users/x/src/proj", "Day job");
      named.dispose();

      const swept = svc({
        now: c.now,
        projectNamesPath: projectsPath,
        dirExists: () => Promise.resolve(false),
      });
      await swept.listTiles();
      expect((await loadProjectNames(projectsPath)).get("/Users/x/src/proj")).toBe("Day job");
      swept.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("renameSession and the search index", () => {
  /**
   * Two sessions with unremarkable goals, indexed. The encoder here answers on
   * one axis only — "hydra" or not — so a query matches by the lexical half and
   * by a vector the rename had to re-encode, not by chance.
   */
  function indexedSvc(indexPath: string, namesPath: string) {
    const refs = ["s1", "s2"].map((id) => {
      const lines = [
        `{"type":"mode","mode":"normal"}`,
        `{"cwd":"/Users/x/src/proj","type":"user","message":{"role":"user","content":[{"type":"text","text":"routine maintenance chore ${id}"}]}}`,
      ];
      return {
        harness: claudeHarness,
        ref: {
          sessionId: id,
          projectPath: "",
          mtimeMs: NOW - 1_000,
          loadEntries: async () => lines.map((l) => JSON.parse(l)),
        },
        claude: {
          sessionId: id,
          transcriptPath: `/PD/-proj/${id}.jsonl`,
          configDir: "/Users/x/.claude",
          mtimeMs: NOW - 1_000,
          readLines: () => Promise.resolve(lines),
        },
      };
    });
    return svc({
      listTranscripts: () => Promise.resolve(refs),
      liveProjectDirs: () => Promise.resolve(new Set<string>()),
      sessionIndexPath: indexPath,
      sessionNamesPath: namesPath,
      embed: async (texts: string[]) =>
        texts.map((t) =>
          /hydra/i.test(t) ? Float32Array.from([1, 0]) : Float32Array.from([0, 1]),
        ),
    });
  }

  it("finds a session by the name it was just given, without waiting for a crawl", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-rename-index-"));
    try {
      const s = indexedSvc(join(dir, "i.json"), join(dir, "names.json"));
      await s.indexNow();
      await s.listTiles();
      expect(await s.searchSessions("hydra")).toEqual([]);

      await s.renameSession("s2", "Hydra migration");
      const hits = await s.searchSessions("hydra");
      expect(hits.map((h) => h.tile.sessionId)).toEqual(["s2"]);
      expect(hits[0]!.tile.customName).toBe("Hydra migration");
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("overlapping renames of indexed sessions all land in the index, one write at a time", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-rename-index-"));
    try {
      const s = indexedSvc(join(dir, "i.json"), join(dir, "names.json"));
      await s.indexNow();
      await s.listTiles();
      await Promise.all([
        ...Array.from({ length: 10 }, (_, i) => s.renameSession(i % 2 ? "s2" : "s1", `Hydra ${i}`)),
        s.renameSession("s1", "Hydra uno"),
        s.renameSession("s2", "Hydra due"),
      ]);
      const onDisk = await readFile(join(dir, "i.json"), "utf8");
      expect(onDisk).toContain("Hydra uno");
      expect(onDisk).toContain("Hydra due");
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("stops matching a name that was replaced, rather than keeping both", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-rename-index-"));
    try {
      const s = indexedSvc(join(dir, "i.json"), join(dir, "names.json"));
      await s.indexNow();
      await s.listTiles();
      await s.renameSession("s2", "Hydra migration");
      await s.renameSession("s2", "Kraken migration");
      expect(await s.searchSessions("hydra")).toEqual([]);
      s.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("carries the name into a crawl, so a restart indexes it named", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-rename-index-"));
    try {
      const first = indexedSvc(join(dir, "i.json"), join(dir, "names.json"));
      await first.renameSession("s2", "Hydra migration"); // before any index exists
      first.dispose();

      const second = indexedSvc(join(dir, "i.json"), join(dir, "names.json"));
      await second.indexNow();
      await second.listTiles();
      expect((await second.searchSessions("hydra")).map((h) => h.tile.sessionId)).toEqual(["s2"]);
      second.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("listSessionLinks", () => {
  const line = (o: unknown): string => JSON.stringify(o);
  const prResult = (n: number): string =>
    line({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", content: `https://github.com/o/r/pull/${n}\n` }],
      },
    });

  async function withTranscript(lines: string[]) {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-links-"));
    const file = join(dir, "s1.jsonl");
    await writeFile(file, lines.join("\n") + "\n");
    const s = svc({
      listTranscripts: () =>
        Promise.resolve([
          {
            harness: claudeHarness,
            ref: {
              sessionId: "s1",
              projectPath: "",
              mtimeMs: NOW - 5_000,
              loadEntries: async () => [
                { type: "mode", mode: "normal" },
                {
                  cwd: "/Users/x/src/proj",
                  type: "user",
                  message: { role: "user", content: "go" },
                },
              ],
            },
            claude: {
              sessionId: "s1",
              transcriptPath: file,
              configDir: "/Users/x/.claude",
              mtimeMs: NOW - 5_000,
              readLines: () =>
                Promise.resolve([
                  line({ type: "mode", mode: "normal" }),
                  line({
                    cwd: "/Users/x/src/proj",
                    type: "user",
                    message: { role: "user", content: "go" },
                  }),
                ]),
            },
          },
        ]),
    });
    await s.listTiles();
    return { s, file, dir };
  }

  it("returns the links a transcript printed, then only picks up what was appended", async () => {
    const { s, file, dir } = await withTranscript([prResult(1)]);
    try {
      expect((await s.listSessionLinks("s1")).map((l) => l.url)).toEqual([
        "https://github.com/o/r/pull/1",
      ]);
      await writeFile(file, prResult(2) + "\n", { flag: "a" });
      expect((await s.listSessionLinks("s1")).map((l) => l.url)).toEqual([
        "https://github.com/o/r/pull/2",
        "https://github.com/o/r/pull/1",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("returns nothing for a session it does not know", async () => {
    expect(await svc().listSessionLinks("nope")).toEqual([]);
  });
});

describe("startFollow", () => {
  it("sends the current tail again when a reloaded window asks to follow a session it already follows", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spexr-df-follow-"));
    const file = join(dir, "s1.jsonl");
    const entries = [
      { type: "mode", mode: "normal" },
      { cwd: "/Users/x/src/proj", type: "user", message: { role: "user", content: "hello there" } },
      {
        type: "assistant",
        message: { role: "assistant", content: [{ type: "text", text: "hi" }] },
      },
    ];
    await writeFile(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
    const s = svc({
      listTranscripts: () =>
        Promise.resolve([
          {
            harness: claudeHarness,
            ref: {
              sessionId: "s1",
              projectPath: "",
              mtimeMs: NOW - 5_000,
              loadEntries: async () => entries,
            },
            claude: {
              sessionId: "s1",
              transcriptPath: file,
              configDir: "/Users/x/.claude",
              mtimeMs: NOW - 5_000,
              readLines: () => Promise.resolve(entries.map((e) => JSON.stringify(e))),
            },
          },
        ]),
    });
    const chunks: number[] = [];
    (s as unknown as { client: SpexrDarkfactoryClient }).client = {
      ...fakeClient,
      onFollowChunk: (_id, events) => chunks.push(events.length),
    };
    try {
      await s.listTiles();
      await s.startFollow("s1");
      expect(chunks).toEqual([2]);
      // The window reloaded: its view is empty, the backend still follows.
      await s.startFollow("s1");
      expect(chunks).toEqual([2, 2]);
    } finally {
      await s.stopFollow("s1");
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("wall window: SDK runs and resume copies", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "spexr-df-lineage-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** A Claude ref over a real transcript file, counting how often it is read. */
  async function claudeRef(id: string, mtimeMs: number, entries: object[], reads = { n: 0 }) {
    const transcriptPath = join(dir, `${id}.jsonl`);
    const lines = entries.map((e) => JSON.stringify(e));
    await writeFile(transcriptPath, lines.join("\n") + "\n");
    return {
      harness: claudeHarness,
      ref: {
        sessionId: id,
        projectPath: "",
        mtimeMs,
        loadEntries: async () => {
          reads.n++;
          return entries;
        },
      },
      claude: {
        sessionId: id,
        transcriptPath,
        configDir: "/Users/x/.claude",
        mtimeMs,
        readLines: () => Promise.resolve(lines),
      },
    };
  }

  const mode = { type: "mode", mode: "normal" };
  const turn = (uuid: string, text: string) => ({
    type: "user",
    uuid,
    cwd: "/Users/x/src/proj",
    message: { role: "user", content: text },
  });

  it("does not let SDK runs push interactive sessions off the wall, and reads each finished run once", async () => {
    const reads = { n: 0 };
    const sdk = await Promise.all(
      Array.from({ length: 70 }, (_, i) =>
        claudeRef(
          `sdk${i}`,
          NOW - i,
          [{ ...turn(`u${i}`, "Review this change"), entrypoint: "sdk-py" }],
          reads,
        ),
      ),
    );
    const real = await claudeRef("real", NOW - 1_000_000, [mode, turn("r", "build the wall")]);
    const s = svc({
      listTranscripts: () => Promise.resolve([...sdk, real]),
      liveProjectDirs: () => Promise.resolve(new Set<string>()),
    });
    expect((await s.listTiles()).map((t) => t.sessionId)).toEqual(["real"]);
    const firstReads = reads.n;
    expect(firstReads).toBe(70);
    await s.listTiles();
    expect(reads.n).toBe(firstReads);
  });

  it("shows a resumed conversation once, on its newest copy, carrying the older copy's name", async () => {
    const namesPath = join(dir, "names.json");
    const older = await claudeRef("older", NOW - 50_000, [
      mode,
      turn("r", "fix the wall"),
      turn("a1", "and the cards"),
    ]);
    const newer = await claudeRef("newer", NOW - 1_000, [
      mode,
      turn("r", "fix the wall"),
      turn("a1", "and the cards"),
      turn("b1", "continue"),
    ]);
    const s = svc({
      listTranscripts: () => Promise.resolve([newer, older]),
      liveProjectDirs: () => Promise.resolve(new Set<string>()),
      sessionNamesPath: namesPath,
    });
    await s.listTiles();
    await s.renameSession("older", "Wall fixes");
    const tiles = await s.listTiles();
    expect(tiles.map((t) => t.sessionId)).toEqual(["newer"]);
    expect(tiles[0]!.supersedes).toEqual(["older"]);
    expect(tiles[0]!.customName).toBe("Wall fixes");
  });

  it("reads the goal from further in when hook output pushed the first prompt past the head read", async () => {
    const hook = {
      type: "attachment",
      attachment: { type: "hook_additional_context", content: "x".repeat(40_000) },
    };
    const tool = {
      type: "assistant",
      uuid: "t1",
      cwd: "/Users/x/src/proj",
      message: {
        role: "assistant",
        content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }],
      },
    };
    const ref = await claudeRef("hooked", NOW - 1_000, [
      mode,
      hook,
      turn("p", "clean up the wall"),
      tool,
    ]);
    // The bounded read the scan gets: the head holds only the hook, the tail only tool calls.
    ref.ref.loadEntries = async () => [mode, tool];
    const s = svc({
      listTranscripts: () => Promise.resolve([ref]),
      liveProjectDirs: () => Promise.resolve(new Set<string>()),
    });
    const [tile] = await s.listTiles();
    expect(tile!.goal).toBe("clean up the wall");
  });

  it("groups a worktree session under its repository, sharing its colour and name", async () => {
    const home = join(dir, "home");
    const repo = join(home, "src", "hub");
    await mkdir(join(repo, ".git"), { recursive: true });
    const cwdAt = (path: string) => ({
      type: "user",
      uuid: path,
      cwd: path,
      message: { role: "user", content: "work" },
    });
    const main = await claudeRef("main", NOW - 1_000, [mode, cwdAt(repo)]);
    const wt = await claudeRef("wt", NOW - 2_000, [
      mode,
      cwdAt(join(repo, ".claude", "worktrees", "ds-729")),
    ]);
    const s = svc({
      listTranscripts: () => Promise.resolve([main, wt]),
      liveProjectDirs: () => Promise.resolve(new Set<string>()),
      projectGroups: new ProjectGroups(() => NOW, home, join(dir, "tmp")),
      projectNamesPath: join(dir, "project-names.json"),
    });
    await s.listTiles();
    await s.renameProject(repo, "Hub");
    const tiles = await s.listTiles();
    expect(tiles.map((t) => [t.sessionId, t.groupPath, t.projectCustomName])).toEqual([
      ["main", repo, "Hub"],
      ["wt", repo, "Hub"],
    ]);
    expect(tiles[0]!.accentId).toBe(tiles[1]!.accentId);
  });

  it("keeps both branches of a fork that each moved on", async () => {
    const a = await claudeRef("branch-a", NOW - 2_000, [
      mode,
      turn("r", "fix"),
      turn("a1", "x"),
      turn("a2", "branch a"),
    ]);
    const b = await claudeRef("branch-b", NOW - 1_000, [
      mode,
      turn("r", "fix"),
      turn("a1", "x"),
      turn("b2", "branch b"),
    ]);
    const s = svc({
      listTranscripts: () => Promise.resolve([a, b]),
      liveProjectDirs: () => Promise.resolve(new Set<string>()),
    });
    const tiles = await s.listTiles();
    expect(tiles.map((t) => t.sessionId).sort()).toEqual(["branch-a", "branch-b"]);
    expect(tiles.every((t) => t.supersedes === undefined)).toBe(true);
  });
});
