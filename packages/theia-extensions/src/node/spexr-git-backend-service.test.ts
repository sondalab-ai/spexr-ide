import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execSync } from "child_process";
import type { FSWatcher } from "node:fs";
import {
  SpexrGitBackendService,
  parseBlamePorcelain,
  normalizeRemoteUrl,
  parseIgnoredPaths,
  pickRemote,
  mapFileChange,
  dirIdentity,
  parseStashList,
} from "./spexr-git-backend-service.js";

describe("SpexrGitBackendService", () => {
  let tmpDir: string;
  let service: SpexrGitBackendService;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-git-test-"));
    // Pinned, not left to init.defaultBranch: the stash tests assert "On main: …",
    // and git's own default is still `master` (Apple's git ships `main`).
    execSync("git init --initial-branch=main", { cwd: tmpDir });
    execSync('git config user.email "test@test.com"', { cwd: tmpDir });
    execSync('git config user.name "Test"', { cwd: tmpDir });
    fs.writeFileSync(path.join(tmpDir, "README.md"), "init");
    execSync("git add README.md", { cwd: tmpDir });
    execSync('git commit -m "init"', { cwd: tmpDir });
    service = new SpexrGitBackendService();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("getStatus: returns clean state on fresh repo", async () => {
    const status = await service.getStatus(tmpDir);
    expect(status.isClean).toBe(true);
    expect(status.mergeInProgress).toBe(false);
    expect(status.files).toHaveLength(0);
    expect(typeof status.branch).toBe("string");
    expect(status.branch.length).toBeGreaterThan(0);
  });

  it("getStatus: detects untracked file", async () => {
    fs.writeFileSync(path.join(tmpDir, "new.txt"), "hello");
    const status = await service.getStatus(tmpDir);
    expect(status.isClean).toBe(false);
    const f = status.files.find((x) => x.path === "new.txt");
    expect(f).toBeDefined();
    expect(f!.unstagedState).toBe("?");
    expect(f!.stagedState).toBeUndefined();
  });

  it("getStatus: detects a real merge conflict as unmerged (U), end to end", async () => {
    // Both branches modify the same line of the same file — a classic "both
    // modified" (UU) conflict. This exercises simple-git's real status
    // parsing, not just mapFileChange in isolation: simple-git routes
    // conflicted entries into status.conflicted, and this asserts that its
    // index/working_dir chars still arrive at getStatus as "U"/"U".
    fs.writeFileSync(path.join(tmpDir, "f.txt"), "line one\n");
    execSync("git add f.txt && git commit -m base", { cwd: tmpDir });

    execSync("git checkout -b branchA", { cwd: tmpDir });
    fs.writeFileSync(path.join(tmpDir, "f.txt"), "line one from A\n");
    execSync('git commit -am "A: modify"', { cwd: tmpDir });

    execSync("git checkout -", { cwd: tmpDir });
    fs.writeFileSync(path.join(tmpDir, "f.txt"), "line one from main\n");
    execSync('git commit -am "main: modify"', { cwd: tmpDir });

    try {
      execSync("git merge branchA", { cwd: tmpDir, stdio: "ignore" });
    } catch {
      // Merge conflict — expected; git exits non-zero.
    }

    const status = await service.getStatus(tmpDir);
    const f = status.files.find((x) => x.path === "f.txt");
    expect(f?.unstagedState).toBe("U");
    expect(f?.stagedState).toBeUndefined();
  });

  it("getIgnoredPaths: returns ignored files and collapses ignored dirs", async () => {
    fs.writeFileSync(path.join(tmpDir, ".gitignore"), "dist/\n*.log\n");
    fs.mkdirSync(path.join(tmpDir, "dist"));
    fs.writeFileSync(path.join(tmpDir, "dist", "bundle.js"), "x");
    fs.writeFileSync(path.join(tmpDir, "debug.log"), "x");
    fs.writeFileSync(path.join(tmpDir, "keep.ts"), "x");

    const ignored = await service.getIgnoredPaths(tmpDir);
    expect(ignored).toContain("dist/"); // whole dir collapsed to one entry
    expect(ignored).toContain("debug.log");
    expect(ignored).not.toContain("keep.ts");
    expect(ignored).not.toContain("dist/bundle.js"); // covered by dist/
  });

  it("getStatus and getIgnoredPaths leave the git dir untouched", async () => {
    // A plain `git status` takes .git/index.lock to write back refreshed stat
    // info, even with nothing changed. The git-dir watcher saw that as a
    // repository change and refreshed again: a loop that never went idle.
    const gitDir = path.join(tmpDir, ".git");
    fs.writeFileSync(path.join(tmpDir, "README.md"), "edit");
    const before = fs.statSync(gitDir, { bigint: true }).mtimeNs;
    for (let i = 0; i < 3; i++) {
      await service.getStatus(tmpDir);
      await service.getIgnoredPaths(tmpDir);
    }
    expect(fs.statSync(gitDir, { bigint: true }).mtimeNs).toBe(before);
  });

  it("getStatus: an inherited EDITOR, PAGER or GIT_SSH_COMMAND does not fail the call", async () => {
    vi.stubEnv("EDITOR", "vim");
    vi.stubEnv("PAGER", "less");
    vi.stubEnv("GIT_SSH_COMMAND", "ssh");
    try {
      const status = await new SpexrGitBackendService().getStatus(tmpDir);
      expect(status.isClean).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("getStatus: config inherited through GIT_CONFIG_COUNT does not fail the call", async () => {
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "credential.helper");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "osxkeychain");
    try {
      const status = await new SpexrGitBackendService().getStatus(tmpDir);
      expect(status.isClean).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("backgroundFetch: moves the remote-tracking branch", async () => {
    const remote = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-remote-"));
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-other-"));
    try {
      execSync(`git clone -q --bare "${tmpDir}" "${remote}"`);
      execSync(`git remote add origin "${remote}"`, { cwd: tmpDir });
      execSync("git fetch -q origin", { cwd: tmpDir });
      execSync(`git clone -q "${remote}" "${other}"`);
      execSync("git -c user.email=t@t -c user.name=T commit -q --allow-empty -m ahead", {
        cwd: other,
      });
      execSync("git push -q origin HEAD", { cwd: other });
      const pushed = execSync("git rev-parse HEAD", { cwd: other }).toString().trim();
      const branch = execSync("git branch --show-current", { cwd: tmpDir }).toString().trim();

      await service.backgroundFetch(tmpDir);

      const tracking = execSync(`git rev-parse origin/${branch}`, { cwd: tmpDir })
        .toString()
        .trim();
      expect(tracking).toBe(pushed);
    } finally {
      fs.rmSync(remote, { recursive: true, force: true });
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it("getIgnoredPaths: returns [] outside a git repo", async () => {
    const nonRepo = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-nonrepo-"));
    try {
      expect(await service.getIgnoredPaths(nonRepo)).toEqual([]);
    } finally {
      fs.rmSync(nonRepo, { recursive: true, force: true });
    }
  });

  it("stage: moves untracked file to staged (A)", async () => {
    fs.writeFileSync(path.join(tmpDir, "new.txt"), "hello");
    await service.stage(tmpDir, ["new.txt"]);
    const status = await service.getStatus(tmpDir);
    const f = status.files.find((x) => x.path === "new.txt");
    expect(f?.stagedState).toBe("A");
  });

  it("unstage: reverts staged new file back to untracked", async () => {
    fs.writeFileSync(path.join(tmpDir, "new.txt"), "hello");
    await service.stage(tmpDir, ["new.txt"]);
    await service.unstage(tmpDir, ["new.txt"]);
    const status = await service.getStatus(tmpDir);
    const f = status.files.find((x) => x.path === "new.txt");
    expect(f?.stagedState).toBeUndefined();
    expect(f?.unstagedState).toBe("?");
  });

  it("unstage: an empty path list is a no-op, not a full index reset", async () => {
    // git reset HEAD -- (no paths) exits 0 and empties the WHOLE index,
    // unlike `git add` with no paths, which is a no-op. stage/unstage must
    // stay symmetric.
    fs.writeFileSync(path.join(tmpDir, "new.txt"), "hello");
    await service.stage(tmpDir, ["new.txt"]);
    await service.unstage(tmpDir, []);
    const status = await service.getStatus(tmpDir);
    const f = status.files.find((x) => x.path === "new.txt");
    expect(f?.stagedState).toBe("A");
  });

  it("discard: restores a tracked modified file", async () => {
    fs.writeFileSync(path.join(tmpDir, "README.md"), "changed");
    await service.discard(tmpDir, ["README.md"]);
    expect(fs.readFileSync(path.join(tmpDir, "README.md"), "utf8")).toBe("init");
  });

  it("discard: deletes an untracked file", async () => {
    fs.writeFileSync(path.join(tmpDir, "junk.txt"), "x");
    await service.discard(tmpDir, ["junk.txt"]);
    expect(fs.existsSync(path.join(tmpDir, "junk.txt"))).toBe(false);
  });

  it("discard: handles a mixed list in one call", async () => {
    fs.writeFileSync(path.join(tmpDir, "README.md"), "changed");
    fs.writeFileSync(path.join(tmpDir, "junk.txt"), "x");
    await service.discard(tmpDir, ["README.md", "junk.txt"]);
    expect(fs.readFileSync(path.join(tmpDir, "README.md"), "utf8")).toBe("init");
    expect(fs.existsSync(path.join(tmpDir, "junk.txt"))).toBe(false);
  });

  it("discard: ignores paths that are already clean", async () => {
    await expect(service.discard(tmpDir, ["README.md"])).resolves.toBeUndefined();
  });

  it("discard: reverts to staged content, not HEAD, when both differ", async () => {
    fs.writeFileSync(path.join(tmpDir, "README.md"), "staged");
    await service.stage(tmpDir, ["README.md"]);
    fs.writeFileSync(path.join(tmpDir, "README.md"), "unstaged");

    await service.discard(tmpDir, ["README.md"]);

    expect(fs.readFileSync(path.join(tmpDir, "README.md"), "utf8")).toBe("staged");
    const status = await service.getStatus(tmpDir);
    const f = status.files.find((x) => x.path === "README.md");
    expect(f?.stagedState).toBe("M");
  });

  it("commit: staged file produces clean status", async () => {
    fs.writeFileSync(path.join(tmpDir, "new.txt"), "hello");
    await service.stage(tmpDir, ["new.txt"]);
    await service.commit(tmpDir, "test commit");
    const status = await service.getStatus(tmpDir);
    expect(status.isClean).toBe(true);
  });

  it("getLog: returns at least the initial commit", async () => {
    const log = await service.getLog(tmpDir, 5);
    expect(log.length).toBeGreaterThanOrEqual(1);
    expect(log[0].message).toBe("init");
    expect(log[0].hash).toHaveLength(7);
  });

  it("getBranches: returns current branch", async () => {
    const branches = await service.getBranches(tmpDir);
    const current = branches.find((b) => b.isCurrent);
    expect(current).toBeDefined();
    expect(current!.isRemote).toBe(false);
  });

  describe("stash", () => {
    it("stashPush: sets the working tree aside, untracked files included", async () => {
      fs.writeFileSync(path.join(tmpDir, "README.md"), "changed");
      fs.writeFileSync(path.join(tmpDir, "untracked.txt"), "new");
      expect(await service.stashPush(tmpDir, "my detour")).toBe(true);
      expect((await service.getStatus(tmpDir)).isClean).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, "untracked.txt"))).toBe(false);
    });

    it("stashPush: reports a clean tree instead of git's silent success", async () => {
      expect(await service.stashPush(tmpDir)).toBe(false);
    });

    it("stashList: newest first, named entries keeping their message", async () => {
      fs.writeFileSync(path.join(tmpDir, "README.md"), "one");
      await service.stashPush(tmpDir, "first");
      fs.writeFileSync(path.join(tmpDir, "README.md"), "two");
      await service.stashPush(tmpDir, "second");
      const list = await service.stashList(tmpDir);
      expect(list).toHaveLength(2);
      expect(list[0]).toEqual({ index: 0, message: "On main: second" });
      expect(list[1]).toEqual({ index: 1, message: "On main: first" });
    });

    it("stashPop: restores the chosen entry and drops it", async () => {
      fs.writeFileSync(path.join(tmpDir, "README.md"), "one");
      await service.stashPush(tmpDir, "first");
      fs.writeFileSync(path.join(tmpDir, "README.md"), "two");
      await service.stashPush(tmpDir, "second");
      await service.stashPop(tmpDir, 1);
      expect(fs.readFileSync(path.join(tmpDir, "README.md"), "utf8")).toBe("one");
      const list = await service.stashList(tmpDir);
      expect(list.map((e) => e.message)).toEqual(["On main: second"]);
    });

    it("stashPop: refuses an index that is not a stash position", async () => {
      await expect(service.stashPop(tmpDir, -1)).rejects.toThrow(/invalid stash index/i);
      await expect(service.stashPop(tmpDir, 1.5)).rejects.toThrow(/invalid stash index/i);
    });
  });

  describe("undoLastCommit and amendCommit", () => {
    /** A second commit, so there is history to undo onto. */
    function commitSecond(): void {
      fs.writeFileSync(path.join(tmpDir, "second.txt"), "two");
      execSync("git add second.txt", { cwd: tmpDir });
      execSync('git commit -m "second"', { cwd: tmpDir });
    }

    it("undoLastCommit: drops the commit and leaves its changes staged", async () => {
      commitSecond();
      await service.undoLastCommit(tmpDir);
      expect(execSync("git log --oneline", { cwd: tmpDir }).toString()).not.toContain("second");
      const status = await service.getStatus(tmpDir);
      expect(status.files.find((f) => f.path === "second.txt")?.stagedState).toBe("A");
    });

    it("undoLastCommit: refuses the repository's first commit, which has no parent", async () => {
      await expect(service.undoLastCommit(tmpDir)).rejects.toThrow(/first/i);
    });

    it("amendCommit: replaces the message when given one", async () => {
      await service.amendCommit(tmpDir, "init, restated");
      expect(execSync("git log -1 --pretty=%s", { cwd: tmpDir }).toString().trim()).toBe(
        "init, restated",
      );
    });

    it("amendCommit: folds staged changes in and keeps the message when given none", async () => {
      fs.writeFileSync(path.join(tmpDir, "extra.txt"), "more");
      await service.stage(tmpDir, ["extra.txt"]);
      await service.amendCommit(tmpDir);
      expect(execSync("git log -1 --pretty=%s", { cwd: tmpDir }).toString().trim()).toBe("init");
      expect(execSync("git show --name-only --pretty=", { cwd: tmpDir }).toString()).toContain(
        "extra.txt",
      );
      expect((await service.getStatus(tmpDir)).isClean).toBe(true);
    });
  });

  describe("generateCommitMessage", () => {
    const generator = (reply: string | null, available = true) => {
      const prompts: string[] = [];
      return {
        prompts,
        fake: {
          generate: async (): Promise<string | null> => null,
          summarize: async (prompt: string): Promise<string | null> => {
            prompts.push(prompt);
            return reply;
          },
          isAvailable: () => available,
        },
      };
    };

    const stage = (relPath: string, content = "x"): void => {
      const abs = path.join(tmpDir, relPath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
      execSync(`git add ${relPath}`, { cwd: tmpDir });
    };

    it("composes the prefix from the paths and takes only the clause from the model", async () => {
      const gen = generator("Add the thing helper.");
      const svc = new SpexrGitBackendService({ generator: gen.fake });
      stage("src/app/thing.ts");
      expect(await svc.generateCommitMessage(tmpDir)).toBe("feat(app): add the thing helper");
    });

    it("prompts the model with the staged paths and declarations, never the file body", async () => {
      const gen = generator("tidy the helper");
      const svc = new SpexrGitBackendService({ generator: gen.fake });
      stage(
        "src/app/thing.ts",
        "export function shinyHelper(): void {\n  const secretBody = 1;\n}\n",
      );
      await svc.generateCommitMessage(tmpDir);
      expect(gen.prompts[0]).toContain("src/app/thing.ts");
      expect(gen.prompts[0]).toContain("shinyHelper");
      expect(gen.prompts[0]).not.toContain("secretBody");
    });

    it("returns nothing, and asks the model nothing, when the index is empty", async () => {
      const gen = generator("should never be asked");
      const svc = new SpexrGitBackendService({ generator: gen.fake });
      fs.writeFileSync(path.join(tmpDir, "unstaged.txt"), "hello");
      expect(await svc.generateCommitMessage(tmpDir)).toBeNull();
      expect(gen.prompts).toHaveLength(0);
    });

    it("returns nothing when the model is unavailable", async () => {
      const gen = generator("ignored", false);
      const svc = new SpexrGitBackendService({ generator: gen.fake });
      stage("src/app/thing.ts");
      expect(await svc.generateCommitMessage(tmpDir)).toBeNull();
      expect(gen.prompts).toHaveLength(0);
    });

    it("returns nothing when the reply holds no usable subject", async () => {
      const gen = generator("**Subject:**");
      const svc = new SpexrGitBackendService({ generator: gen.fake });
      stage("src/app/thing.ts");
      expect(await svc.generateCommitMessage(tmpDir)).toBeNull();
    });

    it("returns nothing when no model is wired at all", async () => {
      stage("src/app/thing.ts");
      expect(await service.generateCommitMessage(tmpDir)).toBeNull();
    });
  });

  describe("pickRemote", () => {
    it("prefers origin", () => expect(pickRemote(["upstream", "origin"])).toBe("origin"));
    it("takes the sole remote when there is no origin", () =>
      expect(pickRemote(["fork"])).toBe("fork"));
    it("throws, naming candidates, when ambiguous", () => {
      expect(() => pickRemote(["a", "b"])).toThrow(/a, b/);
    });
    it("throws when there are none", () => expect(() => pickRemote([])).toThrow(/no remote/i));
  });

  it("push: sets upstream on a branch that has none", async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-git-bare-"));
    execSync("git init --bare", { cwd: bare });
    execSync(`git remote add origin ${bare}`, { cwd: tmpDir });
    execSync("git checkout -b feature", { cwd: tmpDir });

    await service.push(tmpDir); // must not throw despite no upstream

    const status = await service.getStatus(tmpDir);
    expect(status.upstream).toBe("origin/feature");
    fs.rmSync(bare, { recursive: true, force: true });
  });

  it("getBranches: reports the upstream of a tracking branch", async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-git-bare2-"));
    execSync("git init --bare", { cwd: bare });
    execSync(`git remote add origin ${bare}`, { cwd: tmpDir });
    execSync("git push -u origin HEAD", { cwd: tmpDir });

    const branches = await service.getBranches(tmpDir);
    const current = branches.find((b) => b.isCurrent);
    expect(current?.upstream).toMatch(/^origin\//);
    fs.rmSync(bare, { recursive: true, force: true });
  });

  it("getBranches: does not mistake a bracketed commit subject for an upstream", async () => {
    execSync("git checkout -b jira", { cwd: tmpDir });
    execSync('git commit --allow-empty -m "[JIRA-123] fix the thing"', { cwd: tmpDir });

    const branches = await service.getBranches(tmpDir);
    const current = branches.find((b) => b.isCurrent);
    expect(current?.upstream).toBeUndefined();
  });

  it("createBranch + checkout: switches to new branch", async () => {
    await service.createBranch(tmpDir, "feature/test", true);
    const status = await service.getStatus(tmpDir);
    expect(status.branch).toBe("feature/test");
  });

  it("getBlame: maps committed lines to their commit", async () => {
    fs.writeFileSync(path.join(tmpDir, "code.txt"), "line one\nline two\n");
    execSync("git add code.txt", { cwd: tmpDir });
    execSync('git commit -m "add code"', { cwd: tmpDir });

    const blame = await service.getBlame(tmpDir, "code.txt");
    expect(blame.lines).toHaveLength(2);
    expect(blame.lines[0].line).toBe(1);
    expect(blame.lines[1].line).toBe(2);

    const commit = blame.commits[blame.lines[0].hash];
    expect(commit).toBeDefined();
    expect(commit.author).toBe("Test");
    expect(commit.authorMail).toBe("test@test.com");
    expect(commit.summary).toBe("add code");
    expect(commit.authorTime).toBeGreaterThan(0);
    // Both lines share the same commit.
    expect(blame.lines[1].hash).toBe(blame.lines[0].hash);
  });

  it("getBlame: marks uncommitted working-tree lines with the all-zero hash", async () => {
    fs.writeFileSync(path.join(tmpDir, "wip.txt"), "committed\n");
    execSync("git add wip.txt", { cwd: tmpDir });
    execSync('git commit -m "base"', { cwd: tmpDir });
    fs.writeFileSync(path.join(tmpDir, "wip.txt"), "committed\nuncommitted\n");

    const blame = await service.getBlame(tmpDir, "wip.txt");
    expect(blame.lines).toHaveLength(2);
    expect(blame.lines[1].hash).toMatch(/^0{40}$/);
  });

  it("getBlame: rejects path traversal", async () => {
    await expect(service.getBlame(tmpDir, "../etc/passwd")).rejects.toThrow();
  });

  it("getRemoteUrl: returns undefined without a remote", async () => {
    expect(await service.getRemoteUrl(tmpDir)).toBeUndefined();
  });

  it("getRemoteUrl: normalizes the origin remote", async () => {
    execSync("git remote add origin git@github.com:foo/bar.git", { cwd: tmpDir });
    expect(await service.getRemoteUrl(tmpDir)).toBe("https://github.com/foo/bar");
  });

  it("getUserName: reads the repository's user.name", async () => {
    expect(await service.getUserName(tmpDir)).toBe("Test");
  });

  /** Run `body` with git's global config at a file of `home`, and no system config. */
  async function withGlobalConfig(
    body: (home: string, config: string) => Promise<void>,
  ): Promise<void> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-git-global-"));
    const config = path.join(home, "gitconfig");
    const saved = {
      global: process.env.GIT_CONFIG_GLOBAL,
      noSystem: process.env.GIT_CONFIG_NOSYSTEM,
    };
    process.env.GIT_CONFIG_GLOBAL = config;
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    try {
      await body(home, config);
    } finally {
      for (const [key, value] of [
        ["GIT_CONFIG_GLOBAL", saved.global],
        ["GIT_CONFIG_NOSYSTEM", saved.noSystem],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fs.rmSync(home, { recursive: true, force: true });
    }
  }

  it("getUserName: outside a repository reads the global user.name, and is undefined when none is set", async () => {
    await withGlobalConfig(async (home, config) => {
      fs.writeFileSync(config, "[user]\n\tname = Global Name\n");
      expect(await service.getUserName(home)).toBe("Global Name");
      expect(await service.getUserName(path.join(home, "missing"))).toBe("Global Name");
      fs.writeFileSync(config, "");
      expect(await new SpexrGitBackendService().getUserName(home)).toBeUndefined();
    });
  });

  it("getUserName: a file given as the root reads the global config, not the file's folder", async () => {
    await withGlobalConfig(async (home, config) => {
      fs.writeFileSync(config, "[user]\n\tname = Global Name\n");
      // The file sits in the repository, whose own user.name is "Test".
      expect(await service.getUserName(path.join(tmpDir, "README.md"))).toBe("Global Name");
    });
  });

  it("getUserName: is undefined when git fails", async () => {
    await withGlobalConfig(async (home, config) => {
      fs.writeFileSync(config, "[user\n\tname = broken\n");
      expect(await service.getUserName(home)).toBeUndefined();
    });
  });

  // A FIFO as the global config: git opens it and waits for a writer that never comes.
  it("getUserName: gives up on a git that hangs, after its timeout", async () => {
    await withGlobalConfig(async (home, config) => {
      execSync(`mkfifo "${config}"`);
      const quick = new SpexrGitBackendService({ userNameTimeoutMs: 300 });
      const started = Date.now();
      expect(await quick.getUserName(home)).toBeUndefined();
      expect(Date.now() - started).toBeLessThan(5_000);
    });
  });

  it("git(): returns the same instance for one root and serializes it", () => {
    const svc = service as unknown as { git(root: string): unknown };
    const a = svc.git(tmpDir);
    const b = svc.git(tmpDir);
    expect(a).toBe(b);
  });

  it("git(): distinct instances for distinct roots", () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-git-other-"));
    execSync("git init", { cwd: other });
    const svc = service as unknown as { git(root: string): unknown };
    expect(svc.git(tmpDir)).not.toBe(svc.git(other));
    fs.rmSync(other, { recursive: true, force: true });
  });

  it("resolveGitDir: returns the .git directory of a normal repo", async () => {
    const dir = await service.resolveGitDir(tmpDir);
    expect(dir).toBeDefined();
    expect(fs.existsSync(path.join(dir!, "HEAD"))).toBe(true);
  });

  it("resolveGitDir: follows the gitdir pointer of a linked worktree", async () => {
    const wt = path.join(os.tmpdir(), `spexr-wt-${Date.now()}`);
    execSync(`git worktree add -b wt-branch ${wt}`, { cwd: tmpDir });
    try {
      // In a linked worktree `.git` is a FILE containing "gitdir: <path>".
      expect(fs.statSync(path.join(wt, ".git")).isFile()).toBe(true);

      const dir = await service.resolveGitDir(wt);
      expect(dir).toBeDefined();
      expect(fs.existsSync(path.join(dir!, "HEAD"))).toBe(true);
    } finally {
      execSync(`git worktree remove --force ${wt}`, { cwd: tmpDir });
    }
  });

  it("resolveGitDir: returns undefined outside a repository", async () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-plain-"));
    expect(await service.resolveGitDir(plain)).toBeUndefined();
    fs.rmSync(plain, { recursive: true, force: true });
  });

  it("resolveToplevel: returns the root itself when it is the top level", async () => {
    expect(await service.resolveToplevel(tmpDir)).toBe(tmpDir);
  });

  it("resolveToplevel: maps a nested folder onto the repository top level", async () => {
    // The multi-root regression: a workspace folder opened INSIDE a repository
    // must resolve to the top level, because `git status` reports its paths
    // relative to that and not to the folder.
    const nested = path.join(tmpDir, "packages", "child");
    fs.mkdirSync(nested, { recursive: true });
    expect(await service.resolveToplevel(nested)).toBe(tmpDir);
  });

  it("resolveToplevel: answers on the logical path, not the symlink-resolved one", async () => {
    // macOS hands out /var/folders/... temp dirs that are really
    // /private/var/folders/...; `rev-parse --show-toplevel` would return the
    // latter, and a top level the frontend cannot match against its own
    // workspace-folder paths decorates nothing.
    const real = fs.realpathSync(tmpDir);
    if (real === tmpDir) return; // no symlink on this platform — nothing to assert
    expect(await service.resolveToplevel(tmpDir)).toBe(tmpDir);
    expect(await service.resolveToplevel(real)).toBe(real);
  });

  it("resolveToplevel: returns undefined outside a repository", async () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-toplevel-"));
    expect(await service.resolveToplevel(plain)).toBeUndefined();
    fs.rmSync(plain, { recursive: true, force: true });
  });
});

describe("normalizeRemoteUrl", () => {
  it.each([
    ["git@github.com:foo/bar.git", "https://github.com/foo/bar"],
    ["https://github.com/foo/bar.git", "https://github.com/foo/bar"],
    ["https://gitlab.com/group/sub/repo.git", "https://gitlab.com/group/sub/repo"],
    ["ssh://git@github.com/foo/bar.git", "https://github.com/foo/bar"],
    ["git://github.com/foo/bar.git", "https://github.com/foo/bar"],
    ["https://github.com/foo/bar/", "https://github.com/foo/bar"],
  ])("normalizes %s", (input, expected) => {
    expect(normalizeRemoteUrl(input)).toBe(expected);
  });

  it("returns undefined for empty or non-http input", () => {
    expect(normalizeRemoteUrl("")).toBeUndefined();
    expect(normalizeRemoteUrl("file:///local/path")).toBeUndefined();
  });
});

describe("parseIgnoredPaths", () => {
  it("splits NUL-separated paths and drops empties", () => {
    expect(parseIgnoredPaths("dist/\0debug.log\0node_modules/\0")).toEqual([
      "dist/",
      "debug.log",
      "node_modules/",
    ]);
  });
  it("returns [] for empty output", () => {
    expect(parseIgnoredPaths("")).toEqual([]);
    expect(parseIgnoredPaths("\0")).toEqual([]);
  });
});

describe("parseStashList", () => {
  it("numbers the entries by position, which is the n of stash@{n}", () => {
    expect(parseStashList("On main: second\nWIP on main: 1a2b3c init\n")).toEqual([
      { index: 0, message: "On main: second" },
      { index: 1, message: "WIP on main: 1a2b3c init" },
    ]);
  });

  it("is empty for an empty stack", () => {
    expect(parseStashList("")).toEqual([]);
    expect(parseStashList("\n\n")).toEqual([]);
  });
});

describe("parseBlamePorcelain", () => {
  it("deduplicates commits and parses fields", () => {
    const raw = [
      "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0 1 1 2",
      "author Jane Doe",
      "author-mail <jane@example.com>",
      "author-time 1700000000",
      "author-tz +0000",
      "summary first commit",
      "filename code.txt",
      "\tline one",
      "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0 2 2",
      "author Jane Doe",
      "author-mail <jane@example.com>",
      "author-time 1700000000",
      "author-tz +0000",
      "summary first commit",
      "filename code.txt",
      "\tline two",
      "",
    ].join("\n");

    const result = parseBlamePorcelain(raw);
    expect(result.lines).toEqual([
      { line: 1, hash: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0" },
      { line: 2, hash: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0" },
    ]);
    expect(Object.keys(result.commits)).toHaveLength(1);
    const commit = result.commits["a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0"];
    expect(commit.author).toBe("Jane Doe");
    expect(commit.authorMail).toBe("jane@example.com");
    expect(commit.authorTime).toBe(1700000000);
    expect(commit.summary).toBe("first commit");
  });
});

describe("SpexrGitBackendService — virgin repo (no commits)", () => {
  let tmpDir: string;
  let service: SpexrGitBackendService;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-git-virgin-"));
    execSync("git init", { cwd: tmpDir });
    execSync('git config user.email "test@test.com"', { cwd: tmpDir });
    execSync('git config user.name "Test"', { cwd: tmpDir });
    service = new SpexrGitBackendService();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("amendCommit: refuses when there is no commit to amend", async () => {
    await expect(service.amendCommit(tmpDir, "nope")).rejects.toThrow(/no commit to amend/i);
  });

  it("unstage: works on repo without HEAD (no commits yet)", async () => {
    fs.writeFileSync(path.join(tmpDir, "new.txt"), "hello");
    await service.stage(tmpDir, ["new.txt"]);
    await expect(service.unstage(tmpDir, ["new.txt"])).resolves.not.toThrow();
    const status = await service.getStatus(tmpDir);
    const f = status.files.find((x) => x.path === "new.txt");
    expect(f?.stagedState).toBeUndefined();
    expect(f?.unstagedState).toBe("?");
  });
});

/** Minimal FSWatcher stand-in; `onError` receives the handler the service registers. */
function fakeWatcher(onError?: (handler: () => void) => void): FSWatcher {
  const w = {
    close: () => {},
    on: (event: string, handler: () => void) => {
      if (event === "error") onError?.(handler);
      return w;
    },
  };
  return w as unknown as FSWatcher;
}

describe("SpexrGitBackendService — repository watcher", () => {
  let tmpDir: string;
  let watched: { dir: string; recursive: boolean }[];
  let fire: (() => void)[];
  let failWatch: (() => void)[];
  let service: SpexrGitBackendService;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-git-watch-"));
    execSync("git init", { cwd: tmpDir });
    watched = [];
    fire = [];
    failWatch = [];
    service = new SpexrGitBackendService({
      watchDir: (dir, recursive, onChange) => {
        watched.push({ dir, recursive });
        fire.push(onChange);
        return fakeWatcher((handler) => failWatch.push(handler));
      },
    });
  });

  afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  it("arms watchers on the resolved git dir after setClient", async () => {
    service.setClient({ onRepositoryChanged: () => {} });
    await service.getStatus(tmpDir); // first call binds the root
    await vi.waitFor(() => expect(watched.length).toBeGreaterThan(0));

    const dirs = watched.map((w) => path.basename(w.dir));
    expect(dirs).toContain(".git");
    expect(watched.some((w) => w.dir.endsWith(path.join(".git", "refs")) && w.recursive)).toBe(
      true,
    );
  });

  it("debounces a burst of changes into one notification", async () => {
    let calls = 0;
    service.setClient({
      onRepositoryChanged: () => {
        calls += 1;
      },
    });
    await service.getStatus(tmpDir);
    await vi.waitFor(() => expect(fire.length).toBeGreaterThan(0));

    fire[0]!();
    fire[0]!();
    fire[0]!();
    expect(calls).toBe(0); // nothing yet — debounced
    await new Promise((r) => setTimeout(r, 250));
    expect(calls).toBe(1); // exactly one, not three
  });

  it("names the repository that changed, debouncing each on its own", async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-git-other-"));
    try {
      execSync("git init -q", { cwd: other });
      const roots: string[] = [];
      service.setClient({ onRepositoryChanged: (root) => roots.push(root) });
      await service.getStatus(tmpDir);
      await vi.waitFor(() => expect(fire.length).toBeGreaterThan(0));
      const firstRepoWatchers = fire.length;
      await service.getStatus(other);
      await vi.waitFor(() => expect(fire.length).toBeGreaterThan(firstRepoWatchers));

      fire[0]!();
      fire[firstRepoWatchers]!();
      await new Promise((r) => setTimeout(r, 250));
      // A shared debounce kept only the last repository of a burst.
      expect(roots.sort()).toEqual([tmpDir, other].sort());
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it("does not throw when the watch target cannot be watched", async () => {
    const failing = new SpexrGitBackendService({
      watchDir: () => {
        throw new Error("EPERM");
      },
    });
    failing.setClient({ onRepositoryChanged: () => {} });
    await expect(failing.getStatus(tmpDir)).resolves.toBeDefined();
  });

  it("does not stack another watcher on a second getStatus for the same root", async () => {
    service.setClient({ onRepositoryChanged: () => {} });
    await service.getStatus(tmpDir);
    await vi.waitFor(() => expect(watched.length).toBeGreaterThan(0));
    const countAfterFirst = watched.length;

    await service.getStatus(tmpDir);
    expect(watched.length).toBe(countAfterFirst);
  });

  it("retries arming on the next getStatus after every watch attempt failed, instead of muting the root forever", async () => {
    let shouldFail = true;
    const flaky = new SpexrGitBackendService({
      watchDir: (dir, recursive, onChange) => {
        if (shouldFail) throw new Error("EPERM");
        watched.push({ dir, recursive });
        fire.push(onChange);
        return fakeWatcher();
      },
    });
    flaky.setClient({ onRepositoryChanged: () => {} });
    await flaky.getStatus(tmpDir); // both watch attempts throw → root must stay unarmed
    expect(watched.length).toBe(0);

    shouldFail = false;
    await flaky.getStatus(tmpDir); // permissions recovered → arming must be retried, not skipped
    await vi.waitFor(() => expect(watched.length).toBeGreaterThan(0));
  });

  it("re-arms after the git directory is deleted and recreated", async () => {
    service.setClient({ onRepositoryChanged: () => {} });
    await service.getStatus(tmpDir);
    await vi.waitFor(() => expect(watched.length).toBeGreaterThan(0));
    const countAfterFirst = watched.length;

    // Deleting `.git` fires the watcher, so the panel refreshes while the
    // directory is still gone: that call is what disarms the root. Splitting
    // the two steps also keeps the test off inode-allocation behaviour, which
    // differs per filesystem.
    fs.rmSync(path.join(tmpDir, ".git"), { recursive: true, force: true });
    await expect(service.getStatus(tmpDir)).rejects.toThrow();
    expect(watched.length).toBe(countAfterFirst); // nothing to arm yet

    execSync("git init", { cwd: tmpDir });
    await service.getStatus(tmpDir);
    expect(watched.length).toBeGreaterThan(countAfterFirst);
  });

  it("re-arms after a watcher reports an error", async () => {
    service.setClient({ onRepositoryChanged: () => {} });
    await service.getStatus(tmpDir);
    await vi.waitFor(() => expect(failWatch.length).toBeGreaterThan(0));
    const countAfterFirst = watched.length;

    failWatch[0]!(); // the watcher died after being established

    await service.getStatus(tmpDir);
    expect(watched.length).toBeGreaterThan(countAfterFirst);
  });

  it("arms a directory that becomes a repository after the first probe", async () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-git-init-"));
    try {
      service.setClient({ onRepositoryChanged: () => {} });
      await expect(service.getStatus(plain)).rejects.toThrow();
      expect(watched.length).toBe(0);

      execSync("git init", { cwd: plain });

      await service.getStatus(plain);
      await vi.waitFor(() => expect(watched.length).toBeGreaterThan(0));
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
    }
  });

  it("watches refs under the common dir, not the worktree's own empty one", async () => {
    execSync('git config user.email "t@t.t"', { cwd: tmpDir });
    execSync('git config user.name "T"', { cwd: tmpDir });
    fs.writeFileSync(path.join(tmpDir, "a.txt"), "x");
    execSync("git add a.txt && git commit -m init", { cwd: tmpDir });
    const wt = path.join(os.tmpdir(), `spexr-wt-watch-${Date.now()}`);
    execSync(`git worktree add -b wt-watch ${wt}`, { cwd: tmpDir });

    try {
      service.setClient({ onRepositoryChanged: () => {} });
      await service.getStatus(wt);
      await vi.waitFor(() => expect(watched.length).toBeGreaterThan(0));

      const refsWatch = watched.find((w) => w.dir.endsWith(`${path.sep}refs`));
      expect(refsWatch).toBeDefined();
      // The common dir's refs, which actually holds heads/ — not the worktree's.
      expect(fs.existsSync(path.join(refsWatch!.dir, "heads"))).toBe(true);
    } finally {
      execSync(`git worktree remove --force ${wt}`, { cwd: tmpDir });
    }
  });
});

describe("mapFileChange — conflict and untracked states", () => {
  it("marks untracked with ?, not U", () => {
    expect(mapFileChange("new.txt", "?", "?")).toEqual({ path: "new.txt", unstagedState: "?" });
  });

  it.each([
    ["U", "U"],
    ["A", "A"],
    ["D", "D"],
    ["A", "U"],
    ["U", "A"],
    ["D", "U"],
    ["U", "D"],
  ])("treats %s%s as a conflict and reports which one", (index, worktree) => {
    const r = mapFileChange("f.txt", index, worktree);
    expect(r?.unstagedState).toBe("U");
    expect(r?.conflict).toBe(`${index}${worktree}`);
  });

  it("leaves conflict unset on a file that is not unmerged", () => {
    expect(mapFileChange("f.txt", "M", " ")?.conflict).toBeUndefined();
    expect(mapFileChange("new.txt", "?", "?")?.conflict).toBeUndefined();
  });

  it("still maps a plain staged modification", () => {
    expect(mapFileChange("f.txt", "M", " ")).toEqual({ path: "f.txt", stagedState: "M" });
  });
});

describe("SpexrGitBackendService — accepting a deletion on a conflict", () => {
  let tmpDir: string;
  let service: SpexrGitBackendService;

  /** Build a modify/delete conflict: `theirs` removes f.txt, we modify it. */
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-git-conflict-"));
    const run = (cmd: string): void => void execSync(cmd, { cwd: tmpDir, stdio: "ignore" });
    run("git init");
    run('git config user.email "test@test.com"');
    run('git config user.name "Test"');
    fs.writeFileSync(path.join(tmpDir, "f.txt"), "base\n");
    run("git add f.txt");
    run("git commit -m base");
    const base = execSync("git rev-parse --abbrev-ref HEAD", { cwd: tmpDir }).toString().trim();
    run("git checkout -b theirs");
    run("git rm f.txt");
    run('git commit -m "they delete"');
    run(`git checkout ${base}`);
    fs.writeFileSync(path.join(tmpDir, "f.txt"), "ours\n");
    run("git add f.txt");
    run('git commit -m "we modify"');
    try {
      run("git merge theirs");
    } catch {
      /* the merge is expected to conflict */
    }
    service = new SpexrGitBackendService();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reports the conflict as UD — deleted by them, modified by us", async () => {
    const status = await service.getStatus(tmpDir);
    const file = status.files.find((f) => f.path === "f.txt");
    expect(file?.unstagedState).toBe("U");
    expect(file?.conflict).toBe("UD");
  });

  it("removePath resolves it by deleting the file and staging the removal", async () => {
    await service.removePath(tmpDir, ["f.txt"]);

    expect(fs.existsSync(path.join(tmpDir, "f.txt"))).toBe(false);
    expect(execSync("git ls-files -u", { cwd: tmpDir }).toString().trim()).toBe(""); // no longer unmerged
    const status = await service.getStatus(tmpDir);
    expect(status.files.find((f) => f.path === "f.txt")?.stagedState).toBe("D");
  });

  it("stage resolves it the other way, keeping the file", async () => {
    await service.stage(tmpDir, ["f.txt"]);

    expect(fs.existsSync(path.join(tmpDir, "f.txt"))).toBe(true);
    expect(execSync("git ls-files -u", { cwd: tmpDir }).toString().trim()).toBe("");
  });

  it("removePath is a no-op on an empty path list", async () => {
    await expect(service.removePath(tmpDir, [])).resolves.toBeUndefined();
    expect(fs.existsSync(path.join(tmpDir, "f.txt"))).toBe(true);
  });

  it("reports the merge as in progress while it is unresolved", async () => {
    expect((await service.getStatus(tmpDir)).mergeInProgress).toBe(true);
  });
});

describe("SpexrGitBackendService — a merge that resolves to an empty status", () => {
  let tmpDir: string;
  let service: SpexrGitBackendService;

  /**
   * The mirror image of the case above: `theirs` modifies f.txt, we delete it,
   * so the conflict is `DU`. Accepting the deletion stages nothing — the
   * deletion is already in HEAD — and leaves the status completely empty with
   * the merge still open. That is the state this suite exists to pin.
   */
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-git-du-"));
    const run = (cmd: string): void => void execSync(cmd, { cwd: tmpDir, stdio: "ignore" });
    run("git init");
    run('git config user.email "test@test.com"');
    run('git config user.name "Test"');
    fs.writeFileSync(path.join(tmpDir, "f.txt"), "base\n");
    run("git add f.txt");
    run("git commit -m base");
    const base = execSync("git rev-parse --abbrev-ref HEAD", { cwd: tmpDir }).toString().trim();
    run("git checkout -b theirs");
    fs.writeFileSync(path.join(tmpDir, "f.txt"), "theirs\n");
    run('git commit -am "they modify"');
    run(`git checkout ${base}`);
    run("git rm f.txt");
    run('git commit -m "we delete"');
    try {
      run("git merge theirs");
    } catch {
      /* expected to conflict */
    }
    service = new SpexrGitBackendService();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reports DU before the conflict is resolved", async () => {
    const status = await service.getStatus(tmpDir);
    expect(status.files.find((f) => f.path === "f.txt")?.conflict).toBe("DU");
    expect(status.mergeInProgress).toBe(true);
  });

  it("still reports the merge after accepting the deletion empties the status", async () => {
    await service.removePath(tmpDir, ["f.txt"]);

    const status = await service.getStatus(tmpDir);
    expect(status.files).toHaveLength(0);
    expect(status.isClean).toBe(true);
    expect(status.mergeInProgress).toBe(true); // MERGE_HEAD is still there
  });

  it("stops reporting the merge once it is committed", async () => {
    await service.removePath(tmpDir, ["f.txt"]);
    await service.commit(tmpDir, "merge theirs");

    expect((await service.getStatus(tmpDir)).mergeInProgress).toBe(false);
  });
});

describe("dirIdentity", () => {
  it("returns undefined for a directory that does not exist", () => {
    expect(dirIdentity(path.join(os.tmpdir(), `spexr-absent-${Date.now()}`))).toBeUndefined();
  });

  it("stays stable while entries are added and removed inside the directory", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spexr-ident-"));
    try {
      const before = dirIdentity(dir);
      fs.writeFileSync(path.join(dir, "a"), "x");
      fs.rmSync(path.join(dir, "a"));
      expect(dirIdentity(dir)).toBe(before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
