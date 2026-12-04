import { describe, expect, it } from "vitest";
import { buildTurnsText, buildFollowEvents, sessionGoal, recentAssistantProse } from "./turns.js";

describe("buildFollowEvents", () => {
  it("splits each prompt, reply, tool call, and result into its own typed event", () => {
    const entries = [
      { message: { role: "user", content: "fix the auth bug" } },
      {
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "On it." },
            { type: "tool_use", name: "Bash", input: { command: "pnpm test" } },
          ],
        },
      },
      { message: { role: "user", content: [{ type: "tool_result", content: "2 passing" }] } },
      {
        message: {
          role: "user",
          content: [{ type: "tool_result", is_error: true, content: "boom" }],
        },
      },
    ];
    expect(buildFollowEvents(entries, 10)).toEqual([
      { kind: "prompt", text: "fix the auth bug" },
      { kind: "assistant", text: "On it." },
      { kind: "tool", text: "pnpm test" },
      { kind: "result", text: "2 passing" },
      { kind: "error", text: "boom" },
    ]);
  });

  it("keeps the raw shell command for Bash (not the shortened digest form)", () => {
    const entries = [
      {
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", name: "Bash", input: { command: "git commit -m 'x' && git push" } },
          ],
        },
      },
    ];
    expect(buildFollowEvents(entries, 10)[0]).toEqual({
      kind: "tool",
      text: "git commit -m 'x' && git push",
    });
  });

  it("stamps each event with the time of its entry, and leaves the stamp out of an entry that has none or an unreadable one", () => {
    const at = "2026-10-09T13:58:06.000Z";
    const entries = [
      { timestamp: at, message: { role: "user", content: "stamped" } },
      { message: { role: "assistant", content: [{ type: "text", text: "no stamp" }] } },
      {
        timestamp: "not a date",
        message: { role: "assistant", content: [{ type: "text", text: "bad stamp" }] },
      },
      {
        timestamp: "2026-10-09T13:58:09.000Z",
        message: {
          role: "assistant",
          content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }],
        },
      },
    ];
    const events = buildFollowEvents(entries, 10);
    expect(events).toEqual([
      { kind: "prompt", text: "stamped", atMs: Date.parse(at) },
      { kind: "assistant", text: "no stamp" },
      { kind: "assistant", text: "bad stamp" },
      { kind: "tool", text: "ls", atMs: Date.parse("2026-10-09T13:58:09.000Z") },
    ]);
    expect("atMs" in events[1]!).toBe(false);
    expect("atMs" in events[2]!).toBe(false);
  });

  it("stamps every event of one entry with that entry's time", () => {
    const stamp = "2026-10-09T13:58:07.000Z";
    const entries = [
      {
        timestamp: stamp,
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "On it." },
            { type: "tool_use", name: "Bash", input: { command: "pnpm test" } },
          ],
        },
      },
    ];
    expect(buildFollowEvents(entries, 10).map((e) => e.atMs)).toEqual([
      Date.parse(stamp),
      Date.parse(stamp),
    ]);
  });

  it("drops injected/meta prompts and caps to the last N events", () => {
    const entries = [
      { isMeta: true, message: { role: "user", content: "<reminder>" } },
      { message: { role: "assistant", content: [{ type: "text", text: "a" }] } },
      { message: { role: "assistant", content: [{ type: "text", text: "b" }] } },
    ];
    expect(buildFollowEvents(entries, 1)).toEqual([{ kind: "assistant", text: "b" }]);
  });
});

describe("buildTurnsText", () => {
  it("renders tool_use with its target and keeps the last N events plus the goal", () => {
    const entries = [
      { message: { role: "user", content: "first" } },
      { message: { role: "assistant", content: [{ type: "text", text: "ok" }] } },
      { message: { role: "user", content: "second" } },
      {
        message: {
          role: "assistant",
          content: [{ type: "tool_use", name: "Edit", input: { file_path: "/x/auth.ts" } }],
        },
      },
      { message: { role: "user", content: "third" } },
    ];
    // last 2 events → [assistant: [Edit auth.ts], user: third]; goal "user: first" prepended.
    expect(buildTurnsText(entries, 2)).toBe("user: first\nassistant: [Edit auth.ts]\nuser: third");
  });

  it("returns an empty string for no entries", () => {
    expect(buildTurnsText([], 5)).toBe("");
  });

  it("keeps a legitimate prompt whose content ends in a colon", () => {
    const entries = [{ message: { role: "user", content: "Steps:" } }];
    expect(buildTurnsText(entries, 1)).toBe("user: Steps:");
  });

  it("renders the bash command as the tool target", () => {
    const entries = [
      {
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              name: "Bash",
              input: { command: `NODE_ENV=test pnpm --filter x test` },
            },
          ],
        },
      },
    ];
    expect(buildTurnsText(entries, 5)).toBe("assistant: [Bash: pnpm --filter x test]");
  });

  it("surfaces failed tool results and drops successful ones", () => {
    const entries = [
      {
        message: {
          role: "assistant",
          content: [{ type: "tool_use", name: "Bash", input: { command: "pnpm build" } }],
        },
      },
      {
        message: {
          role: "user",
          content: [{ type: "tool_result", is_error: true, content: "TS2345: type mismatch" }],
        },
      },
      {
        message: {
          role: "assistant",
          content: [{ type: "tool_use", name: "Read", input: { file_path: "/x/a.ts" } }],
        },
      },
      {
        message: {
          role: "user",
          content: [{ type: "tool_result", is_error: false, content: "file body here" }],
        },
      },
    ];
    expect(buildTurnsText(entries, 10)).toBe(
      "assistant: [Bash: pnpm build]\ntool error: TS2345: type mismatch\nassistant: [Read a.ts]",
    );
  });

  it("drops injected and meta user prompts", () => {
    const entries = [
      { isMeta: true, message: { role: "user", content: "<command-name>compact</command-name>" } },
      { message: { role: "user", content: "## Context\nsome injected block" } },
      { message: { role: "user", content: "real instruction" } },
    ];
    expect(buildTurnsText(entries, 10)).toBe("user: real instruction");
  });
});

describe("describeToolUse", () => {
  it("keeps a stripped bash command, a basename for file tools, and a raw pattern for search", async () => {
    const { describeToolUse } = await import("./action-distiller.js");
    expect(describeToolUse("Bash", { command: `FOO=1 git push origin main` })).toBe(
      "Bash: git push origin main",
    );
    expect(describeToolUse("Edit", { file_path: "/a/b/auth.ts" })).toBe("Edit auth.ts");
    expect(describeToolUse("Grep", { pattern: "authToken" })).toBe("Grep authToken");
    expect(describeToolUse("Bash", undefined)).toBe("Bash");
  });
});

describe("sessionGoal", () => {
  it("returns the first genuine user prompt", () => {
    const entries = [
      { isMeta: true, message: { role: "user", content: "<injected bootstrap>" } },
      { message: { role: "assistant", content: [{ type: "text", text: "On it." }] } },
      { message: { role: "user", content: [{ type: "text", text: "fix the login bug" }] } },
      { message: { role: "user", content: [{ type: "text", text: "a later instruction" }] } },
    ];
    expect(sessionGoal(entries)).toBe("fix the login bug");
  });

  it("skips tool_result carrier messages and meta/injected prompts", () => {
    const entries = [
      { message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } },
      { message: { role: "user", content: "[Request interrupted by user]" } },
      { message: { role: "user", content: "real task" } },
    ];
    expect(sessionGoal(entries)).toBe("real task");
  });

  it("returns '' when there is no genuine user prompt", () => {
    expect(sessionGoal([])).toBe("");
    expect(sessionGoal([{ message: { role: "assistant", content: "hi" } }])).toBe("");
  });
});

describe("recentAssistantProse", () => {
  it("keeps the last N assistant text segments and excludes tool chips", () => {
    const entries = [
      { message: { role: "user", content: "fix the bug" } },
      {
        message: {
          role: "assistant",
          content: [{ type: "text", text: "inspecting the redirect handler" }],
        },
      },
      {
        message: {
          role: "assistant",
          content: [{ type: "tool_use", name: "Edit", input: { file_path: "/x/auth.ts" } }],
        },
      },
      { message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } },
      {
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "the cookie is dropped on redirect" },
            { type: "tool_use", name: "Bash", input: { command: "pnpm test" } },
          ],
        },
      },
    ];
    // tool_use blocks contribute nothing; text-only entry and the text block of the
    // mixed entry survive, in order, capped to the last 2.
    expect(recentAssistantProse(entries, 2)).toEqual([
      "inspecting the redirect handler",
      "the cookie is dropped on redirect",
    ]);
  });

  it("ignores user prose and drops assistant entries with no text", () => {
    const entries = [
      { message: { role: "user", content: "not counted" } },
      {
        message: {
          role: "assistant",
          content: [{ type: "tool_use", name: "Read", input: { file_path: "/a.ts" } }],
        },
      },
      { message: { role: "assistant", content: "plain string prose" } },
    ];
    expect(recentAssistantProse(entries, 5)).toEqual(["plain string prose"]);
  });

  it("returns [] for no entries", () => {
    expect(recentAssistantProse([], 4)).toEqual([]);
  });
});
