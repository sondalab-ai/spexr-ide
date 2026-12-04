import { FetchCoordinator, applyStatus, type FetchOutcome } from "./fetch-state.js";
import { injectable, inject } from "@theia/core/shared/inversify";
import { Emitter, DisposableCollection } from "@theia/core";
import type { Event } from "@theia/core";
import { OpenerService, open } from "@theia/core/lib/browser";
import { DiffUris } from "@theia/core/lib/browser/diff-uris";
import URI from "@theia/core/lib/common/uri";
import { FileService } from "@theia/filesystem/lib/browser/file-service";
import { ScmService } from "@theia/scm/lib/browser/scm-service";
import { ScmInputIssueType } from "@theia/scm/lib/browser/scm-input";
import type { ScmRepository } from "@theia/scm/lib/browser/scm-repository";
import type {
  ScmProvider,
  ScmResourceGroup,
  ScmResource,
  ScmResourceDecorations,
} from "@theia/scm/lib/browser/scm-provider";
import { SpexrGitServiceProxySymbol } from "./git-service-proxy.js";
import { GIT_ORIGINAL_SCHEME } from "./git-original-resource.js";
import type {
  SpexrGitService,
  GitFileState,
  GitConflictKind,
  GitBranchDto,
  GitStashEntryDto,
  GitPullResultDto,
  GitStatusDto,
  GitFileChangeDto,
} from "../../common/git-protocol.js";
import { SpexrGitClientToken, type SpexrGitClientDispatcher } from "./git-client.js";
import { SingleFlight } from "./single-flight.js";
import { partitionUnstaged } from "./unstaged-partition.js";
import { touchesRepository } from "./repository-change-scope.js";
import { sameStatus } from "./status-equality.js";

// Display glyphs following VS Code's own SCM decoration convention ("U" for
// untracked, "!" for conflicted) — not the protocol's GitFileState letters,
// which AC-15 deliberately keeps "?" and "U" apart on.
const STATE_LETTER: Record<GitFileState, string> = {
  A: "A",
  M: "M",
  D: "D",
  R: "R",
  C: "C",
  U: "!",
  "?": "U",
};

/**
 * Represents a single changed file in the SCM resource list.
 *
 * Uses `as unknown as URI` casts at the group boundary because @theia/scm
 * bundles its own nested @theia/core, causing TypeScript to see two
 * incompatible declarations of the same private field `codeUri`.
 * At runtime, both URI classes are identical.
 */
class GitScmResource {
  constructor(
    readonly group: GitScmResourceGroup,
    readonly sourceUri: URI,
    readonly decorations: ScmResourceDecorations,
    private readonly openHandler: () => Promise<void>,
    /**
     * Which conflict this row is, on conflict rows only. Command visibility
     * reads it off the row: a delete/modify conflict offers two resolutions
     * where the others offer one, and the menus must differ accordingly.
     */
    readonly conflict?: GitConflictKind,
  ) {}

  async open(): Promise<void> {
    await this.openHandler();
  }
}

class GitScmResourceGroup implements ScmResourceGroup {
  private _resources: GitScmResource[] = [];
  private readonly _onDidChangeEmitter = new Emitter<void>();
  readonly onDidChange: Event<void> = this._onDidChangeEmitter.event;
  hideWhenEmpty = false;

  constructor(
    readonly id: string,
    readonly label: string,
    readonly provider: ScmProvider,
  ) {}

  get resources(): ScmResource[] {
    // Cast needed: @theia/scm bundles its own @theia/core so URI types diverge.
    return this._resources as unknown as ScmResource[];
  }

  updateResources(resources: GitScmResource[]): void {
    this._resources = resources;
    this._onDidChangeEmitter.fire();
  }

  dispose(): void {
    this._onDidChangeEmitter.dispose();
  }
}

/**
 * One instance per repository. {@link SpexrGitScmRegistry} owns the lifecycle:
 * it resolves the workspace folders to repository top levels, calls
 * {@link init} once per distinct one, and disposes the provider when that
 * repository leaves the workspace. Bound transiently for that reason — a
 * singleton could only ever describe one repository, which is exactly the
 * multi-root bug this replaced.
 */
@injectable()
export class SpexrGitScmProvider implements ScmProvider {
  readonly id = "spexr-git";
  readonly label = "Git";

  @inject(SpexrGitServiceProxySymbol)
  private readonly gitService!: SpexrGitService;

  @inject(ScmService)
  private readonly scmService!: ScmService;

  @inject(FileService)
  private readonly fileService!: FileService;

  @inject(OpenerService)
  private readonly openerService!: OpenerService;

  @inject(SpexrGitClientToken)
  private readonly gitClient!: SpexrGitClientDispatcher;

  private readonly refresher = new SingleFlight(() => this.doRefresh());

  private readonly _onDidChangeEmitter = new Emitter<void>();
  readonly onDidChange: Event<void> = this._onDidChangeEmitter.event;

  private readonly _onDidChangeCommitTemplateEmitter = new Emitter<string>();
  readonly onDidChangeCommitTemplate: Event<string> = this._onDidChangeCommitTemplateEmitter.event;

  private readonly _onDidChangeStatusEmitter = new Emitter<GitStatusDto | undefined>();
  /**
   * Last known status, so consumers need not spawn their own git process.
   * Fires `undefined` when a refresh fails, so a status-bar-style consumer
   * can clear itself instead of showing a status the panel no longer has.
   */
  readonly onDidChangeStatus: Event<GitStatusDto | undefined> =
    this._onDidChangeStatusEmitter.event;

  private _lastStatus: GitStatusDto | undefined;

  /**
   * Most recent status, for consumers that start after the first refresh and
   * would otherwise miss it on `onDidChangeStatus` (e.g. the status bar).
   */
  get lastStatus(): GitStatusDto | undefined {
    return this._lastStatus;
  }

  private readonly conflictGroup = new GitScmResourceGroup(
    "conflicts",
    "Merge Conflicts",
    this as unknown as ScmProvider,
  );
  private readonly indexGroup = new GitScmResourceGroup(
    "index",
    "Staged Changes",
    this as unknown as ScmProvider,
  );
  private readonly workingTreeGroup = new GitScmResourceGroup(
    "workingTree",
    "Changes",
    this as unknown as ScmProvider,
  );
  private readonly untrackedGroup = new GitScmResourceGroup(
    "untracked",
    "Untracked",
    this as unknown as ScmProvider,
  );

  /**
   * Every group, in panel order. The one list that {@link groups}, the failure
   * path and {@link dispose} all read, so a group added here cannot be missed
   * by any of them — a group left uncleared on a failed refresh keeps rows on
   * screen for a status the panel no longer has.
   */
  private readonly allGroups = [
    this.conflictGroup,
    this.indexGroup,
    this.workingTreeGroup,
    this.untrackedGroup,
  ];

  private readonly toDispose = new DisposableCollection();

  /** Filesystem path of the workspace root (used for git operations). */
  private rootFsPath: string | undefined;

  /** URI string of the workspace root (returned by ScmProvider.rootUri). */
  private rootUriStr = "";

  private refreshTimer: ReturnType<typeof setTimeout> | undefined;

  private disposed = false;

  /** The registered repository, kept for its commit-message input box. */
  private repository: ScmRepository | undefined;

  readonly acceptInputCommand = { command: "spexr.git.commitFromPanel", title: "Commit" };

  constructor() {
    // Unlike Staged Changes and Changes, these two should not take up space in
    // the SCM panel when empty: most refreshes have no conflicts at all, and a
    // repository whose ignore rules are in order has nothing untracked.
    this.conflictGroup.hideWhenEmpty = true;
    this.untrackedGroup.hideWhenEmpty = true;
  }

  /** Current text of the commit-message input box. */
  get inputValue(): string {
    return this.repository?.input.value ?? "";
  }

  /**
   * Write a message into the commit-message input box. False when there is no box
   * to write to — the box is created in `init`, so this is false on a provider
   * the registry has not bound to a repository yet.
   */
  setInputValue(message: string): boolean {
    if (!this.repository) return false;
    this.repository.input.value = message;
    return true;
  }

  /**
   * Show `message` under the commit-message box, where the user is looking, as
   * Theia's input validation line. False when there is no box. It goes when the
   * user edits the box, and after a few seconds, so it never outlives its cause.
   */
  setInputNotice(message: string): boolean {
    const input = this.repository?.input;
    if (!input) return false;
    const issue = { message, type: ScmInputIssueType.Information };
    input.issue = issue;
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => this.clearInputNotice(), 8000);
    return true;
  }

  private clearInputNotice(): void {
    clearTimeout(this.noticeTimer);
    if (this.repository?.input.issue?.type === ScmInputIssueType.Information)
      this.repository.input.issue = undefined;
  }

  private noticeTimer: ReturnType<typeof setTimeout> | undefined;

  get groups(): ScmResourceGroup[] {
    return [...this.allGroups];
  }

  get rootUri(): string {
    return this.rootUriStr;
  }

  /** Filesystem path of the repository root, or undefined before {@link init}. */
  get root(): string | undefined {
    return this.rootFsPath;
  }

  /**
   * Bind this provider to one repository and register it with the SCM service.
   * `repoRoot` is a repository top level, not a workspace folder: statuses come
   * back relative to it, so a folder nested in a repository must be resolved
   * first (see `SpexrGitService.resolveToplevel`).
   */
  async init(repoRoot: string, repoRootUri: URI): Promise<void> {
    this.rootFsPath = repoRoot;
    this.rootUriStr = repoRootUri.toString();

    const repository = this.scmService.registerScmProvider(this as unknown as ScmProvider);
    this.repository = repository;
    repository.input.placeholder = "Message (press Ctrl/Cmd+Enter to commit)";
    let lastValue = repository.input.value;
    this.toDispose.push(
      repository.input.onDidChange(() => {
        if (repository.input.value !== lastValue) this.clearInputNotice();
        lastValue = repository.input.value;
      }),
    );
    this.toDispose.push(repository);
    this.toDispose.push(
      this.fileService.onDidFilesChange((event) => {
        const paths = event.changes.map((c) => c.resource.path.toString());
        if (touchesRepository(repoRoot, paths)) this.scheduleRefresh();
      }),
    );
    this.toDispose.push(
      this.gitClient.onRepositoryChanged$((root) => {
        if (root === repoRoot) this.scheduleRefresh();
      }),
    );

    await this.refresh();
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer !== undefined) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => void this.refresh(), 200);
  }

  async refresh(): Promise<void> {
    await this.refresher.run();
  }

  private async doRefresh(): Promise<void> {
    if (!this.rootFsPath) return;
    try {
      const status = await this.gitService.getStatus(this.rootFsPath);
      // Another branch's fetches say nothing about this one: the outcome is unknown again, once the status is the new branch's (applyStatus).
      const stored = applyStatus(this._lastStatus, status, sameStatus, {
        store: (next) => void (this._lastStatus = next),
        resetFetch: () => this.fetches.reset(),
      });
      if (!stored) return;
      this._onDidChangeStatusEmitter.fire(status);
      const root = this.rootFsPath;

      // A conflicted path reports only unstagedState: "U" (mapFileChange never
      // sets stagedState alongside it), so this exclusion is belt-and-braces:
      // the staged/unstaged filters below already can't match it.
      const conflicted = status.files.filter((f) => f.unstagedState === "U");
      const conflictPaths = new Set(conflicted.map((f) => f.path));

      const conflicts = conflicted.map((f) => {
        const fileUri = buildFileUri(root, f.path);
        return new GitScmResource(
          this.conflictGroup,
          fileUri,
          { letter: STATE_LETTER[f.unstagedState!], tooltip: stateLabel(f.unstagedState!) },
          async () => {
            await open(this.openerService, fileUri);
          },
          f.conflict,
        );
      });

      const staged = status.files
        .filter((f) => f.stagedState !== undefined && !conflictPaths.has(f.path))
        .map((f) => {
          const isNew = f.stagedState === "A";
          const fileUri = buildFileUri(root, f.path);
          return new GitScmResource(
            this.indexGroup,
            fileUri,
            { letter: STATE_LETTER[f.stagedState!], tooltip: stateLabel(f.stagedState!) },
            () => this.openDiff(fileUri, f.path, ":0", isNew),
          );
        });

      const workingTreeRow = (group: GitScmResourceGroup) => (f: GitFileChangeDto) => {
        const isNew = f.unstagedState === "?";
        const fileUri = buildFileUri(root, f.path);
        return new GitScmResource(
          group,
          fileUri,
          { letter: STATE_LETTER[f.unstagedState!], tooltip: stateLabel(f.unstagedState!) },
          () => this.openDiff(fileUri, f.path, "HEAD", isNew),
        );
      };
      const { tracked, untracked } = partitionUnstaged(status.files);

      this.conflictGroup.updateResources(conflicts);
      this.indexGroup.updateResources(staged);
      this.workingTreeGroup.updateResources(tracked.map(workingTreeRow(this.workingTreeGroup)));
      this.untrackedGroup.updateResources(untracked.map(workingTreeRow(this.untrackedGroup)));
      this._onDidChangeEmitter.fire();
    } catch {
      // Non-git workspace: clear groups silently. Also clear the status the
      // status bar is holding — otherwise it keeps showing e.g. "main ↑2"
      // for a repository the panel no longer has any status for.
      for (const group of this.allGroups) group.updateResources([]);
      this._lastStatus = undefined;
      this._onDidChangeStatusEmitter.fire(undefined);
    }
  }

  private async openDiff(
    fileUri: URI,
    filePath: string,
    rev: string,
    isNew: boolean,
  ): Promise<void> {
    if (isNew || !this.rootFsPath) {
      await open(this.openerService, fileUri);
      return;
    }
    const root = this.rootFsPath;
    const originalUri = URI.fromComponents({
      scheme: GIT_ORIGINAL_SCHEME,
      authority: "",
      path: `/${filePath}`,
      query: `root=${encodeURIComponent(root)}&rev=${encodeURIComponent(rev)}`,
      fragment: "",
    });
    const label = `${filePath.split("/").pop() ?? filePath} (${rev === ":0" ? "Index" : "Working Tree"})`;
    const diffUri = DiffUris.encode(originalUri, fileUri, label);
    await open(this.openerService, diffUri);
  }

  // --- Operations called by git-commands-contribution.ts ---

  async stage(paths: string[]): Promise<void> {
    if (!this.rootFsPath) return;
    await this.gitService.stage(this.rootFsPath, paths);
    await this.refresh();
  }

  async unstage(paths: string[]): Promise<void> {
    if (!this.rootFsPath) return;
    await this.gitService.unstage(this.rootFsPath, paths);
    await this.refresh();
  }

  async discard(paths: string[]): Promise<void> {
    if (!this.rootFsPath) return;
    await this.gitService.discard(this.rootFsPath, paths);
    await this.refresh();
  }

  /** Accept a deletion: `git rm` the paths, staging the removal. */
  async removePath(paths: string[]): Promise<void> {
    if (!this.rootFsPath) return;
    await this.gitService.removePath(this.rootFsPath, paths);
    await this.refresh();
  }

  async commit(message: string): Promise<void> {
    if (!this.rootFsPath) return;
    if (!message.trim()) throw new Error("Commit message cannot be empty.");
    await this.gitService.commit(this.rootFsPath, message);
    await this.refresh();
  }

  /** Ask the backend's local model for a commit subject; null when it has none to offer. */
  async generateCommitMessage(): Promise<string | null> {
    if (!this.rootFsPath) return null;
    return this.gitService.generateCommitMessage(this.rootFsPath);
  }

  async push(): Promise<void> {
    if (!this.rootFsPath) return;
    await this.gitService.push(this.rootFsPath);
    await this.refresh();
  }

  /** Undefined when there is no repository bound yet, so the caller says nothing. */
  async pull(): Promise<GitPullResultDto | undefined> {
    if (!this.rootFsPath) return undefined;
    const result = await this.gitService.pull(this.rootFsPath);
    await this.refresh();
    return result;
  }

  /**
   * Fetch by hand: queued, shared by a second click, with a timeout, and
   * recorded apart from the background ones (fetch-state.ts). Unlike the
   * background fetch it may ask for credentials: a user-initiated fetch can show
   * an authentication prompt, which is why it is the one the "synced" item runs.
   */
  async fetch(): Promise<void> {
    if (!this.rootFsPath) return;
    await this.fetches.manualFetch();
    await this.refresh();
  }

  /**
   * Whether the last fetches failed (offline, no remote, credentials nobody can
   * be asked for), as the status bar's "synced" reads it. "unknown" before any
   * fetch and after a branch switch. A background failure does not undo a newer
   * manual success (fetch-state.ts).
   */
  get fetchOutcome(): FetchOutcome {
    return this.fetches.outcome;
  }

  private readonly _onDidChangeFetchStateEmitter = new Emitter<void>();
  /** The fetches' outcome changed. Apart from {@link onDidChangeStatus}, which drives the decorations and the breadcrumb meta, and has nothing to do with it. */
  readonly onDidChangeFetchState: Event<void> = this._onDidChangeFetchStateEmitter.event;

  private readonly fetches = new FetchCoordinator({
    runManual: () => (this.rootFsPath ? this.gitService.fetch(this.rootFsPath) : Promise.resolve()),
    runBackground: () =>
      this.rootFsPath ? this.gitService.backgroundFetch(this.rootFsPath) : Promise.resolve(),
    changed: () => this._onDidChangeFetchStateEmitter.fire(),
  });

  /**
   * Move the remote-tracking branches so `behind` reflects the remote, without
   * touching the working tree. Swallows its own failure: this runs unattended,
   * and being offline or having no remote is not something to interrupt anyone
   * over. The refresh still runs — the fetch may have partly succeeded, and a
   * status re-read costs nothing.
   */
  async backgroundFetch(): Promise<void> {
    if (!this.rootFsPath) return;
    await this.fetches.backgroundFetch();
    await this.refresh();
  }

  async checkout(branch: string): Promise<void> {
    if (!this.rootFsPath) return;
    await this.gitService.checkout(this.rootFsPath, branch);
    await this.refresh();
  }

  async createBranch(name: string, checkoutAfter: boolean): Promise<void> {
    if (!this.rootFsPath) return;
    await this.gitService.createBranch(this.rootFsPath, name, checkoutAfter);
    await this.refresh();
  }

  /** False when the working tree was clean and there was nothing to set aside. */
  async stashPush(message?: string): Promise<boolean> {
    if (!this.rootFsPath) return false;
    const stashed = await this.gitService.stashPush(this.rootFsPath, message);
    await this.refresh();
    return stashed;
  }

  async stashList(): Promise<GitStashEntryDto[]> {
    if (!this.rootFsPath) return [];
    return this.gitService.stashList(this.rootFsPath);
  }

  async stashPop(index: number): Promise<void> {
    if (!this.rootFsPath) return;
    await this.gitService.stashPop(this.rootFsPath, index);
    await this.refresh();
  }

  async undoLastCommit(): Promise<void> {
    if (!this.rootFsPath) return;
    await this.gitService.undoLastCommit(this.rootFsPath);
    await this.refresh();
  }

  async amendCommit(message?: string): Promise<void> {
    if (!this.rootFsPath) return;
    await this.gitService.amendCommit(this.rootFsPath, message);
    await this.refresh();
  }

  async getBranches(): Promise<GitBranchDto[]> {
    if (!this.rootFsPath) return [];
    return this.gitService.getBranches(this.rootFsPath);
  }

  /**
   * Idempotent and re-entrant by design: `toDispose` holds the ScmRepository,
   * whose own disposal chain disposes its provider — us — right back. The guard
   * makes that cycle terminate whichever end starts it, so the registry can
   * simply call `dispose()` when a repository leaves the workspace.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.refreshTimer !== undefined) clearTimeout(this.refreshTimer);
    this.toDispose.dispose();
    this._onDidChangeEmitter.dispose();
    this._onDidChangeCommitTemplateEmitter.dispose();
    this._onDidChangeStatusEmitter.dispose();
    this._onDidChangeFetchStateEmitter.dispose();
    for (const group of this.allGroups) group.dispose();
  }
}

export function buildFileUri(root: string, filePath: string): URI {
  // String concatenation truncates paths containing "#" or "?" (parsed as
  // fragment/query by the URI parser) — build from components instead, as
  // openDiff above already does. Exported so the decorations provider builds
  // the identical URI the tree looks decorations up by.
  return URI.fromComponents({
    scheme: "file",
    authority: "",
    path: `${root}/${filePath}`,
    query: "",
    fragment: "",
  });
}

function stateLabel(state: GitFileState): string {
  const labels: Record<GitFileState, string> = {
    A: "Added",
    M: "Modified",
    D: "Deleted",
    R: "Renamed",
    C: "Copied",
    U: "Conflicted",
    "?": "Untracked",
  };
  return labels[state];
}
