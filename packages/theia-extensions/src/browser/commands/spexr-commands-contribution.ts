import { injectable, inject, optional } from "@theia/core/shared/inversify";
import {
  type CommandContribution,
  type CommandRegistry,
  type Command,
  type MenuContribution,
  type MenuModelRegistry,
  MessageService,
} from "@theia/core";
import {
  CommonMenus,
  ConfirmDialog,
  QuickInputService,
  type QuickPickItem,
  type KeybindingContribution,
  type KeybindingRegistry,
} from "@theia/core/lib/browser";
import { nls } from "@theia/core/lib/common/nls";
import { EditorManager } from "@theia/editor/lib/browser";
import { FileService } from "@theia/filesystem/lib/browser/file-service";
import { WorkspaceService } from "@theia/workspace/lib/browser";
import { FileDialogService } from "@theia/filesystem/lib/browser/file-dialog/file-dialog-service";
import URI from "@theia/core/lib/common/uri";
import {
  computeProgress,
  effectiveCurrentStep,
  forceCompleteStep,
  hasAuthoredAcceptanceCriteria,
  parseSpec,
  parseSpecPlan,
  patchFrontmatter,
  persistedStateForStep,
  resolveCurrentStep,
  serializeSpecPlan,
  togglePlanTask,
  unforceStep as unforceWorkflowStep,
  WORKFLOW_STEP_EXPERT,
  WORKFLOW_STEP_LABEL,
  WORKFLOW_STEP_ORDER,
  type DriftReport,
  type WorkflowStep,
} from "@spexr/spec";
import { ClaudeTerminalManager } from "../agent/claude-terminal-manager.js";
import {
  profileForConfigDir,
  describeAddedProfiles,
  DEFAULT_CONFIG_DIR,
} from "../../common/claude-launch-profiles.js";
import {
  SpexrLaunchProfilesService,
  type LaunchProfileDetection,
} from "../agent/launch-profiles-service.js";
import { SpexrShellLayoutContribution } from "../shell/spexr-shell-layout-contribution.js";
import { SpexrSpecResourcesViewContribution } from "../views/spec-resources-view-contribution.js";
import { memoryDir, specsDir, agentsDir, SPEC_CONTEXT_DIR } from "../workspace-paths.js";
import { locateSpec, rootContaining, specContextDirFor } from "../spec/spec-roots.js";
import { chooseAgentRoot, movesAgent } from "../agent/agent-root.js";
import { buildTodoHandoff, type TodoHandoff } from "../todo/todo-handoff.js";
import { routeTodo } from "../todo/todo-routing.js";
import { SpexrDecisionServiceProxy } from "../decision/decision-service-proxy.js";
import type { Decision, SpexrDecisionService } from "../../common/decision-protocol.js";
import {
  buildSpecHandoff,
  buildSpecLintFixPrompt,
  parseLinksFile,
  type ContextFileEntry,
  type ContextLink,
  type SpecLintFixFinding,
} from "@spexr/agent";
import { serializeExpertFile } from "../views/experts-format.js";
import { readLaunchProfiles } from "../preferences/launch-profiles.js";
import { SpexrAgentServiceProxy } from "../agent/agent-service-proxy.js";
import type {
  SpexrAgentService,
  ExpertAgentDto,
  DriftReportDto,
} from "../../common/agent-protocol.js";
import { PreferenceService } from "@theia/core/lib/common/preferences/preference-service";
import { PreferenceScope } from "@theia/core/lib/common/preferences/preference-scope";
import { SPEXR_EXPERTS_ACTIVE_ID_PREFERENCE } from "../preferences/spexr-preferences.js";
import { SpexrProjectSwitchService } from "../project/spexr-project-switch-service.js";

export const SpexrCommands = {
  CREATE_SPEC: { id: "spexr.spec.create", label: "Spexr: Create new spec" } satisfies Command,
  NEW_PROJECT: { id: "spexr.project.new", label: "Spexr: New project" } satisfies Command,
  SWITCH_PROJECT: { id: "spexr.project.switch", label: "Spexr: Switch project" } satisfies Command,
  SPEC_HANDOFF: {
    id: "spexr.spec.handoff",
    label: "Spexr: Send spec to agent",
  } satisfies Command,
  SPEC_RETROSPECTIVE: {
    id: "spexr.spec.retrospective",
    label: "Spexr: Run spec retrospective with agent",
  } satisfies Command,
  SPEC_LINT_FIX: {
    id: "spexr.spec.lint.fix",
    label: "Spexr: Fix spec validation findings with agent",
  } satisfies Command,
  SPEC_OPEN: {
    id: "spexr.spec.open",
    label: "Spexr: Open spec",
  } satisfies Command,
  SPEC_ADD_CONTEXT: {
    id: "spexr.spec.context.add",
    label: "Spexr: Add context to spec",
  } satisfies Command,
  SPEC_CONTEXT_OPEN: {
    id: "spexr.spec.context.open",
    label: "Spexr: Open linked resource",
  } satisfies Command,
  SPEC_CONTEXT_REMOVE: {
    id: "spexr.spec.context.remove",
    label: "Spexr: Remove linked resource",
  } satisfies Command,
  SPEC_RESOURCES_TOGGLE: {
    id: "spexr.spec.resources.toggle",
    label: "Spexr: Toggle linked resources panel",
  } satisfies Command,
  RESET_LAYOUT: {
    id: "spexr.layout.reset",
    label: "Spexr: Reset layout",
  } satisfies Command,
  SPEC_DELETE: {
    id: "spexr.spec.delete",
    label: "Spexr: Delete spec",
  } satisfies Command,
  MEMORY_ADD: {
    id: "spexr.memory.add",
    label: "Spexr: Add memory",
  } satisfies Command,
  MEMORY_OPEN: {
    id: "spexr.memory.open",
    label: "Spexr: Open memory",
  } satisfies Command,
  MEMORY_DELETE: {
    id: "spexr.memory.delete",
    label: "Spexr: Delete memory",
  } satisfies Command,
  SPEC_WORKFLOW_ACTION: {
    id: "spexr.spec.workflow.action",
    label: "Spexr: Run spec workflow step",
  } satisfies Command,
  CLAUDE_TOGGLE_EXPAND: {
    id: "spexr.claude.toggleExpand",
    label: nls.localize("spexr/agent/expandTerminal", "Expand terminal"),
  } satisfies Command,
  CLAUDE_FOCUS: {
    id: "spexr.claude.focus",
    label: "Spexr: Talk to the agent",
  } satisfies Command,
  MEMORY_LINK: {
    id: "spexr.memory.link",
    label: "Spexr: Link project memory to agent",
  } satisfies Command,
  MEMORY_UNLINK: {
    id: "spexr.memory.unlink",
    label: "Spexr: Unlink project memory from agent",
  } satisfies Command,
  MEMORY_RESOLVE_CONFLICT: {
    id: "spexr.memory.resolveConflict",
    label: "Spexr: Resolve memory link conflict",
  } satisfies Command,
  EXPERT_ADD: {
    id: "spexr.experts.add",
    label: "Spexr: Add expert to project",
  } satisfies Command,
  EXPERT_REMOVE: {
    id: "spexr.experts.remove",
    label: "Spexr: Remove expert from project",
  } satisfies Command,
  EXPERT_START: {
    id: "spexr.experts.start",
    label: "Spexr: Start session with expert",
  } satisfies Command,
  TODO_WORK_ON: {
    id: "spexr.todo.workOn",
    label: "Spexr: Work on this TODO item",
  } satisfies Command,
  EXPERT_DEACTIVATE: {
    id: "spexr.experts.deactivate",
    label: "Spexr: Deactivate expert",
  } satisfies Command,
  EXPERT_KICKOFF: {
    id: "spexr.experts.kickoff",
    label: "Spexr: Run expert kickoff prompt",
  } satisfies Command,
  SPEC_SHIP: {
    id: "spexr.spec.ship",
    label: "Spexr: Ship spec (branch, commit, PR)",
  } satisfies Command,
  SPEC_CHECK_DRIFT: {
    id: "spexr.spec.checkDrift",
    label: "Spexr: Check drift (validate spec vs code)",
  } satisfies Command,
  CLAUDE_DETECT_LAUNCH_PROFILES: {
    id: "spexr.claude.detectLaunchProfiles",
    label: "Spexr: Detect Claude launch profiles",
  } satisfies Command,
  CLAUDE_SELECT_ACCOUNT: {
    id: "spexr.claude.selectAccount",
    label: "Spexr: Select Claude account",
  } satisfies Command,
  SPEC_TOGGLE_TASK: {
    id: "spexr.spec.toggleTask",
    label: "Spexr: Toggle plan task",
  } satisfies Command,
  SPEC_FORCE_STEP: {
    id: "spexr.spec.forceStep",
    label: "Spexr: Force-complete workflow step",
  } satisfies Command,
  SPEC_UNFORCE_STEP: {
    id: "spexr.spec.unforceStep",
    label: "Spexr: Undo forced workflow step",
  } satisfies Command,
} as const;

const MEMORY_TYPES = ["user", "feedback", "project", "reference"] as const;
type MemoryType = (typeof MEMORY_TYPES)[number];

const MEMORY_TYPE_DESCRIPTIONS: Record<MemoryType, string> = {
  user: "Who the user is, how they work",
  feedback: "Corrections, validated approaches",
  project: "Ongoing work, deadlines, motivations",
  reference: "Where to look — external systems, dashboards",
};

const MEMORY_TEMPLATE = (name: string, description: string, type: MemoryType) => `---
name: ${name}
description: ${description}
type: ${type}
---

`;

/** Experts NOT installed when seeding a fresh project (added manually instead). */
const DEFAULT_EXCLUDED_EXPERTS = new Set(["marketing"]);

const SPEC_FILE_RE = /^(\d{4})-([a-z0-9][a-z0-9-]*)\.md$/;
const URL_RE = /^https?:\/\/\S+$/i;

const SPEC_TEMPLATE = (slug: string, title: string, today: string) => `---
slug: ${slug}
title: ${title}
status: draft
createdAt: ${today}
---

## Goal

Describe the user-facing outcome this spec delivers.

## Non-goals

-

## Acceptance Criteria

<!-- One bullet per criterion: - **AC-1** The system … -->

## Notes
`;

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

/** Reference to a single linked resource, passed from the resources panel. */
interface SpecResourceRef {
  readonly specUri: string;
  readonly kind: "file" | "link";
  readonly label: string;
  readonly href?: string;
}

type WorkflowPromptBuilder = (slug: string, specBody: string, driftBlock: string) => string;

const WORKFLOW_PROMPTS: Record<WorkflowStep, WorkflowPromptBuilder> = {
  specify: (slug, specBody) =>
    `Help me refine spec ${slug}. Review the current draft, suggest missing acceptance criteria, tighten goal/non-goals.\n\n---\n${specBody}`,
  context: (slug) =>
    `I'm gathering reference material for spec ${slug}. Ask me which files or URLs are relevant; I'll attach them via "Add context".`,
  clarify: (slug, specBody) =>
    `Spec ${slug} needs clarification before planning. List 5–10 open questions on the acceptance criteria below. For each, propose an answer using any context under docs/specs/.context/${slug}/. Write the final Q&A to docs/specs/.context/${slug}/clarifications.md so the next step can reference it.\n\n---\n${specBody}`,
  plan: (slug, specBody) =>
    `Draft an implementation plan for spec ${slug}. Write the plan as \`docs/specs/.context/${slug}/_plan.md\` using this exact format:\n\n` +
    "```\n---\nspecSlug: " +
    slug +
    "\ngeneratedAt: <ISO timestamp>\n---\n\n- [ ] T1 (AC-1): task description\n- [ ] T2 (AC-2): task description\n```\n\n" +
    `Each task must reference a real AC id from the spec. Do not write code yet.\n\n---\n${specBody}`,
  implement: (slug, specBody) =>
    `Execute the plan for spec ${slug}. Edit files as needed; reference AC IDs in each commit message and include a \`Spec: ${slug}\` trailer. Stop after each logical chunk for review.\n\n---\n${specBody}`,
  validate: (slug, specBody, driftBlock) =>
    `Validate spec ${slug}. For each acceptance criterion below, verify the current code satisfies it. Run tests if available. Report pass/fail per AC and list remaining gaps.\n\n${driftBlock}\n\n---\n${specBody}`,
  ship: (slug, specBody) =>
    `Prepare to ship spec ${slug}. Draft a PR title (≤70 chars) and body summarizing the change, AC covered, and test plan. End with \`Spec: ${slug}\` trailer. Do not push.\n\n---\n${specBody}`,
};

/**
 * Prompt sent when a completed spec hands off for retrospective instead of
 * forward progress. The focus is analysis of what was delivered, not new work.
 */
const RETROSPECTIVE_PROMPT = (slug: string, specBody: string): string =>
  `Run a retrospective on spec ${slug}. The work is complete — do NOT propose new implementation or edit files. Analyze what was done against the spec below.\n\n1. For each acceptance criterion, state whether it was met, partially met, or dropped — and why.\n2. Note deviations from the original spec and what drove them.\n3. Call out what went well and what slowed delivery.\n4. List residual risks, tech debt, and concrete follow-up items.\n5. Propose any project-memory entries worth saving (decisions, gotchas) under docs/memory/.\n\n---\n${specBody}`;

const LINT_SEVERITIES: ReadonlySet<string> = new Set(["error", "warn", "info"]);

/** Keep only well-formed findings out of raw command arguments. */
function resolveLintFindings(raw: unknown): SpecLintFixFinding[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry): entry is SpecLintFixFinding => {
    if (!entry || typeof entry !== "object") return false;
    const f = entry as Partial<SpecLintFixFinding>;
    return (
      typeof f.severity === "string" &&
      LINT_SEVERITIES.has(f.severity) &&
      typeof f.section === "string" &&
      typeof f.message === "string" &&
      (f.sourceLine === undefined || typeof f.sourceLine === "string")
    );
  });
}

/** Quick-pick entry for {@link SpexrCommands.SWITCH_PROJECT}, carrying the project root. */
type ProjectPick = QuickPickItem & { path: string };

type RootPick = QuickPickItem & { root: URI };

@injectable()
export class SpexrCommandsContribution
  implements CommandContribution, KeybindingContribution, MenuContribution
{
  @inject(QuickInputService)
  private readonly quickInput!: QuickInputService;

  @inject(FileService)
  private readonly fileService!: FileService;

  @inject(WorkspaceService)
  private readonly workspace!: WorkspaceService;

  @inject(FileDialogService)
  private readonly fileDialog!: FileDialogService;

  @inject(MessageService)
  private readonly messages!: MessageService;

  @inject(ClaudeTerminalManager)
  private readonly claudeTerminal!: ClaudeTerminalManager;

  @inject(SpexrLaunchProfilesService)
  private readonly launchProfiles!: SpexrLaunchProfilesService;

  @inject(EditorManager)
  private readonly editorManager!: EditorManager;

  @inject(SpexrShellLayoutContribution)
  private readonly shellLayout!: SpexrShellLayoutContribution;

  @inject(SpexrSpecResourcesViewContribution)
  private readonly specResourcesView!: SpexrSpecResourcesViewContribution;

  @optional()
  @inject(SpexrDecisionServiceProxy)
  private readonly decisions: SpexrDecisionService | undefined;

  @optional()
  @inject(SpexrAgentServiceProxy)
  private readonly agentService!: SpexrAgentService | undefined;

  @inject(PreferenceService)
  private readonly preferences!: PreferenceService;

  @inject(SpexrProjectSwitchService)
  private readonly projectSwitch!: SpexrProjectSwitchService;

  registerCommands(commands: CommandRegistry): void {
    commands.registerCommand(SpexrCommands.CREATE_SPEC, {
      execute: () => this.createSpec(),
    });
    commands.registerCommand(SpexrCommands.NEW_PROJECT, {
      execute: () => this.newProject(),
    });
    commands.registerCommand(SpexrCommands.SWITCH_PROJECT, {
      execute: () => this.switchProject(),
    });
    commands.registerCommand(SpexrCommands.SPEC_HANDOFF, {
      execute: (raw: unknown) => this.handoffSpec(this.resolveSpecUri(raw)),
    });
    commands.registerCommand(SpexrCommands.SPEC_RETROSPECTIVE, {
      execute: (raw: unknown) => this.retrospectiveSpec(this.resolveSpecUri(raw)),
    });
    commands.registerCommand(SpexrCommands.SPEC_LINT_FIX, {
      execute: (rawUri: unknown, rawFindings: unknown) =>
        this.fixSpecLint(this.resolveSpecUri(rawUri), resolveLintFindings(rawFindings)),
    });
    commands.registerCommand(SpexrCommands.SPEC_OPEN, {
      execute: (raw: unknown) => this.openSpec(this.resolveSpecUri(raw)),
    });
    commands.registerCommand(SpexrCommands.SPEC_ADD_CONTEXT, {
      execute: (raw: unknown) => this.addSpecContext(this.resolveSpecUri(raw)),
    });
    commands.registerCommand(SpexrCommands.SPEC_CONTEXT_OPEN, {
      execute: (raw: unknown) => this.openSpecContext(this.resolveResourceRef(raw)),
    });
    commands.registerCommand(SpexrCommands.SPEC_CONTEXT_REMOVE, {
      execute: (raw: unknown) => this.removeSpecContext(this.resolveResourceRef(raw)),
    });
    commands.registerCommand(SpexrCommands.SPEC_RESOURCES_TOGGLE, {
      execute: (raw: unknown) => this.toggleSpecResources(this.resolveSpecUri(raw)),
    });
    commands.registerCommand(SpexrCommands.RESET_LAYOUT, {
      execute: () => this.resetLayout(),
    });
    commands.registerCommand(SpexrCommands.SPEC_DELETE, {
      execute: (raw: unknown) => this.deleteSpec(this.resolveSpecUri(raw)),
    });
    commands.registerCommand(SpexrCommands.MEMORY_ADD, {
      execute: () => this.addMemory(),
    });
    commands.registerCommand(SpexrCommands.MEMORY_OPEN, {
      execute: (raw: unknown) => this.openMemory(this.resolveMemoryUri(raw)),
    });
    commands.registerCommand(SpexrCommands.MEMORY_DELETE, {
      execute: (raw: unknown) => this.deleteMemory(this.resolveMemoryUri(raw)),
    });
    commands.registerCommand(SpexrCommands.SPEC_WORKFLOW_ACTION, {
      execute: (rawUri: unknown, rawStep: unknown) =>
        this.runWorkflowStep(this.resolveSpecUri(rawUri), this.coerceWorkflowStep(rawStep)),
    });
    commands.registerCommand(SpexrCommands.CLAUDE_TOGGLE_EXPAND, {
      execute: () => this.toggleClaudeExpand(),
    });
    commands.registerCommand(SpexrCommands.CLAUDE_FOCUS, {
      execute: () => this.claudeTerminal.ensureStarted(),
    });
    commands.registerCommand(SpexrCommands.MEMORY_LINK, {
      execute: () => this.linkMemory(),
    });
    commands.registerCommand(SpexrCommands.MEMORY_UNLINK, {
      execute: () => this.unlinkMemory(),
    });
    commands.registerCommand(SpexrCommands.MEMORY_RESOLVE_CONFLICT, {
      execute: () => this.resolveMemoryConflict(),
    });
    commands.registerCommand(SpexrCommands.EXPERT_ADD, {
      execute: (raw: unknown) => this.addExpert(raw),
    });
    commands.registerCommand(SpexrCommands.EXPERT_REMOVE, {
      execute: (raw: unknown) => this.removeExpert(typeof raw === "string" ? raw : undefined),
    });
    commands.registerCommand(SpexrCommands.TODO_WORK_ON, {
      // Only from the TODO view, which passes the item; hidden from the palette.
      isEnabled: (rootUri?: unknown, item?: unknown) => typeof rootUri === "string" && !!item,
      isVisible: (rootUri?: unknown, item?: unknown) => typeof rootUri === "string" && !!item,
      execute: (rootUri: string, item: TodoHandoff) => this.workOnTodo(rootUri, item),
    });
    commands.registerCommand(SpexrCommands.EXPERT_START, {
      execute: (raw: unknown) => this.startExpert(raw),
    });
    commands.registerCommand(SpexrCommands.EXPERT_DEACTIVATE, {
      execute: () => this.deactivateExpert(),
    });
    commands.registerCommand(SpexrCommands.EXPERT_KICKOFF, {
      execute: (raw: unknown) => this.kickoffExpert(raw),
    });
    commands.registerCommand(SpexrCommands.SPEC_SHIP, {
      execute: (raw: unknown) => this.runWorkflowStep(this.resolveSpecUri(raw), "ship"),
    });
    commands.registerCommand(SpexrCommands.SPEC_CHECK_DRIFT, {
      execute: (raw: unknown) => this.runWorkflowStep(this.resolveSpecUri(raw), "validate"),
    });
    commands.registerCommand(SpexrCommands.CLAUDE_DETECT_LAUNCH_PROFILES, {
      execute: () => this.detectLaunchProfiles(),
    });
    commands.registerCommand(SpexrCommands.CLAUDE_SELECT_ACCOUNT, {
      execute: () => this.selectClaudeAccount(),
    });
    commands.registerCommand(SpexrCommands.SPEC_TOGGLE_TASK, {
      execute: (rawUri: unknown, rawTaskId: unknown) =>
        this.togglePlanTask(
          this.resolveSpecUri(rawUri),
          typeof rawTaskId === "string" ? rawTaskId : undefined,
        ),
    });
    commands.registerCommand(SpexrCommands.SPEC_FORCE_STEP, {
      execute: (rawUri: unknown, rawStep: unknown) =>
        this.forceStep(this.resolveSpecUri(rawUri), this.coerceWorkflowStep(rawStep)),
    });
    commands.registerCommand(SpexrCommands.SPEC_UNFORCE_STEP, {
      execute: (rawUri: unknown, rawStep: unknown) =>
        this.unforceStep(this.resolveSpecUri(rawUri), this.coerceWorkflowStep(rawStep)),
    });
  }

  private coerceWorkflowStep(raw: unknown): WorkflowStep | undefined {
    if (typeof raw !== "string") return undefined;
    if (raw in WORKFLOW_STEP_LABEL) return raw as WorkflowStep;
    return undefined;
  }

  private async runWorkflowStep(
    uri: URI | undefined,
    step: WorkflowStep | undefined,
  ): Promise<void> {
    if (!uri || !step) {
      this.messages.warn("Workflow action requires a spec and a step.");
      return;
    }

    try {
      await this.flushDirtyEditor(uri);
      const file = await this.fileService.read(uri);
      const spec = parseSpec(file.value, uri.toString());
      const fsSignals = await this.loadWorkflowSignals(uri, spec.frontmatter.slug);
      const signals = {
        ...fsSignals,
        hasAcceptanceCriteria: hasAuthoredAcceptanceCriteria(spec.acceptanceCriteria),
      };
      const currentStep = resolveCurrentStep(spec.frontmatter, signals);
      const progress = computeProgress(currentStep);
      if (progress.stateByStep[step] === "pending") {
        this.warnDependency(step, currentStep);
        return;
      }

      if (step === "specify") {
        // Open the editor only; specify stays current until acceptance criteria
        // are authored, at which point resolveCurrentStep advances to context.
        // Persisting workflowStep="specify" would pin it and deadlock the flow.
        await this.openSpec(uri);
        return;
      }
      if (step === "context") {
        await this.persistStep(uri, step);
        await this.addSpecContext(uri);
        return;
      }
      if (step === "ship") {
        await this.executeShipSpec(uri, spec);
        return;
      }
      if (step === "validate") {
        await this.executeCheckDrift(uri, spec);
        return;
      }

      const prompt = this.buildWorkflowPrompt(step, spec.frontmatter.slug, spec.raw);
      const folder = await this.agentFolderForSpec(uri);
      if (!folder) return;
      await this.applyStepExpert(step, uri);
      await this.claudeTerminal.ensureStarted(folder.root);
      await this.pasteToAgent(prompt.body);
      await this.claudeTerminal.reveal();
      // Recorded when the prompt is handed to the agent, not when it is submitted: the person presses Enter in the terminal, which nothing here can see.
      await this.persistStep(uri, step);
    } catch (err) {
      console.error("[spexr] runWorkflowStep failed", err);
      this.messages.error(
        `Workflow step failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private warnDependency(target: WorkflowStep, currentStep: WorkflowStep | "done"): void {
    const targetLabel = WORKFLOW_STEP_LABEL[target];
    if (currentStep === "done") {
      this.messages.warn(`Cannot start "${targetLabel}" — spec is already complete.`);
      return;
    }
    const targetIdx = WORKFLOW_STEP_ORDER.indexOf(target);
    const currentIdx = WORKFLOW_STEP_ORDER.indexOf(currentStep);
    const missing = WORKFLOW_STEP_ORDER.slice(currentIdx, targetIdx)
      .map((s) => WORKFLOW_STEP_LABEL[s])
      .join(", ");
    this.messages.warn(
      `Cannot start "${targetLabel}" — complete previous step${missing.includes(",") ? "s" : ""} first: ${missing}.`,
    );
  }

  private async loadWorkflowSignals(
    specUri: URI,
    slug: string,
  ): Promise<{
    hasContext: boolean;
    hasClarifications: boolean;
    hasPlan: boolean;
    driftReport?: DriftReport;
  }> {
    const specsDir = specUri.parent;
    const contextDir = specsDir.resolve(".context").resolve(slug);
    const hasContext = await this.hasAnyEntry(contextDir);
    const hasClarifications = await this.exists(contextDir.resolve("clarifications.md"));
    const hasPlan = (await this.loadPlanTaskCount(contextDir, slug)) > 0;
    const driftReport = await this.loadPersistedDriftReport(contextDir);
    return { hasContext, hasClarifications, hasPlan, ...(driftReport ? { driftReport } : {}) };
  }

  private async loadPlanTaskCount(contextDir: URI, slug: string): Promise<number> {
    try {
      const file = await this.fileService.read(contextDir.resolve("_plan.md"));
      return parseSpecPlan(file.value, slug).tasks.length;
    } catch {
      return 0;
    }
  }

  private async loadPersistedDriftReport(contextDir: URI): Promise<DriftReport | undefined> {
    try {
      const file = await this.fileService.read(contextDir.resolve("_drift.json"));
      const dto = JSON.parse(file.value) as DriftReportDto;
      return {
        specSlug: dto.specSlug,
        checkedAt: dto.checkedAt,
        findings: dto.findings as DriftReport["findings"],
      };
    } catch {
      return undefined;
    }
  }

  private async hasAnyEntry(dir: URI): Promise<boolean> {
    try {
      const stat = await this.fileService.resolve(dir);
      return (stat.children?.length ?? 0) > 0;
    } catch {
      return false;
    }
  }

  /**
   * Fill the launch-profiles preference in from the user's shell aliases, on
   * demand. The same detection runs once at startup; this is how a user re-runs
   * it after changing their shell configuration.
   */
  private async detectLaunchProfiles(): Promise<void> {
    let result: LaunchProfileDetection;
    try {
      result = await this.launchProfiles.detect();
    } catch (err) {
      this.messages.error(
        `Could not read shell profiles: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    if (result.added.length === 0) {
      this.messages.info(
        result.detected.length === 0
          ? "No Claude launch aliases found in your shell configuration."
          : "Every account found in your shell configuration already has a launch profile.",
      );
      return;
    }
    this.messages.info(describeAddedProfiles(result.added));
  }

  /**
   * Change the account SPEXR starts Claude under.
   *
   * The choice only reaches a session at launch, so a running one is left alone
   * rather than being restarted underneath the user: the message says so.
   */
  private async selectClaudeAccount(): Promise<void> {
    const account = await this.claudeTerminal.promptForAccount();
    if (!account) return; // dismissed
    const where = account.profile?.command ?? "claude";
    this.messages.info(`SPEXR will start Claude with ${where}. Restart the session to apply it.`);
  }

  /**
   * The command a launch profile binds to the account the agent runs under, if
   * any. Passed to the backend so a drift check starts Claude the same way the
   * terminals do — a wrapper that a bare `claude` would bypass.
   */
  private launchCommand(): string | undefined {
    const profiles = readLaunchProfiles(this.preferences, this.claudeTerminal.agentRootUri());
    const configDir = this.claudeTerminal.currentConfigDir() ?? DEFAULT_CONFIG_DIR;
    return profileForConfigDir(profiles, configDir)?.command;
  }

  private async persistStep(uri: URI, step: WorkflowStep): Promise<void> {
    try {
      const current = await this.fileService.read(uri);
      const persisted = persistedStateForStep(step);
      const today = new Date().toISOString().slice(0, 10);
      const next = patchFrontmatter(current.value, {
        ...(persisted.status ? { status: persisted.status } : {}),
        workflowStep: persisted.workflowStep,
        updatedAt: today,
      });
      if (next !== current.value) {
        await this.fileService.write(uri, next);
      }
    } catch (err) {
      console.error("[spexr] persistStep failed", err);
    }
  }

  private async executeShipSpec(uri: URI, spec: ReturnType<typeof parseSpec>): Promise<void> {
    if (!this.agentService) {
      this.messages.error("Ship failed: agent backend service unavailable.");
      return;
    }
    const rootUri = this.workspaceRoot();
    if (!rootUri) {
      this.messages.error("Ship failed: no workspace root found.");
      return;
    }
    const root = rootUri.path.toString();
    const { slug, title } = spec.frontmatter;
    const acItems = spec.acceptanceCriteria.map((c) => `**${c.id}** ${c.text}`);

    await this.persistStep(uri, "ship");

    const outcome = await this.agentService.shipSpec(root, slug, title, acItems);

    if (!outcome.ok) {
      const hints: Record<string, string> = {
        "gh-not-found": "Install GitHub CLI: https://cli.github.com",
        "gh-auth": "Run `gh auth login` in your terminal.",
        "no-remote": "Add a git remote: `git remote add origin <url>`.",
        "nothing-to-ship": "Stage or commit your changes first.",
      };
      const hint = hints[outcome.code] ?? "";
      this.messages.error(`Ship failed: ${outcome.message}${hint ? `\n${hint}` : ""}`);
      return;
    }

    await this.persistShipped(uri);
    this.messages.info(`Spec shipped! PR: ${outcome.prUrl}`);
  }

  private async executeCheckDrift(uri: URI, spec: ReturnType<typeof parseSpec>): Promise<void> {
    if (!this.agentService) {
      this.messages.error("Drift check failed: agent backend service unavailable.");
      return;
    }
    const rootUri = this.workspaceRoot();
    if (!rootUri) {
      this.messages.error("Drift check failed: no workspace root found.");
      return;
    }
    const root = rootUri.path.toString();
    const { slug } = spec.frontmatter;

    await this.persistStep(uri, "validate");
    this.messages.info(`Running drift check for ${slug}… (this may take a moment)`);

    let dto: DriftReportDto;
    try {
      dto = await this.agentService.checkDrift(root, slug, spec.raw, this.launchCommand());
    } catch (err) {
      this.messages.error(
        `Drift check failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    const blockCount = dto.findings.filter((f) => f.severity === "block").length;
    const warnCount = dto.findings.filter((f) => f.severity === "warn").length;
    const infoCount = dto.findings.filter((f) => f.severity === "info").length;
    const summary = [
      blockCount > 0 ? `${blockCount} block` : "",
      warnCount > 0 ? `${warnCount} warn` : "",
      infoCount > 0 ? `${infoCount} ok` : "",
    ]
      .filter(Boolean)
      .join(", ");

    if (blockCount > 0) {
      this.messages.error(`Drift check: ${summary}. Fix blocking issues before shipping.`);
    } else if (dto.findings.length === 0) {
      this.messages.info(`Drift check: no issues — spec ${slug} is ready to ship.`);
    } else {
      this.messages.warn(`Drift check: ${summary}. Review warnings before shipping.`);
    }
  }

  private async persistShipped(uri: URI): Promise<void> {
    try {
      const current = await this.fileService.read(uri);
      const today = new Date().toISOString().slice(0, 10);
      const next = patchFrontmatter(current.value, {
        status: "shipped",
        workflowStep: "ship",
        updatedAt: today,
      });
      if (next !== current.value) {
        await this.fileService.write(uri, next);
      }
    } catch (err) {
      console.error("[spexr] persistShipped failed", err);
    }
  }

  private async togglePlanTask(uri: URI | undefined, taskId: string | undefined): Promise<void> {
    if (!uri || !taskId) return;
    try {
      const file = await this.fileService.read(uri);
      const spec = parseSpec(file.value, uri.toString());
      const { slug } = spec.frontmatter;
      const specsDir = uri.parent;
      const planUri = specsDir.resolve(SPEC_CONTEXT_DIR).resolve(slug).resolve("_plan.md");
      await this.flushDirtyEditor(planUri);
      const planFile = await this.fileService.read(planUri);
      const doc = parseSpecPlan(planFile.value, slug);
      const updated = togglePlanTask(doc, taskId);
      await this.fileService.create(planUri, serializeSpecPlan(updated), { overwrite: true });
    } catch (err) {
      this.messages.error(
        `Failed to toggle task: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async forceStep(uri: URI | undefined, step: WorkflowStep | undefined): Promise<void> {
    if (!uri || !step) return;
    try {
      await this.flushDirtyEditor(uri);
      const file = await this.fileService.read(uri);
      const spec = parseSpec(file.value, uri.toString());
      const fsSignals = await this.loadWorkflowSignals(uri, spec.frontmatter.slug);
      const signals = {
        ...fsSignals,
        hasAcceptanceCriteria: hasAuthoredAcceptanceCriteria(spec.acceptanceCriteria),
      };
      const result = forceCompleteStep(spec.frontmatter, signals, step);
      if (!result.ok) {
        this.messages.warn(result.error!);
        return;
      }
      const effective = effectiveCurrentStep(
        { ...spec.frontmatter, forcedSteps: result.forcedSteps },
        signals,
      );
      await this.persistForcedSteps(uri, result.forcedSteps, effective);
    } catch (err) {
      this.messages.error(
        `Failed to force step: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async unforceStep(uri: URI | undefined, step: WorkflowStep | undefined): Promise<void> {
    if (!uri || !step) return;
    try {
      await this.flushDirtyEditor(uri);
      const file = await this.fileService.read(uri);
      const spec = parseSpec(file.value, uri.toString());
      const result = unforceWorkflowStep(spec.frontmatter, step);
      if (!result.ok) {
        this.messages.warn(result.error!);
        return;
      }
      const fsSignals = await this.loadWorkflowSignals(uri, spec.frontmatter.slug);
      const signals = {
        ...fsSignals,
        hasAcceptanceCriteria: hasAuthoredAcceptanceCriteria(spec.acceptanceCriteria),
      };
      const effective = effectiveCurrentStep(
        { ...spec.frontmatter, forcedSteps: result.forcedSteps },
        signals,
      );
      await this.persistForcedSteps(uri, result.forcedSteps, effective);
    } catch (err) {
      this.messages.error(
        `Failed to undo forced step: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Persist the new forcedSteps list, and keep the frontmatter's own
   * `workflowStep` field in sync with the resulting effective step so the two
   * persistence channels don't drift (a reader using only the natural
   * progression then sees the same position the forced overlay computes).
   * When the spec is effectively "done", workflowStep is left untouched —
   * "done" is not a step, and it is derived from status, not workflowStep.
   */
  private async persistForcedSteps(
    uri: URI,
    forcedSteps: readonly WorkflowStep[],
    effective: WorkflowStep | "done",
  ): Promise<void> {
    const current = await this.fileService.read(uri);
    const today = new Date().toISOString().slice(0, 10);
    const next = patchFrontmatter(current.value, {
      forcedSteps: forcedSteps.length > 0 ? forcedSteps : null,
      ...(effective !== "done" ? { workflowStep: effective } : {}),
      updatedAt: today,
    });
    if (next !== current.value) {
      await this.fileService.write(uri, next);
    }
  }

  private buildWorkflowPrompt(
    step: WorkflowStep,
    slug: string,
    specBody: string,
  ): { title: string; body: string } {
    const title = `${WORKFLOW_STEP_LABEL[step]} — ${slug}`;
    const body = WORKFLOW_PROMPTS[step](slug, specBody, "");
    return { title, body };
  }

  registerKeybindings(keybindings: KeybindingRegistry): void {
    keybindings.registerKeybinding({
      command: SpexrCommands.SWITCH_PROJECT.id,
      keybinding: "ctrlcmd+alt+p",
    });
  }

  registerMenus(menus: MenuModelRegistry): void {
    menus.registerMenuAction(CommonMenus.VIEW_VIEWS, {
      commandId: SpexrCommands.CLAUDE_FOCUS.id,
      label: "Agent",
      order: "a_spexr_agent",
    });
    menus.registerMenuAction(CommonMenus.VIEW_LAYOUT, {
      commandId: SpexrCommands.RESET_LAYOUT.id,
      label: "Reset Layout",
      order: "z_spexr_reset",
    });
    menus.registerMenuAction(CommonMenus.VIEW_LAYOUT, {
      commandId: SpexrCommands.MEMORY_LINK.id,
      label: "Link project memory to agent",
      order: "z_spexr_memory_link",
    });
    menus.registerMenuAction(CommonMenus.VIEW_LAYOUT, {
      commandId: SpexrCommands.MEMORY_UNLINK.id,
      label: "Unlink project memory from agent",
      order: "z_spexr_memory_unlink",
    });
    menus.registerMenuAction(CommonMenus.VIEW_LAYOUT, {
      commandId: SpexrCommands.MEMORY_RESOLVE_CONFLICT.id,
      label: "Resolve memory link conflict",
      order: "z_spexr_memory_resolve",
    });
  }

  private async deleteSpec(uri: URI | undefined): Promise<void> {
    if (!uri) {
      this.messages.warn("Delete spec requires a file URI.");
      return;
    }
    const filename = uri.path.base;
    const contextDir = this.specContextDirFor(uri);
    const hasContext = contextDir ? await this.exists(contextDir) : false;

    const detail =
      hasContext && contextDir
        ? `Also deletes context folder ${this.workspacePath(contextDir)}/. This cannot be undone.`
        : "This cannot be undone.";
    const confirmed = await new ConfirmDialog({
      title: `Delete ${filename}?`,
      msg: detail,
      ok: "Delete",
      cancel: "Cancel",
    }).open();
    if (!confirmed) return;

    try {
      await this.fileService.delete(uri, { useTrash: false, recursive: false });
      if (contextDir && hasContext) {
        await this.fileService.delete(contextDir, { useTrash: false, recursive: true });
      }
      this.messages.info(`Deleted ${filename}.`);
    } catch (err) {
      console.error("[spexr] deleteSpec failed", err);
      this.messages.error(
        `Delete spec failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async toggleClaudeExpand(): Promise<void> {
    await this.claudeTerminal.toggleExpand();
  }

  private async linkMemory(): Promise<void> {
    const root = this.agentRoot();
    if (!root) {
      this.messages.warn("Open a workspace before linking project memory.");
      return;
    }
    const workspaceRoot = root.path.toString();
    await this.claudeTerminal.linkMemory(workspaceRoot);
    this.messages.info("Project memory linked to Claude agent.");
  }

  private async unlinkMemory(): Promise<void> {
    const root = this.agentRoot();
    if (!root) {
      this.messages.warn("Open a workspace before unlinking project memory.");
      return;
    }
    const workspaceRoot = root.path.toString();
    const configDir = this.claudeTerminal.currentConfigDir();
    const slug = workspaceRoot.replace(/[^a-zA-Z0-9]/g, "-");
    const configRoot = configDir ?? "~/.claude";
    const target = `${configRoot}/projects/${slug}/memory`;
    const confirmed = await new ConfirmDialog({
      title: "Unlink project memory?",
      msg: [
        `This removes the link at ${target} so the Claude session for this account`,
        `stops reading ${workspaceRoot}/docs/memory.`,
        "Your memory files are NOT deleted — only the symlink is removed.",
        "You can re-link anytime.",
      ].join(" "),
      ok: "Unlink",
      cancel: "Cancel",
      maxWidth: 480,
    }).open();
    if (!confirmed) return;
    await this.claudeTerminal.unlinkMemory(workspaceRoot);
    this.messages.info("Project memory unlinked from Claude agent.");
  }

  private async resolveMemoryConflict(): Promise<void> {
    const root = this.agentRoot();
    if (!root) {
      this.messages.warn("Open a workspace before resolving a memory conflict.");
      return;
    }
    const workspaceRoot = root.path.toString();
    const configDir = this.claudeTerminal.currentConfigDir();
    const slug = workspaceRoot.replace(/[^a-zA-Z0-9]/g, "-");
    const configRoot = configDir ?? "~/.claude";
    const target = `${configRoot}/projects/${slug}/memory`;
    const confirmed = await new ConfirmDialog({
      title: "Resolve memory link conflict?",
      msg: [
        `Claude already keeps memory at ${target}.`,
        "Resolving moves that existing folder aside to a timestamped backup",
        "(nothing is deleted) and links SPEXR's docs/memory in its place.",
        "You can merge the backup manually afterwards.",
      ].join(" "),
      ok: "Resolve & link",
      cancel: "Cancel",
      maxWidth: 480,
    }).open();
    if (!confirmed) return;
    await this.claudeTerminal.resolveMemoryConflict(workspaceRoot);
    this.messages.info("Project memory linked. Any existing memory was backed up alongside it.");
  }

  /**
   * Activate the expert mapped to a workflow step before handing off to the
   * agent. Falls back to the base agent when the mapped expert is not installed
   * or the step maps to no expert. No-ops when the desired persona is already
   * active so an in-flight session is not needlessly relaunched. Everything is
   * decided in the spec's own folder, which is where the step then runs.
   */
  private async applyStepExpert(step: WorkflowStep, specUri: URI): Promise<void> {
    const rootUri = this.specRootUri(specUri);
    const root = rootUri ? new URI(rootUri) : undefined;
    const mapped = WORKFLOW_STEP_EXPERT[step];
    const desired =
      mapped && root && (await this.isExpertInstalled(mapped, root)) ? mapped : undefined;
    if (desired === this.claudeTerminal.activeExpertId(rootUri)) return;
    if (!desired) {
      await this.claudeTerminal.deactivateExpert(rootUri);
      return;
    }
    const dto = await this.findMarketplaceExpert(desired);
    if (!dto) return;
    await this.claudeTerminal.startWithExpert(
      { id: dto.id, name: dto.name, icon: dto.icon },
      rootUri,
    );
  }

  private async isExpertInstalled(id: string, root: URI): Promise<boolean> {
    return this.exists(agentsDir(root).resolve(`${id}.md`));
  }

  /** The workspace folders an expert's persona file is installed in. */
  private async foldersWithExpert(id: string): Promise<URI[]> {
    const roots = this.workspaceRoots();
    const installed = await Promise.all(roots.map((root) => this.isExpertInstalled(id, root)));
    return roots.filter((_, i) => installed[i]);
  }

  /**
   * The folder the agent (or an expert file) should use, asking only when the
   * workspace has several candidates. `among` narrows the choice to folders
   * that have the expert installed; the folder of the file being edited is
   * offered first. `undefined` means no folder is open or the pick was
   * dismissed.
   */
  private async pickAgentFolder(
    placeHolder: string,
    among?: readonly URI[],
  ): Promise<URI | undefined> {
    const roots = this.workspaceRoots();
    const hint = rootContaining(roots, this.editorManager.currentEditor?.editor.uri);
    const choice = chooseAgentRoot({
      roots: roots.map((r) => r.toString()),
      ...(among ? { among: among.map((r) => r.toString()) } : {}),
      ...(hint ? { hint: hint.toString() } : {}),
    });
    if (choice.kind === "none") return undefined;
    if (choice.kind === "root") return new URI(choice.root);
    const ordered = choice.preselect
      ? [choice.preselect, ...choice.candidates.filter((c) => c !== choice.preselect)]
      : choice.candidates;
    const items: RootPick[] = ordered.map((c) => {
      const root = new URI(c);
      return {
        label: root.path.base,
        description:
          c === choice.preselect ? `${root.path.toString()} — current file` : root.path.toString(),
        root,
      };
    });
    const picked = await this.quickInput.pick<RootPick>(items, { placeHolder });
    return picked?.root;
  }

  /** The folder the side agent runs in (or would, if started now). */
  private agentRoot(): URI | undefined {
    const uri = this.claudeTerminal.agentRootUri();
    return uri ? new URI(uri) : undefined;
  }

  /**
   * The folder a spec action runs the agent in: the spec's own. When that
   * means restarting an agent running in another folder, the user confirms
   * first; `undefined` means they cancelled and the action should stop.
   */
  private async agentFolderForSpec(uri: URI): Promise<{ root: string | undefined } | undefined> {
    return this.agentFolderFor(this.specRootUri(uri), "this spec");
  }

  /** {@link agentFolderForSpec} for any folder: `what` names the work in the question. */
  private async agentFolderFor(
    target: string | undefined,
    what: string,
  ): Promise<{ root: string | undefined } | undefined> {
    const running = this.claudeTerminal.runningRootUri();
    if (!movesAgent(running, target)) return { root: target };
    const from = new URI(running!).path.base;
    const to = new URI(target!).path.base;
    const confirmed = await new ConfirmDialog({
      title: "Restart the agent in another folder?",
      msg: `The agent is running in ${from}. Restart it in ${to} for ${what}?`,
      ok: `Restart in ${to}`,
      cancel: "Cancel",
      maxWidth: 480,
    }).open();
    return confirmed ? { root: target } : undefined;
  }

  /**
   * Hand a TODO item to the agent, in the folder its TODO.md belongs to
   * (spec 0017). With experts installed there, the local decision model picks
   * one: a confident pick is used as is; otherwise the user chooses from the
   * experts ranked by the model, keeps the agent as it is, or cancels.
   */
  private async workOnTodo(rootUri: string, item: TodoHandoff): Promise<void> {
    try {
      const folder = await this.agentFolderFor(rootUri, "this TODO item");
      if (!folder) return;
      const experts = await this.installedExperts(new URI(rootUri));
      const decision = await this.decideExpert([item.title, item.details].join("\n"), experts);
      const route = routeTodo(
        decision,
        experts.map((e) => e.id),
      );
      let expert: ExpertAgentDto | undefined;
      let note = "";
      if (route.kind === "auto") {
        expert = experts.find((e) => e.id === route.expertId);
        note = ` (${Math.round(route.confidence * 100)}% sure)`;
      } else if (route.kind === "ask") {
        const picked = await this.pickExpert(route, experts);
        if (picked === "cancel") return;
        expert = picked === "keep" ? undefined : picked;
      }
      if (expert) {
        const started = await this.claudeTerminal.startWithExpert(
          { id: expert.id, name: expert.name, icon: expert.icon },
          rootUri,
        );
        if (!started) return;
      } else {
        await this.claudeTerminal.ensureStarted(rootUri);
      }
      await this.pasteToAgent(buildTodoHandoff(item));
      await this.claudeTerminal.reveal();
      // Which expert the decision model picked is not in the paste's own toast.
      if (expert) this.messages.info(`Pasted for ${expert.name}${note}.`);
    } catch (err) {
      console.error("[spexr] workOnTodo failed", err);
      this.messages.error(
        `Work on this failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Ask the decision model which installed expert fits a task; undefined when it cannot say. */
  private async decideExpert(
    task: string,
    experts: readonly ExpertAgentDto[],
  ): Promise<Decision | undefined> {
    if (!this.decisions || experts.length === 0) return undefined;
    const progress = await this.messages.showProgress({
      text: "Choosing an expert for this item…",
    });
    try {
      return await this.decisions.decide(task, {
        type: "choice",
        instructions: "Which expert should take this task?",
        options: experts.map((e) => e.id),
        descriptions: Object.fromEntries(
          experts.map((e) => [e.id, e.routingDescription ?? `${e.name}: ${e.description}`]),
        ),
      });
    } catch {
      return undefined;
    } finally {
      progress.cancel();
    }
  }

  /**
   * The picker shown when the model is unsure or could not decide: experts in
   * the route's order (the model's pick first), with their probability when
   * there is one, and a way to keep the agent as it is. Escape cancels.
   */
  private async pickExpert(
    route: Extract<ReturnType<typeof routeTodo>, { kind: "ask" }>,
    experts: readonly ExpertAgentDto[],
  ): Promise<ExpertAgentDto | "keep" | "cancel"> {
    type Pick = QuickPickItem & { readonly expert?: ExpertAgentDto };
    const items: Pick[] = [];
    for (const option of route.options) {
      const expert = experts.find((e) => e.id === option.id);
      if (!expert) continue;
      const share =
        option.probability === undefined ? "" : `${Math.round(option.probability * 100)}% · `;
      items.push({ label: expert.name, description: `${share}${expert.description}`, expert });
    }
    items.push({ label: "Keep the agent as it is" });
    const picked = await this.quickInput.pick<Pick>(items, {
      placeHolder:
        route.preselect === undefined
          ? "Which expert should take this item?"
          : "Which expert should take this item? The local model was not sure.",
    });
    if (!picked) return "cancel";
    return picked.expert ?? "keep";
  }

  /** The experts installed in a folder (its docs/agents/*.md), as catalog entries. */
  private async installedExperts(root: URI): Promise<ExpertAgentDto[]> {
    const ids = await this.installedExpertIds(root);
    if (ids.length === 0 || !this.agentService) return [];
    try {
      const catalog = await this.agentService.listMarketplaceExperts();
      return ids
        .map((id) => catalog.find((e) => e.id === id))
        .filter((e): e is ExpertAgentDto => !!e);
    } catch {
      return [];
    }
  }

  /** Ids of the experts installed in a folder (its docs/agents/*.md). */
  private async installedExpertIds(root: URI): Promise<string[]> {
    try {
      const stat = await this.fileService.resolve(agentsDir(root));
      return (stat.children ?? [])
        .filter((c) => c.isFile && c.name.endsWith(".md"))
        .map((c) => c.name.replace(/\.md$/, ""));
    } catch {
      return [];
    }
  }

  /** The workspace folder (URI string) holding a spec. */
  private specRootUri(uri: URI): string | undefined {
    return rootContaining(this.workspaceRoots(), uri)?.toString();
  }

  private async findMarketplaceExpert(id: string): Promise<ExpertAgentDto | undefined> {
    if (!this.agentService) return undefined;
    try {
      const all = await this.agentService.listMarketplaceExperts();
      return all.find((e) => e.id === id);
    } catch {
      return undefined;
    }
  }

  private isExpertDto(raw: unknown): raw is ExpertAgentDto {
    return (
      typeof raw === "object" &&
      raw !== null &&
      typeof (raw as ExpertAgentDto).id === "string" &&
      typeof (raw as ExpertAgentDto).systemPrompt === "string"
    );
  }

  private async addExpert(raw: unknown): Promise<void> {
    if (this.workspaceRoots().length === 0) {
      this.messages.warn("Open a workspace before adding an expert.");
      return;
    }
    if (!this.isExpertDto(raw)) {
      this.messages.warn("Add expert requires an expert definition.");
      return;
    }
    const root = await this.pickAgentFolder(`Workspace folder to add ${raw.name} to`);
    if (!root) return;
    try {
      const dir = agentsDir(root);
      await this.ensureDir(dir);
      const fileUri = dir.resolve(`${raw.id}.md`);
      const content = serializeExpertFile({
        id: raw.id,
        name: raw.name,
        icon: raw.icon,
        color: raw.color,
        systemPrompt: raw.systemPrompt,
        ...(raw.model ? { model: raw.model } : {}),
      });
      await this.fileService.create(fileUri, content, { overwrite: true });
      this.messages.info(`Added expert ${raw.name} to ${root.path.base}.`);
    } catch (err) {
      console.error("[spexr] addExpert failed", err);
      this.messages.error(`Add expert failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async removeExpert(id: string | undefined): Promise<void> {
    if (this.workspaceRoots().length === 0 || !id) {
      this.messages.warn("Remove expert requires a workspace and an expert id.");
      return;
    }
    const root = await this.pickAgentFolder(
      `Workspace folder to remove "${id}" from`,
      await this.foldersWithExpert(id),
    );
    if (!root) return;
    const fileUri = agentsDir(root).resolve(`${id}.md`);
    const confirmed = await new ConfirmDialog({
      title: `Remove expert "${id}"?`,
      msg: "This deletes the persona file from docs/agents/. You can add it again from the marketplace.",
      ok: "Remove",
      cancel: "Cancel",
      maxWidth: 480,
    }).open();
    if (!confirmed) return;
    try {
      await this.fileService.delete(fileUri, { useTrash: false, recursive: false });
      const active =
        this.preferences.get<string>(SPEXR_EXPERTS_ACTIVE_ID_PREFERENCE, "", root.toString()) ?? "";
      if (active === id) {
        await this.preferences.set(
          SPEXR_EXPERTS_ACTIVE_ID_PREFERENCE,
          "",
          PreferenceScope.Folder,
          root.toString(),
        );
      }
      this.messages.info(`Removed expert "${id}".`);
    } catch (err) {
      console.error("[spexr] removeExpert failed", err);
      this.messages.error(
        `Remove expert failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async startExpert(raw: unknown): Promise<void> {
    if (!this.isExpertDto(raw)) {
      this.messages.warn("Start expert requires an expert definition.");
      return;
    }
    const root = await this.pickAgentFolder(
      `Workspace folder to start ${raw.name} in`,
      await this.foldersWithExpert(raw.id),
    );
    if (!root) return;
    try {
      const started = await this.claudeTerminal.startWithExpert(
        { id: raw.id, name: raw.name, icon: raw.icon },
        root.toString(),
      );
      if (!started) return; // no session to announce, and nothing to type into
      this.messages.info(`Started session as ${raw.name}.`);
      if (raw.kickoffPrompt) await this.sendKickoff(raw.kickoffPrompt);
    } catch (err) {
      console.error("[spexr] startExpert failed", err);
      this.messages.error(
        `Start expert failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Re-run an expert's kickoff prompt against the already-running session. */
  private async kickoffExpert(raw: unknown): Promise<void> {
    if (!this.isExpertDto(raw) || !raw.kickoffPrompt) {
      this.messages.warn("This expert has no kickoff prompt.");
      return;
    }
    try {
      await this.claudeTerminal.reveal();
      await this.sendKickoff(raw.kickoffPrompt);
    } catch (err) {
      console.error("[spexr] kickoffExpert failed", err);
      this.messages.error(
        `Run kickoff failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async sendKickoff(prompt: string): Promise<void> {
    await this.pasteToAgent(prompt);
  }

  /**
   * Put a prompt in the running agent's input, for the person to send.
   *
   * The prompt is built from workspace content (a spec, a TODO, a check's
   * output), which a cloned repository controls. So it goes in as one bracketed
   * paste through the shared sanitiser (common/terminal-paste.ts: no escape
   * can become a key, such as Shift+Tab) and is never followed by an Enter:
   * the person reads it and presses Enter in the terminal, which is brought
   * forward. Nothing is pasted in a workspace that is not trusted.
   */
  private async pasteToAgent(prompt: string): Promise<void> {
    await this.claudeTerminal.whenReady();
    if (!(await this.claudeTerminal.isTrusted())) {
      this.messages.info("Trust this workspace to send prompts to the agent.");
      return;
    }
    this.claudeTerminal.pasteIntoAgent(prompt);
    await this.claudeTerminal.reveal();
    this.messages.info("Pasted into the agent: press Enter in the terminal to send.");
  }

  private async deactivateExpert(): Promise<void> {
    try {
      const started = await this.claudeTerminal.deactivateExpert();
      if (!started) return;
      this.messages.info("Expert deactivated. Running the base agent.");
    } catch (err) {
      console.error("[spexr] deactivateExpert failed", err);
      this.messages.error(
        `Deactivate expert failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async resetLayout(): Promise<void> {
    try {
      await this.shellLayout.resetLayout();
      this.messages.info("Layout reset to defaults.");
    } catch (err) {
      console.error("[spexr] resetLayout failed", err);
      this.messages.error(
        `Reset layout failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Persist the open editor for `uri` when it holds unsaved changes, so a
   * following disk read or agent rewrite sees the user's latest content instead
   * of a stale dirty buffer (and the editor reloads cleanly afterwards).
   */
  private async flushDirtyEditor(uri: URI): Promise<void> {
    const widget = this.editorManager.all.find((w) => w.editor.uri.isEqual(uri));
    if (widget?.saveable.dirty) {
      await widget.saveable.save();
    }
  }

  private async handoffSpec(uri: URI | undefined): Promise<void> {
    if (!uri) {
      this.messages.warn("Spec handoff requires a spec file URI.");
      return;
    }
    try {
      await this.flushDirtyEditor(uri);
      const content = await this.fileService.read(uri);
      const slug = uri.path.base.replace(/\.md$/, "");
      const contextDir = uri.parent.resolve(SPEC_CONTEXT_DIR).resolve(slug);
      const { contextFiles, links } = await this.loadSpecContext(contextDir);
      const payload = buildSpecHandoff({ specBody: content.value, contextFiles, links });
      const folder = await this.agentFolderForSpec(uri);
      if (!folder) return;
      await this.claudeTerminal.ensureStarted(folder.root);
      await this.pasteToAgent(payload);
      await this.claudeTerminal.reveal();
    } catch (err) {
      console.error("[spexr] handoffSpec failed", err);
      this.messages.error(
        `Spec handoff failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async loadSpecContext(
    contextDir: URI,
  ): Promise<{ contextFiles: ContextFileEntry[]; links: ContextLink[] }> {
    const contextFiles: ContextFileEntry[] = [];
    let links: ContextLink[] = [];
    try {
      const stat = await this.fileService.resolve(contextDir);
      for (const child of stat.children ?? []) {
        if (!child.isFile) continue;
        if (child.name === "_links.md") {
          try {
            const f = await this.fileService.read(child.resource);
            links = parseLinksFile(f.value);
          } catch {
            /* skip malformed */
          }
          continue;
        }
        try {
          const f = await this.fileService.read(child.resource);
          contextFiles.push({
            name: child.name,
            content: f.value,
            sizeBytes: new TextEncoder().encode(f.value).length,
            mtimeMs: child.mtime ?? 0,
          });
        } catch {
          // Unreadable / binary
          contextFiles.push({
            name: child.name,
            content: null,
            sizeBytes: child.size ?? 0,
            mtimeMs: child.mtime ?? 0,
          });
        }
      }
    } catch {
      /* context dir absent — backward compat */
    }
    return { contextFiles, links };
  }

  private async retrospectiveSpec(uri: URI | undefined): Promise<void> {
    if (!uri) {
      this.messages.warn("Spec retrospective requires a spec file URI.");
      return;
    }
    try {
      await this.flushDirtyEditor(uri);
      const content = await this.fileService.read(uri);
      const spec = parseSpec(content.value, uri.toString());
      const prompt = RETROSPECTIVE_PROMPT(spec.frontmatter.slug, spec.raw);
      const folder = await this.agentFolderForSpec(uri);
      if (!folder) return;
      await this.claudeTerminal.ensureStarted(folder.root);
      await this.pasteToAgent(prompt);
      await this.claudeTerminal.reveal();
    } catch (err) {
      console.error("[spexr] retrospectiveSpec failed", err);
      this.messages.error(
        `Spec retrospective failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Hand the spec's current validation findings to the agent so it can correct
   * the document. The findings come from the panel rather than a fresh lint, so
   * the agent is asked to fix exactly what the user is looking at.
   */
  private async fixSpecLint(
    uri: URI | undefined,
    findings: readonly SpecLintFixFinding[],
  ): Promise<void> {
    if (!uri) {
      this.messages.warn("Fixing spec findings requires a spec file URI.");
      return;
    }
    if (findings.length === 0) {
      this.messages.info("No spec validation findings to fix.");
      return;
    }
    try {
      // The agent reads the file rather than a copy in the prompt, so unsaved
      // edits have to reach disk first.
      await this.flushDirtyEditor(uri);
      const prompt = buildSpecLintFixPrompt({ path: this.workspacePath(uri), findings });
      const folder = await this.agentFolderForSpec(uri);
      if (!folder) return;
      await this.claudeTerminal.ensureStarted(folder.root);
      await this.pasteToAgent(prompt);
      await this.claudeTerminal.reveal();
    } catch (err) {
      console.error("[spexr] fixSpecLint failed", err);
      this.messages.error(
        `Spec fix handoff failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async openSpec(uri: URI | undefined): Promise<void> {
    if (!uri) {
      this.messages.warn("Open spec requires a file URI.");
      return;
    }
    try {
      await this.editorManager.open(uri, { mode: "activate", preview: false });
    } catch (err) {
      console.error("[spexr] openSpec failed", err);
      this.messages.error(`Open spec failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Reveal the resources panel for `uri` only when it is not already visible —
   * so adding from inside the panel does not re-trigger a reveal on top of it.
   */
  private async ensureSpecResourcesVisible(uri: URI): Promise<void> {
    if (this.specResourcesView.tryGetWidget()?.isVisible) return;
    await this.revealSpecResources(uri);
  }

  /** Reveal the bottom-panel resources view for the spec being opened. */
  private async revealSpecResources(uri: URI): Promise<void> {
    const title = await this.specTitle(uri);
    const widget = await this.specResourcesView.openView({ activate: false, reveal: true });
    await widget.showFor(uri.toString(), title);
  }

  /**
   * Toggle the linked-resources panel from the editor toolbar: close it when
   * visible, otherwise reveal it loaded with the active spec's resources. It
   * never opens the add picker — adding is done from inside the panel.
   */
  private async toggleSpecResources(uri: URI | undefined): Promise<void> {
    const widget = this.specResourcesView.tryGetWidget();
    if (widget?.isVisible) {
      widget.close();
      return;
    }
    if (uri) {
      await this.revealSpecResources(uri);
    } else {
      await this.specResourcesView.openView({ activate: true, reveal: true });
    }
  }

  /** Re-read the resources panel after a context change that may not emit a file operation. */
  private async refreshSpecResources(): Promise<void> {
    await this.specResourcesView.tryGetWidget()?.refresh();
  }

  private async specTitle(uri: URI): Promise<string> {
    try {
      const file = await this.fileService.read(uri);
      const spec = parseSpec(file.value, uri.toString());
      if (spec.frontmatter.title) return spec.frontmatter.title;
    } catch {
      // Fall back to the filename below.
    }
    return uri.path.base;
  }

  private async addSpecContext(uri: URI | undefined): Promise<void> {
    if (!uri) {
      this.messages.warn("Add context requires a spec URI.");
      return;
    }
    const contextDir = this.specContextDirFor(uri);
    if (!contextDir) {
      this.messages.warn("Spec filename must match NNNN-slug.md inside a workspace folder.");
      return;
    }
    await this.ensureSpecResourcesVisible(uri);
    const choice = await this.quickInput.pick(
      [
        { label: "From file…", description: "Copy local files into the spec context folder" },
        { label: "From URL…", description: "Append a link to _links.md" },
      ],
      { placeHolder: "Add spec context" },
    );
    if (!choice) return;

    await this.ensureDir(contextDir);

    if (choice.label === "From file…") {
      await this.addContextFromFiles(contextDir);
    } else {
      await this.addContextFromUrl(contextDir);
    }
    await this.refreshSpecResources();
  }

  /**
   * Open a linked resource. Copied files open in the editor; links are already
   * rendered as anchors in the panel, so only the file case is handled here.
   */
  private async openSpecContext(ref: SpecResourceRef | undefined): Promise<void> {
    if (!ref) {
      this.messages.warn("Open resource requires a resource reference.");
      return;
    }
    if (ref.kind !== "file") return;
    const dir = this.resourceContextDir(ref.specUri);
    if (!dir) return;
    const target = this.safeChild(dir, ref.label);
    if (!target) return;
    try {
      await this.editorManager.open(target, { mode: "activate", preview: false });
    } catch (err) {
      console.error("[spexr] openSpecContext failed", err);
      this.messages.error(
        `Open resource failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Remove a linked resource: delete the copied file, or drop its line from
   * `_links.md` for a link. Confirms first since the deletion is permanent.
   */
  private async removeSpecContext(ref: SpecResourceRef | undefined): Promise<void> {
    if (!ref) {
      this.messages.warn("Remove resource requires a resource reference.");
      return;
    }
    const dir = this.resourceContextDir(ref.specUri);
    if (!dir) {
      this.messages.warn("Open a workspace before removing a resource.");
      return;
    }
    const confirmed = await new ConfirmDialog({
      title: `Remove "${ref.label}"?`,
      msg:
        ref.kind === "file"
          ? "This deletes the file from the spec context folder. This cannot be undone."
          : "This removes the link from _links.md. This cannot be undone.",
      ok: "Remove",
      cancel: "Cancel",
      maxWidth: 480,
    }).open();
    if (!confirmed) return;

    try {
      if (ref.kind === "file") {
        const target = this.safeChild(dir, ref.label);
        if (!target) {
          this.messages.warn("Invalid resource name.");
          return;
        }
        await this.fileService.delete(target, { useTrash: false, recursive: false });
      } else {
        await this.removeLinkLine(dir.resolve("_links.md"), ref);
      }
      await this.refreshSpecResources();
      this.messages.info(`Removed "${ref.label}".`);
    } catch (err) {
      console.error("[spexr] removeSpecContext failed", err);
      this.messages.error(
        `Remove resource failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Drop the `- [label](href)` line matching the ref from a `_links.md` file. */
  private async removeLinkLine(linksUri: URI, ref: SpecResourceRef): Promise<void> {
    if (!(await this.exists(linksUri))) return;
    const current = await this.fileService.read(linksUri);
    const next = current.value
      .split("\n")
      .filter((line) => {
        const m = line.match(/^-\s*\[([^\]]+)\]\(([^)]+)\)/);
        return !(m && m[1] === ref.label && m[2] === ref.href);
      })
      .join("\n");
    if (next !== current.value) {
      await this.fileService.write(linksUri, next);
    }
  }

  /**
   * Resolve a filename against `dir`, returning the URI only when it stays a
   * direct child — a second guard against path traversal in the resource name.
   */
  private safeChild(dir: URI, filename: string): URI | undefined {
    const child = dir.resolve(filename);
    return child.parent.toString() === dir.toString() ? child : undefined;
  }

  /** Resolve the `.context/<slug>/` folder for the spec a resource belongs to. */
  private resourceContextDir(specUri: string): URI | undefined {
    return this.specContextDirFor(new URI(specUri));
  }

  /** The `.context/<slug>/` folder of a spec, resolved from the spec's own folder. */
  private specContextDirFor(uri: URI): URI | undefined {
    return specContextDirFor(this.workspaceRoots(), uri);
  }

  private resolveResourceRef(raw: unknown): SpecResourceRef | undefined {
    if (!raw || typeof raw !== "object") return undefined;
    const r = raw as Partial<SpecResourceRef>;
    if (typeof r.specUri !== "string" || typeof r.label !== "string") return undefined;
    if (r.kind !== "file" && r.kind !== "link") return undefined;
    // Reject path-traversal in the label — it is resolved against the context
    // dir to locate a file to open/delete, so it must be a bare filename.
    if (/[/\\\x00]/.test(r.label) || r.label === ".." || r.label === ".") return undefined;
    return {
      specUri: r.specUri,
      kind: r.kind,
      label: r.label,
      ...(typeof r.href === "string" ? { href: r.href } : {}),
    };
  }

  private async addContextFromFiles(contextDir: URI): Promise<void> {
    const picked = await this.fileDialog.showOpenDialog({
      title: "Pick context files for the spec",
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: true,
    });
    if (!picked) return;
    const sources = Array.isArray(picked) ? picked : [picked];
    if (sources.length === 0) return;

    const copied: string[] = [];
    for (const source of sources) {
      try {
        const buffer = await this.fileService.readFile(source);
        const target = await this.uniqueTarget(contextDir, source.path.base);
        await this.fileService.createFile(target, buffer.value, { overwrite: false });
        copied.push(target.path.base);
      } catch (err) {
        console.error("[spexr] addContextFromFiles failed for", source.toString(), err);
        this.messages.error(
          `Could not copy ${source.path.base}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (copied.length > 0) {
      this.messages.info(`Added ${copied.length} context file(s): ${copied.join(", ")}`);
    }
  }

  private async addContextFromUrl(contextDir: URI): Promise<void> {
    const url = await this.quickInput.input({
      prompt: "Context URL (https://…)",
      placeHolder: "https://example.com/brief",
      validateInput: (value) =>
        URL_RE.test(value.trim())
          ? Promise.resolve(undefined)
          : Promise.resolve("Enter a valid http(s) URL."),
    });
    if (!url) return;
    const label = await this.quickInput.input({
      prompt: "Short label (optional)",
      placeHolder: "Customer kickoff brief",
    });
    if (label === undefined) return;

    const linksUri = contextDir.resolve("_links.md");
    const today = new Date().toISOString().slice(0, 10);
    const display = label.trim().length > 0 ? label.trim() : url.trim();
    const line = `- [${display}](${url.trim()}) — ${today}\n`;
    await this.appendOrCreate(linksUri, "# Context links\n\n", line);
    this.messages.info(`Added link to ${linksUri.path.base}`);
  }

  private async appendOrCreate(uri: URI, header: string, line: string): Promise<void> {
    if (await this.exists(uri)) {
      const current = await this.fileService.read(uri);
      const next = current.value.endsWith("\n")
        ? current.value + line
        : current.value + "\n" + line;
      await this.fileService.write(uri, next);
      return;
    }
    await this.fileService.create(uri, header + line);
  }

  private async uniqueTarget(dir: URI, filename: string): Promise<URI> {
    let target = dir.resolve(filename);
    if (!(await this.exists(target))) return target;
    const dot = filename.lastIndexOf(".");
    const stem = dot > 0 ? filename.slice(0, dot) : filename;
    const ext = dot > 0 ? filename.slice(dot) : "";
    let i = 2;
    while (true) {
      target = dir.resolve(`${stem}-${i}${ext}`);
      if (!(await this.exists(target))) return target;
      i += 1;
    }
  }

  private async ensureDir(uri: URI): Promise<void> {
    if (!(await this.exists(uri))) {
      await this.fileService.createFolder(uri);
    }
  }

  private specSlug(uri: URI): string | undefined {
    const match = uri.path.base.match(SPEC_FILE_RE);
    if (!match) return undefined;
    return `${match[1]}-${match[2]}`;
  }

  isSpecUri(uri: URI | undefined): boolean {
    return uri !== undefined && locateSpec(this.workspaceRoots(), uri) !== undefined;
  }

  resolveSpecUri(raw: unknown): URI | undefined {
    if (raw instanceof URI) return raw;
    if (typeof raw === "string") return new URI(raw);
    if (raw && typeof raw === "object") {
      const widget = raw as { getResourceUri?: () => URI | undefined };
      if (typeof widget.getResourceUri === "function") {
        return widget.getResourceUri();
      }
      const candidate = String(raw);
      if (candidate.startsWith("file:")) return new URI(candidate);
    }
    return undefined;
  }

  private async createSpec(): Promise<void> {
    try {
      const root = await this.resolveSpecTarget();
      if (!root) return;

      const slug = await this.quickInput.input({
        prompt: "Spec slug (lowercase, hyphens, e.g. user-onboarding)",
        placeHolder: "user-onboarding",
        validateInput: (value) =>
          SLUG_RE.test(value)
            ? Promise.resolve(undefined)
            : Promise.resolve("Use lowercase letters, digits, and hyphens only."),
      });
      if (!slug) return;

      const title = await this.quickInput.input({
        prompt: "Spec title (human-readable)",
        placeHolder: "User onboarding flow",
      });
      if (title === undefined) return;

      const number = await this.nextSpecNumber(root.uri);
      const padded = number.toString().padStart(4, "0");
      const filename = `${padded}-${slug}.md`;
      const fileUri = specsDir(root.uri).resolve(filename);
      const today = new Date().toISOString().slice(0, 10);
      const content = SPEC_TEMPLATE(`${padded}-${slug}`, title || slug, today);

      await this.scaffoldSpexrDir(root.uri);
      await this.fileService.create(fileUri, content, { overwrite: false });
      this.messages.info(`Created ${filename}`);

      if (root.openAfter) {
        this.workspace.open(root.uri);
      } else {
        await this.openSpec(fileUri);
      }
    } catch (err) {
      console.error("[spexr] createSpec failed", err);
      this.messages.error(
        `Create spec failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Which folder hosts the new spec.
   *
   * With several workspace folders the first one is no longer an answer, only a
   * guess. The folder of the file being edited is the better one and needs no
   * prompt; when nothing is open, or it sits outside every folder, ask.
   */
  private async resolveSpecTarget(): Promise<{ uri: URI; openAfter: boolean } | undefined> {
    const roots = this.workspaceRoots();
    if (roots.length === 1) return { uri: roots[0]!, openAfter: false };
    if (roots.length > 1) {
      const active = rootContaining(roots, this.editorManager.currentEditor?.editor.uri);
      if (active) return { uri: active, openAfter: false };
      const chosen = await this.pickSpecRoot(roots);
      return chosen ? { uri: chosen, openAfter: false } : undefined;
    }

    const picked = await this.fileDialog.showOpenDialog({
      title: "Select folder to host the new spec",
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
    });
    if (!picked || Array.isArray(picked)) return undefined;
    return { uri: picked, openAfter: true };
  }

  /**
   * Load another project in this window, picked from the sessions on the
   * Darkfactory wall and Theia's recent workspaces.
   *
   * The pick is deliberately explicit: the desktop app reuses the window, so
   * every switch costs a reload — the placeholder says so.
   */
  private async switchProject(): Promise<void> {
    const targets = await this.projectSwitch.listTargets();
    if (targets.length === 0) {
      this.messages.info("No other project to switch to yet.");
      return;
    }
    const items: ProjectPick[] = targets.map((target) => ({
      label: target.name,
      description: target.path,
      // Spread rather than an `undefined` value: `exactOptionalPropertyTypes` is on.
      ...(target.sessions > 0
        ? { detail: `${target.sessions} agent session${target.sessions > 1 ? "s" : ""} running` }
        : {}),
      path: target.path,
    }));
    const choice = await this.quickInput.pick<ProjectPick>(items, {
      placeHolder: "Switch project (reloads the window)",
    });
    if (!choice) return;
    this.projectSwitch.switchTo(choice.path);
  }

  private async newProject(): Promise<void> {
    const folder = await this.fileDialog.showOpenDialog({
      title: "Select folder for new SPEXR project",
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
    });
    if (!folder || Array.isArray(folder)) return;

    const target = folder;
    await this.scaffoldSpexrDir(target);
    await this.claudeTerminal.linkMemory(target.path.toString());
    await this.workspace.open(target);
  }

  private async scaffoldSpexrDir(root: URI): Promise<void> {
    const memDir = memoryDir(root);
    const spcsDir = specsDir(root);
    if (!(await this.exists(memDir))) {
      await this.fileService.createFolder(memDir);
    }
    if (!(await this.exists(spcsDir))) {
      await this.fileService.createFolder(spcsDir);
    }
    const indexUri = memDir.resolve("MEMORY.md");
    if (!(await this.exists(indexUri))) {
      await this.fileService.create(indexUri, "# MEMORY\n\nIndex of project memory entries.\n");
    }
    await this.seedDefaultExperts(root);
  }

  /**
   * Install the default expert personas (all catalog experts except the ones in
   * {@link DEFAULT_EXCLUDED_EXPERTS}) into `docs/agents/` on first scaffold.
   *
   * Only seeds when the agents directory does not yet exist, so personas the
   * user later removes are not silently re-created on the next scaffold call.
   */
  private async seedDefaultExperts(root: URI): Promise<void> {
    if (!this.agentService) return;
    const dir = agentsDir(root);
    if (await this.exists(dir)) return;
    try {
      const catalog = await this.agentService.listMarketplaceExperts();
      await this.ensureDir(dir);
      for (const e of catalog) {
        if (DEFAULT_EXCLUDED_EXPERTS.has(e.id)) continue;
        const fileUri = dir.resolve(`${e.id}.md`);
        await this.fileService.create(
          fileUri,
          serializeExpertFile({
            id: e.id,
            name: e.name,
            icon: e.icon,
            color: e.color,
            systemPrompt: e.systemPrompt,
            ...(e.model ? { model: e.model } : {}),
          }),
          { overwrite: false },
        );
      }
    } catch (err) {
      console.error("[spexr] seedDefaultExperts failed", err);
    }
  }

  private async exists(uri: URI): Promise<boolean> {
    try {
      await this.fileService.resolve(uri);
      return true;
    } catch {
      return false;
    }
  }

  /** Ask which workspace folder should host the new spec. */
  private async pickSpecRoot(roots: readonly URI[]): Promise<URI | undefined> {
    const items: RootPick[] = roots.map((root) => ({
      label: root.path.base,
      description: root.path.toString(),
      root,
    }));
    const choice = await this.quickInput.pick<RootPick>(items, {
      placeHolder: "Workspace folder for the new spec",
    });
    return choice?.root;
  }

  /** Path of `uri` relative to its own workspace folder, else its filename. */
  private workspacePath(uri: URI): string {
    const root = rootContaining(this.workspaceRoots(), uri);
    return root?.relative(uri)?.toString() ?? uri.path.base;
  }

  private workspaceRoot(): URI | undefined {
    const roots = this.workspace.tryGetRoots();
    const first = roots[0];
    return first ? first.resource : undefined;
  }

  private workspaceRoots(): URI[] {
    return this.workspace.tryGetRoots().map((root) => root.resource);
  }

  private async nextSpecNumber(root: URI): Promise<number> {
    const spcsDir = specsDir(root);
    try {
      const stat = await this.fileService.resolve(spcsDir);
      const used = (stat.children ?? [])
        .map((c) => c.name.match(/^(\d{4})-/)?.[1])
        .filter((s): s is string => Boolean(s))
        .map((s) => parseInt(s, 10));
      return used.length === 0 ? 1 : Math.max(...used) + 1;
    } catch {
      return 1;
    }
  }

  private async addMemory(): Promise<void> {
    try {
      const root = this.workspaceRoot();
      if (!root) {
        this.messages.warn("Open a workspace before adding a memory.");
        return;
      }

      const typeChoice = await this.quickInput.pick(
        MEMORY_TYPES.map((t) => ({ label: t, description: MEMORY_TYPE_DESCRIPTIONS[t] })),
        { placeHolder: "Pick the memory type" },
      );
      if (!typeChoice) return;
      const type = typeChoice.label as MemoryType;

      const name = await this.quickInput.input({
        prompt: "Memory name (short, human-readable)",
        placeHolder: "User role + preferences",
        validateInput: (value) =>
          value.trim().length > 0
            ? Promise.resolve(undefined)
            : Promise.resolve("Name cannot be empty."),
      });
      if (!name) return;

      const description = await this.quickInput.input({
        prompt: "One-line description (used to decide relevance later)",
        placeHolder: "Senior backend engineer, prefers terse review comments",
        validateInput: (value) =>
          value.trim().length > 0
            ? Promise.resolve(undefined)
            : Promise.resolve("Description cannot be empty."),
      });
      if (!description) return;

      await this.scaffoldSpexrDir(root);
      const memDir = memoryDir(root);
      const slug = this.slugify(name);
      const filename = `${type}-${slug}.md`;
      const fileUri = await this.uniqueTarget(memDir, filename);
      const content = MEMORY_TEMPLATE(name.trim(), description.trim(), type);
      await this.fileService.create(fileUri, content, { overwrite: false });

      await this.appendToMemoryIndex(memDir, {
        title: name.trim(),
        file: fileUri.path.base,
        hook: description.trim(),
      });

      this.messages.info(`Created memory ${fileUri.path.base}.`);
      await this.openMemory(fileUri);
    } catch (err) {
      console.error("[spexr] addMemory failed", err);
      this.messages.error(`Add memory failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async openMemory(uri: URI | undefined): Promise<void> {
    if (!uri) {
      this.messages.warn("Open memory requires a file URI.");
      return;
    }
    try {
      await this.editorManager.open(uri, { mode: "activate", preview: false });
    } catch (err) {
      console.error("[spexr] openMemory failed", err);
      this.messages.error(
        `Open memory failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async deleteMemory(uri: URI | undefined): Promise<void> {
    if (!uri) {
      this.messages.warn("Delete memory requires a file URI.");
      return;
    }
    const filename = uri.path.base;
    const confirmed = await new ConfirmDialog({
      title: `Delete ${filename}?`,
      msg: "This removes the file and its MEMORY.md index entry. This cannot be undone.",
      ok: "Delete",
      cancel: "Cancel",
    }).open();
    if (!confirmed) return;

    try {
      await this.fileService.delete(uri, { useTrash: false, recursive: false });
      const root = this.workspaceRoot();
      if (root) {
        await this.removeFromMemoryIndex(memoryDir(root), filename);
      }
      this.messages.info(`Deleted memory ${filename}.`);
    } catch (err) {
      console.error("[spexr] deleteMemory failed", err);
      this.messages.error(
        `Delete memory failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  isMemoryUri(uri: URI | undefined): boolean {
    if (!uri) return false;
    const root = this.workspaceRoot();
    if (!root) return false;
    if (uri.scheme !== root.scheme) return false;
    const memoryRoot = memoryDir(root).toString() + "/";
    if (!uri.toString().startsWith(memoryRoot)) return false;
    return uri.path.base.endsWith(".md") && uri.path.base !== "MEMORY.md";
  }

  resolveMemoryUri(raw: unknown): URI | undefined {
    if (raw instanceof URI) return raw;
    if (typeof raw === "string") return new URI(raw);
    if (raw && typeof raw === "object") {
      const widget = raw as { getResourceUri?: () => URI | undefined };
      if (typeof widget.getResourceUri === "function") {
        return widget.getResourceUri();
      }
      const candidate = String(raw);
      if (candidate.startsWith("file:")) return new URI(candidate);
    }
    return undefined;
  }

  private slugify(value: string): string {
    return (
      value
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60) || "entry"
    );
  }

  private async appendToMemoryIndex(
    memoryDir: URI,
    entry: { title: string; file: string; hook: string },
  ): Promise<void> {
    const indexUri = memoryDir.resolve("MEMORY.md");
    const line = `- [${entry.title}](${entry.file}) — ${entry.hook}\n`;
    if (!(await this.exists(indexUri))) {
      await this.fileService.create(
        indexUri,
        `# MEMORY\n\nIndex of project memory entries.\n\n${line}`,
      );
      return;
    }
    const current = await this.fileService.read(indexUri);
    const body = current.value.endsWith("\n") ? current.value : current.value + "\n";
    await this.fileService.write(indexUri, body + line);
  }

  private async removeFromMemoryIndex(memoryDir: URI, filename: string): Promise<void> {
    const indexUri = memoryDir.resolve("MEMORY.md");
    if (!(await this.exists(indexUri))) return;
    const current = await this.fileService.read(indexUri);
    const linkPattern = `](${filename})`;
    const next = current.value
      .split("\n")
      .filter((line) => !line.includes(linkPattern))
      .join("\n");
    if (next !== current.value) {
      await this.fileService.write(indexUri, next);
    }
  }
}
