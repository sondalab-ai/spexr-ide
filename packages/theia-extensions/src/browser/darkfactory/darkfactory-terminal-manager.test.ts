import { describe, expect, it, vi } from "vitest";
import { SpexrDarkfactoryTerminalManager } from "./darkfactory-terminal-manager.js";

// The manager's inject token comes from a module that loads Lumino, which reads `document` at import; the tests set `trust` by hand.
vi.mock("@theia/workspace/lib/browser/workspace-trust-service", () => ({
  WorkspaceTrustService: class WorkspaceTrustService {},
}));

const UUID = "0f8f1a2b-3c4d-5e6f-9a0b-1c2d3e4f5a6b";
const SES = "ses_abc123XYZ";

interface NewTerminalCall {
  options: Record<string, unknown>;
}

/** A terminal widget whose id, disposal and failed-attach event can be driven by hand. */
interface FakeTerminal {
  terminalId: number;
  isDisposed: boolean;
  /** The backend id `start` was asked to attach to, if any. */
  startedWith?: number;
  processId: Promise<number>;
  /** Mirrors Theia's own guard: dispose() only closes the backend while this is true. */
  closeOnDispose: boolean;
  start(id?: number): Promise<void>;
  /** Mirrors `TerminalWidgetImpl.storeState()`: flips `closeOnDispose` off. */
  storeState(): void;
  dispose(): void;
  onDidDispose(listener: () => void): void;
  onDidOpenFailure(listener: () => void): { dispose(): void };
  /** Report the failure Theia fires when a re-attach finds no backend process. */
  failAttach(): void;
}

/** `onClose` mirrors `shellTerminalServer.close(id)`, called only when dispose() finds `closeOnDispose` still true. */
function fakeTerminal(onClose: (id: number) => void = () => {}): FakeTerminal {
  const disposeListeners: (() => void)[] = [];
  const failureListeners: (() => void)[] = [];
  const term: FakeTerminal = {
    terminalId: 1,
    isDisposed: false,
    processId: Promise.resolve(4242),
    closeOnDispose: true,
    start: async (id?: number) => {
      if (id !== undefined) {
        term.startedWith = id;
        term.terminalId = id;
      }
    },
    storeState: () => {
      term.closeOnDispose = false;
    },
    dispose: () => {
      // Mirrors TerminalWidgetImpl.dispose(): reaches the backend only while
      // closeOnDispose is still true, exactly like the real widget.
      if (term.closeOnDispose) onClose(term.terminalId);
      term.isDisposed = true;
      disposeListeners.forEach((l) => l());
    },
    onDidDispose: (l) => {
      disposeListeners.push(l);
    },
    onDidOpenFailure: (l) => {
      failureListeners.push(l);
      return {
        dispose: () => {
          failureListeners.splice(failureListeners.indexOf(l), 1);
        },
      };
    },
    failAttach: () => {
      term.terminalId = -1;
      failureListeners.slice().forEach((l) => l());
    },
  };
  return term;
}

function makeManager(
  prefs: Record<string, unknown> = {},
  trusted = true,
): {
  manager: SpexrDarkfactoryTerminalManager;
  calls: NewTerminalCall[];
  terms: FakeTerminal[];
  /** Backend ids `shellTerminalServer.close` was called with, in order. */
  closes: number[];
} {
  const calls: NewTerminalCall[] = [];
  const terms: FakeTerminal[] = [];
  const closes: number[] = [];
  const manager = new SpexrDarkfactoryTerminalManager();
  (manager as unknown as { terminalService: unknown }).terminalService = {
    newTerminal: (options: Record<string, unknown>) => {
      calls.push({ options });
      const term = fakeTerminal((id) => closes.push(id));
      terms.push(term);
      return term;
    },
  };
  // Stands in for both reads the manager makes: `get` for scalars, and
  // `inspect` for the launch profiles, whose scopes are read one by one so an
  // empty outer array cannot erase an inner one.
  (manager as unknown as { trust: unknown }).trust = { getWorkspaceTrust: async () => trusted };
  (manager as unknown as { preferences: unknown }).preferences = {
    get: (key: string) => prefs[key] ?? "",
    inspect: (key: string) => ({ preferenceName: key, globalValue: prefs[key] }),
  };
  return { manager, calls, terms, closes };
}

function shellLine(calls: NewTerminalCall[]): string {
  const args = calls[0]!.options.shellArgs as string[];
  return args[args.length - 1]!;
}

describe("SpexrDarkfactoryTerminalManager harness selection", () => {
  it("launches claude --resume with the config dir export for a UUID session", async () => {
    const { manager, calls } = makeManager();
    await manager.openEmbedded(UUID, "/Users/x/proj", "/Users/x/.claude-work", false);
    expect(calls).toHaveLength(1);
    expect(shellLine(calls)).toBe(
      `export CLAUDE_CONFIG_DIR='/Users/x/.claude-work'; cd '/Users/x/proj'; claude '--resume' '${UUID}'; exec "$SHELL" -i`,
    );
    expect(calls[0]!.options.env).toEqual({ CLAUDE_CONFIG_DIR: "/Users/x/.claude-work" });
  });

  // The default account is the one an unset CLAUDE_CONFIG_DIR selects; exporting
  // its path would reach a different keychain entry, and so a different login.
  it("unsets the variable for the default account instead of exporting its path", async () => {
    const { manager, calls } = makeManager();
    await manager.openEmbedded(UUID, "/Users/x/proj", "/Users/x/.claude", false);
    expect(shellLine(calls)).toBe(
      `unset CLAUDE_CONFIG_DIR; cd '/Users/x/proj'; claude '--resume' '${UUID}'; exec "$SHELL" -i`,
    );
    expect(calls[0]!.options.env).toEqual({});
  });

  it("adds --fork-session for a forked claude resume", async () => {
    const { manager, calls } = makeManager();
    await manager.openEmbedded(UUID, "/Users/x/proj", "", true);
    expect(shellLine(calls)).toContain(`claude '--resume' '${UUID}' '--fork-session'`);
  });

  it("launches opencode --session with a cd and no CLAUDE_CONFIG_DIR export", async () => {
    const { manager, calls } = makeManager();
    await manager.openEmbedded(SES, "/Users/x/proj", "", false);
    expect(calls).toHaveLength(1);
    expect(shellLine(calls)).toBe(
      `cd '/Users/x/proj'; opencode '--session' '${SES}'; exec "$SHELL" -i`,
    );
    expect(calls[0]!.options.env).toEqual({});
  });

  it("adds --fork for a forked opencode resume", async () => {
    const { manager, calls } = makeManager();
    await manager.openEmbedded(SES, "/Users/x/proj", "", true);
    expect(shellLine(calls)).toBe(
      `cd '/Users/x/proj'; opencode '--session' '${SES}' '--fork'; exec "$SHELL" -i`,
    );
  });

  it("launches the profile command that owns the session's config dir", async () => {
    const { manager, calls } = makeManager({
      "spexr.claude.launchProfiles": [
        { label: "Perso", command: "cld-perso", configDir: "~/.claude-perso", ownsConfigDir: true },
      ],
    });

    await manager.openEmbedded(UUID, "/Users/x/proj", "/Users/x/.claude-perso", false);

    // Unquoted, or zsh would not expand the alias; unset rather than exported,
    // because the alias sets CLAUDE_CONFIG_DIR itself and a value inherited from
    // the shell that started SPEXR must not survive into the session.
    expect(shellLine(calls)).toBe(
      `unset CLAUDE_CONFIG_DIR; cd '/Users/x/proj'; cld-perso '--resume' '${UUID}'; exec "$SHELL" -i`,
    );
    expect(calls[0]!.options.env).toEqual({});
  });

  it("leaves opencode alone: it has no Claude account to unset", async () => {
    const { manager, calls } = makeManager();
    await manager.openEmbedded(SES, "/Users/x/proj", "", false);
    expect(shellLine(calls)).not.toContain("CLAUDE_CONFIG_DIR");
  });

  it("still exports the config dir for a profile that does not set it", async () => {
    const { manager, calls } = makeManager({
      "spexr.claude.launchProfiles": [{ command: "cld", configDir: "~/.claude-work" }],
    });

    await manager.openEmbedded(UUID, "/Users/x/proj", "/Users/x/.claude-work", false);

    expect(shellLine(calls)).toBe(
      `export CLAUDE_CONFIG_DIR='/Users/x/.claude-work'; cd '/Users/x/proj'; cld '--resume' '${UUID}'; exec "$SHELL" -i`,
    );
    expect(calls[0]!.options.env).toEqual({ CLAUDE_CONFIG_DIR: "/Users/x/.claude-work" });
  });

  it("uses the profile for a new session too, not only for resumes", async () => {
    const { manager, calls } = makeManager({
      "spexr.claude.launchProfiles": [
        { command: "cld-perso", configDir: "~/.claude-perso", ownsConfigDir: true },
      ],
    });

    await manager.openNew("new-key", "claude", "/Users/x/proj", "/Users/x/.claude-perso");

    expect(shellLine(calls)).toBe(
      `unset CLAUDE_CONFIG_DIR; cd '/Users/x/proj'; cld-perso; exec "$SHELL" -i`,
    );
  });

  it("falls back to claude when no profile owns the config dir", async () => {
    const { manager, calls } = makeManager({
      "spexr.claude.launchProfiles": [
        { command: "cld-perso", configDir: "~/.claude-perso", ownsConfigDir: true },
      ],
    });

    await manager.openEmbedded(UUID, "/Users/x/proj", "/Users/x/.claude", false);

    expect(shellLine(calls)).toContain(`claude '--resume'`);
    expect(shellLine(calls)).not.toContain("cld-perso");
  });

  it("ignores a profile whose command carries shell syntax", async () => {
    const { manager, calls } = makeManager({
      "spexr.claude.launchProfiles": [
        { command: "cld; rm -rf /", configDir: "~/.claude-work", ownsConfigDir: true },
      ],
    });

    await manager.openEmbedded(UUID, "/Users/x/proj", "/Users/x/.claude-work", false);

    expect(shellLine(calls)).toBe(
      `export CLAUDE_CONFIG_DIR='/Users/x/.claude-work'; cd '/Users/x/proj'; claude '--resume' '${UUID}'; exec "$SHELL" -i`,
    );
  });

  it("keeps quoting a configured executable path, which may contain spaces", async () => {
    const { manager, calls } = makeManager({
      "spexr.claude.executablePath": "/opt/my claude/claude",
    });

    await manager.openEmbedded(UUID, "/Users/x/proj", "/Users/x/.claude", false);

    expect(shellLine(calls)).toContain(`'/opt/my claude/claude' '--resume'`);
  });

  it("reuses the running terminal instead of starting a second one", async () => {
    const { manager, calls } = makeManager();
    const first = await manager.openEmbedded(UUID, "/Users/x/proj", "", false);

    expect(await manager.openEmbedded(UUID, "/Users/x/proj", "", false)).toBe(first);
    expect(calls).toHaveLength(1);
  });

  it("returns undefined for an id no harness recognizes", async () => {
    const { manager, calls } = makeManager();
    await expect(
      manager.openEmbedded("not-an-id", "/Users/x/proj", "", false),
    ).resolves.toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("returns undefined when the project path is empty", async () => {
    const { manager, calls } = makeManager();
    await expect(manager.openEmbedded(SES, "", "", false)).resolves.toBeUndefined();
    expect(calls).toHaveLength(0);
  });
});

describe("SpexrDarkfactoryTerminalManager.live", () => {
  it("knows nothing about a session that was never opened", () => {
    const { manager } = makeManager();
    expect(manager.live(UUID)).toBeUndefined();
  });

  it("hands back the terminal opened for a session", async () => {
    const { manager } = makeManager();
    const term = await manager.openEmbedded(UUID, "/Users/x/proj", "", false);
    expect(manager.live(UUID)).toBe(term);
  });

  it("ignores a terminal that has been disposed", async () => {
    const { manager, terms } = makeManager();
    await manager.openEmbedded(UUID, "/Users/x/proj", "", false);
    terms[0]!.dispose();
    expect(manager.live(UUID)).toBeUndefined();
  });

  it("ignores a terminal left behind with no backend process", async () => {
    // The regression: after the frontend reconnects (standby, backend restart)
    // Theia re-attaches, finds no process and — because our terminals do not use
    // `kind: "user"` — leaves the widget alive with id -1. It kept rendering as
    // an interactive card that swallowed every keystroke.
    const { manager, terms } = makeManager();
    await manager.openEmbedded(UUID, "/Users/x/proj", "", false);
    terms[0]!.terminalId = -1;
    expect(manager.live(UUID)).toBeUndefined();
  });
});

describe("SpexrDarkfactoryTerminalManager eviction", () => {
  it("disposes the terminal as soon as a re-attach fails", async () => {
    const { manager, terms } = makeManager();
    await manager.openEmbedded(UUID, "/Users/x/proj", "", false);
    terms[0]!.failAttach();
    expect(terms[0]!.isDisposed).toBe(true);
    expect(manager.live(UUID)).toBeUndefined();
  });

  it("starts a fresh terminal for a session whose process is gone", async () => {
    const { manager, calls, terms } = makeManager();
    const first = await manager.openEmbedded(UUID, "/Users/x/proj", "", false);
    terms[0]!.failAttach();

    const second = await manager.openEmbedded(UUID, "/Users/x/proj", "", false);
    expect(calls).toHaveLength(2);
    expect(second).not.toBe(first);
    expect(manager.live(UUID)).toBe(second);
  });

  it("starts a fresh terminal under a launch key whose process is gone", async () => {
    const { manager, calls, terms } = makeManager();
    const first = await manager.openNew("launch-1", "claude", "/Users/x/proj", "");
    terms[0]!.terminalId = -1;

    const second = await manager.openNew("launch-1", "claude", "/Users/x/proj", "");
    expect(calls).toHaveLength(2);
    expect(second).not.toBe(first);
    expect(first).toBeDefined();
    expect(terms[0]!.isDisposed).toBe(true);
  });
});

describe("SpexrDarkfactoryTerminalManager across a window reload", () => {
  /** A manager whose terminal server reports `pids` for backend terminal ids. */
  function withServer(pids: Record<number, number>) {
    const made = makeManager();
    (made.manager as unknown as { shellServer: unknown }).shellServer = {
      getProcessId: async (id: number) => pids[id] ?? -1,
    };
    return made;
  }

  it("reports the terminal and process a card can be found again by", async () => {
    const { manager, terms } = withServer({});
    await manager.openEmbedded(UUID, "/Users/x/proj", "", false);
    terms[0]!.terminalId = 7;
    await Promise.resolve();
    expect(manager.terminalInfo(UUID)).toEqual({ terminalId: 7, processId: 4242 });
  });

  it("reattaches to the terminal a card showed before the reload", async () => {
    const { manager, terms } = withServer({ 7: 4242 });
    const term = await manager.reattach(UUID, { terminalId: 7, processId: 4242 }, "/Users/x/proj");
    expect(term).toBe(terms[0]);
    expect(terms[0]!.startedWith).toBe(7);
    expect(manager.live(UUID)).toBe(term);
  });

  it("disposes the widget without closing the backend when the attach itself fails (id -1)", async () => {
    const { manager, terms, closes } = withServer({ 7: 4242 });
    const service = (
      manager as unknown as {
        terminalService: { newTerminal: (o: Record<string, unknown>) => FakeTerminal };
      }
    ).terminalService;
    const make = service.newTerminal;
    service.newTerminal = (o) => {
      const t = make(o);
      t.start = async () => {
        t.terminalId = -1; // what attachTerminal leaves behind: the process is gone
        throw new Error("gone");
      };
      return t;
    };

    expect(
      await manager.reattach(UUID, { terminalId: 7, processId: 4242 }, "/Users/x/proj"),
    ).toBeUndefined();

    expect(terms[0]!.isDisposed).toBe(true);
    expect(closes).toEqual([]);
    expect(manager.live(UUID)).toBeUndefined();
    expect((manager as unknown as { widgets: Map<string, unknown> }).widgets.size).toBe(0);
  });

  it("disposes the widget without closing the backend when a later bookkeeping call rejects after a real attach", async () => {
    // The narrow case start() can still throw in: attachTerminal itself
    // succeeded and term.terminalId already holds the real, connected backend
    // id (the one the scheduler owns) when a later RPC round trip rejects.
    const { manager, terms, closes } = withServer({ 7: 4242 });
    const service = (
      manager as unknown as {
        terminalService: { newTerminal: (o: Record<string, unknown>) => FakeTerminal };
      }
    ).terminalService;
    const make = service.newTerminal;
    service.newTerminal = (o) => {
      const t = make(o);
      t.start = async () => {
        t.terminalId = 7; // the attach succeeded; this is the real backend id
        throw new Error("onAttachAttempted rejected");
      };
      return t;
    };

    expect(
      await manager.reattach(UUID, { terminalId: 7, processId: 4242 }, "/Users/x/proj"),
    ).toBeUndefined();

    expect(terms[0]!.isDisposed).toBe(true);
    expect(closes).toEqual([]); // must never reach the backend: this id is real
    expect(manager.live(UUID)).toBeUndefined();
    expect((manager as unknown as { widgets: Map<string, unknown> }).widgets.size).toBe(0);
  });

  it("leaves alone a terminal id that now belongs to another process", async () => {
    // After a backend restart ids start over: id 7 is somebody else's shell.
    const { manager, calls } = withServer({ 7: 999 });
    const term = await manager.reattach(UUID, { terminalId: 7, processId: 4242 }, "/Users/x/proj");
    expect(term).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("gives up on a terminal whose process is gone", async () => {
    const { manager, calls } = withServer({});
    expect(
      await manager.reattach(UUID, { terminalId: 7, processId: 4242 }, "/Users/x/proj"),
    ).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("carries the process id when a terminal moves to another key", async () => {
    const { manager, terms } = withServer({});
    await manager.openNew("launch-1", "claude", "/Users/x/proj", "");
    terms[0]!.terminalId = 3;
    await Promise.resolve();
    manager.rekey("launch-1", UUID);
    expect(manager.terminalInfo(UUID)).toEqual({ terminalId: 3, processId: 4242 });
  });
});

describe("SpexrDarkfactoryTerminalManager workspace trust", () => {
  it("starts no session in a workspace that is not trusted: a resume, a new session or a fork", async () => {
    const { manager, calls } = makeManager({}, false);
    expect(await manager.openEmbedded(UUID, "/Users/x/proj", "", false)).toBeUndefined();
    expect(await manager.openEmbedded(UUID, "/Users/x/proj", "", true)).toBeUndefined();
    expect(await manager.openNew("k", "claude", "/Users/x/proj", "")).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("re-attaches no terminal in a workspace that is not trusted, and does not even look for the process", async () => {
    const { manager, calls } = makeManager({}, false);
    let looked = false;
    (manager as unknown as { shellServer: unknown }).shellServer = {
      getProcessId: async () => ((looked = true), 4242),
    };
    expect(
      await manager.reattach("k", { terminalId: 7, processId: 4242 }, "/Users/x/proj"),
    ).toBeUndefined();
    expect(looked).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("starts as before in a trusted workspace", async () => {
    const { manager, calls } = makeManager({}, true);
    expect(await manager.openEmbedded(UUID, "/Users/x/proj", "", false)).toBeDefined();
    expect(calls).toHaveLength(1);
  });
});
