import { ContainerModule } from "@theia/core/shared/inversify";
import { CommandContribution, MenuContribution } from "@theia/core";
import {
  bindViewContribution,
  FrontendApplicationContribution,
  KeybindingContribution,
  OpenHandler,
  WidgetFactory,
} from "@theia/core/lib/browser";
import { TabBarToolbarContribution } from "@theia/core/lib/browser/shell/tab-bar-toolbar";
import { ColorContribution } from "@theia/core/lib/browser/color-application-contribution";
import { PreferenceContribution } from "@theia/core/lib/common/preferences/preference-schema";
import { WebSocketConnectionProvider } from "@theia/core/lib/browser/messaging/ws-connection-provider";
import { SpexrCommandsContribution } from "./commands/spexr-commands-contribution.js";
import { SpexrProjectSwitchService } from "./project/spexr-project-switch-service.js";
import { SpexrSpecEditorToolbarContribution } from "./views/spec-editor-toolbar-contribution.js";
import { SpexrAgentTerminalToolbarContribution } from "./views/agent-terminal-toolbar-contribution.js";
import { SpexrSpecRelationsContribution } from "./spec/spec-relations-contribution.js";
import { SpexrSpecViewContribution, SPEC_VIEW_ID } from "./views/spec-view-contribution.js";
import { SpexrSpecWidget } from "./views/spec-widget.js";
import { SpexrMemoryViewContribution, MEMORY_VIEW_ID } from "./views/memory-view-contribution.js";
import { SpexrMemoryWidget } from "./views/memory-widget.js";
import {
  SpexrExpertsViewContribution,
  EXPERTS_VIEW_ID,
} from "./views/experts-view-contribution.js";
import { SpexrExpertsWidget } from "./views/experts-widget.js";
import { SpexrTodoViewContribution, TODO_VIEW_ID } from "./todo/todo-view-contribution.js";
import { SpexrTodoWidget } from "./todo/todo-widget.js";
import {
  AgentPaneViewContribution,
  AGENT_PANE_VIEW_ID,
} from "./agent-pane/agent-pane-view-contribution.js";
import { AgentPaneWidget } from "./agent-pane/agent-pane-widget.js";
import { SpexrOutlineViewContribution } from "./shell/spexr-outline-contribution.js";
import { OutlineViewContribution } from "@theia/outline-view/lib/browser/outline-view-contribution";
import {
  SpexrSpecResourcesViewContribution,
  SPEC_RESOURCES_VIEW_ID,
} from "./views/spec-resources-view-contribution.js";
import { SpexrSpecResourcesWidget } from "./views/spec-resources-widget.js";
import {
  SpexrSpecLintViewContribution,
  SPEC_LINT_VIEW_ID,
} from "./views/spec-lint-view-contribution.js";
import { SpexrSpecLintWidget } from "./views/spec-lint-widget.js";
import { SpexrSpecCompanionPanelsContribution } from "./views/spec-companion-panels-contribution.js";
import { SpexrSpecPreviewWidget, SPEC_PREVIEW_VIEW_ID } from "./views/spec-preview-widget.js";
import { SpexrSpecPreviewContribution } from "./views/spec-preview-contribution.js";
import { SpexrSpecExternalReloadContribution } from "./views/spec-external-reload-contribution.js";
import {
  SpexrWelcomeViewContribution,
  WELCOME_VIEW_ID,
} from "./views/welcome-view-contribution.js";
import { SpexrWelcomeWidget } from "./views/welcome-widget.js";
import { SpexrShellLayoutContribution } from "./shell/spexr-shell-layout-contribution.js";
import { SpexrPanelTitleContribution } from "./shell/panel-title-contribution.js";
import { SpexrRevealOnRestore } from "./shell/reveal-on-restore.js";
import { SpexrApplicationShell } from "./shell/island-shell.js";
import { ElectronMainMenuFactory } from "@theia/core/lib/electron-browser/menu/electron-main-menu-factory";
import { SpexrElectronMainMenuFactory } from "./shell/menu-keycaps-factory.js";
import { SpexrLitIslandContribution } from "./shell/lit-island-contribution.js";
import { SpexrEditorAnchorContribution } from "./shell/editor-anchor-contribution.js";
import { ApplicationShell } from "@theia/core/lib/browser/shell/application-shell";
import { ScmContribution } from "@theia/scm/lib/browser/scm-contribution";
import { SpexrBootstrapContribution } from "./bootstrap/spexr-bootstrap-contribution.js";
import { SpexrTrustRevocationContribution } from "./darkfactory/trust-revocation-contribution.js";
import { AgentFollowHub } from "./agent-pane/agent-follow-hub.js";
import { SessionsWidget, SESSIONS_VIEW_ID } from "./sessions/sessions-widget.js";
import { SpexrSessionsContribution } from "./sessions/sessions-contribution.js";
import { SpexrAgentsStatusContribution } from "./sessions/agents-status-contribution.js";
import { AgentLogWidget, AGENT_LOG_VIEW_ID } from "./sessions/agent-log-widget.js";
import { AgentLogViewContribution } from "./sessions/agent-log-contribution.js";
import { SpexrInlineDiagnosticsContribution } from "./editor/inline-diagnostics-contribution.js";
import { SpexrTerminalBlocksServiceProxy } from "./terminal/terminal-blocks-service-proxy.js";
import { TERMINAL_BLOCKS_SERVICE_PATH } from "../common/terminal-blocks-protocol.js";
import { SpexrCommandBlocksContribution } from "./terminal/command-blocks-contribution.js";
import { SpexrDefaultLayoutContribution } from "./shell/default-layout-contribution.js";
import { SpexrExplorerChromeContribution } from "./shell/explorer-chrome-contribution.js";
import { applySectionHeaderHeight } from "./shell/section-header-height.js";
import { SpexrThemeContribution } from "./theme/spexr-theme-contribution.js";
import { SpexrColorContribution } from "./theme/spexr-color-contribution.js";
import { SpexrStatusThemeDataContribution } from "./theme/status-theme-data-contribution.js";
import { SpexrMonacoThemeContribution } from "./theme/spexr-monaco-theme-contribution.js";
import { MonacoEditorProvider } from "@theia/monaco/lib/browser/monaco-editor-provider";
import { SpexrMonacoEditorProvider } from "./editor/spexr-monaco-editor-provider.js";
import { SpexrGlyphLane } from "./editor/spexr-glyph-lane-service.js";
import { SpexrGlyphLaneContribution } from "./editor/spexr-glyph-lane-contribution.js";
import { SpexrToastAnnouncer } from "./messages/toast-announcer.js";
import { ClaudeTerminalManager } from "./agent/claude-terminal-manager.js";
import { SpexrLaunchProfilesService } from "./agent/launch-profiles-service.js";
import { SpexrAgentServiceProxy, AGENT_SESSION_SERVICE_PATH } from "./agent/agent-service-proxy.js";
import { SpexrPreferenceContribution } from "./preferences/spexr-preferences.js";
import { SpexrAiSurfaceCurationContribution } from "./shell/ai-surface-curation-contribution.js";
import { SpexrTerminalStyleContribution } from "./terminal/spexr-terminal-style-contribution.js";
import { SpexrFontReadinessContribution } from "./fonts/font-readiness-contribution.js";
import { SpexrProjectTerminalService } from "./terminal/project-terminal-service.js";
import { PreferenceConfigurations } from "@theia/core/lib/common/preferences/preference-configurations";
import { SpexrPreferenceConfigurations } from "./preferences/spexr-preference-configurations.js";
import { AboutDialog } from "@theia/core/lib/browser/about-dialog.js";
import { SpexrAboutDialog } from "./about/spexr-about-dialog.js";
import { SpexrGitScmProvider } from "./scm/git-scm-provider.js";
import { SpexrGitScmRegistry, SpexrGitScmProviderFactory } from "./scm/git-scm-registry.js";
import { ScmRepositoriesRevealView } from "./scm/scm-repositories-reveal.js";
import { ScmCommitWidget } from "@theia/scm/lib/browser/scm-commit-widget";
import { SpexrScmCommitWidget } from "./scm/spexr-scm-commit-widget.js";
import { GitIgnoredDecorationProvider } from "./scm/git-ignored-decoration-provider.js";
import { GitStateDecorationProvider } from "./scm/git-state-decoration-provider.js";
import { SpexrProblemDecorationsProvider } from "./scm/spexr-problem-decorations-provider.js";
import { ProblemDecorationsProvider } from "@theia/markers/lib/browser/problem/problem-decorations-provider";
import { SpexrFileTreeDecoratorAdapter } from "./scm/spexr-file-tree-decorator-adapter.js";
import { FileTreeDecoratorAdapter } from "@theia/filesystem/lib/browser/file-tree/file-tree-decorator-adapter";
import { SpexrGitServiceProxySymbol, GIT_SERVICE_PATH } from "./scm/git-service-proxy.js";
import { SpexrGitClientDispatcher, SpexrGitClientToken } from "./scm/git-client.js";
import { SpexrGitCommandsContribution } from "./scm/git-commands-contribution.js";
import { SpexrBreadcrumbRenderer } from "./editor/spexr-breadcrumb-renderer.js";
import { SpexrBreadcrumbsRenderer } from "./editor/spexr-breadcrumbs-renderer.js";
import { SpexrBreadcrumbMetaService } from "./editor/breadcrumb-meta-service.js";
import { BreadcrumbRenderer } from "@theia/core/lib/browser/breadcrumbs/breadcrumb-renderer";
import { BreadcrumbsRendererFactory } from "@theia/core/lib/browser/breadcrumbs/breadcrumbs-renderer";
import {
  SpexrDebugContribution,
  SpexrExtensionsContribution,
} from "./shell/activity-view-contributions.js";
import { DebugFrontendApplicationContribution } from "@theia/debug/lib/browser/debug-frontend-application-contribution";
import { VSXExtensionsContribution } from "@theia/vsx-registry/lib/browser/vsx-extensions-contribution";
import { SpexrAgentsCountService } from "./titlebar/agents-count-service.js";
import { SpexrAgentBadgeDecorator } from "./agent/agent-badge-decorator.js";
import { TabBarDecorator } from "@theia/core/lib/browser/shell/tab-bar-decorator";
import { StatusBarViewModel } from "@theia/core/lib/browser/status-bar/status-bar-view-model";
import { SpexrStatusBarViewModel } from "./shell/status-bar-view-model.js";
import {
  SpexrBottomPanelContribution,
  SpexrOutputAttach,
} from "./shell/bottom-panel-contribution.js";
import { SpexrOutlineIconTheme } from "./theme/outline-icon-theme.js";
import { IconThemeContribution } from "@theia/core/lib/browser/icon-theme-contribution";
import { LabelProviderContribution } from "@theia/core/lib/browser/label-provider";
import { SpexrSplitToolbarContribution } from "./editor/split-toolbar-contribution.js";
import { SpexrGitToolbarContribution } from "./scm/git-toolbar-contribution.js";
import { GitStatusBarContribution } from "./scm/git-status-bar-contribution.js";
import { ExplorerRepositoryFollow } from "./scm/explorer-repository-follow.js";
import { GitOriginalResourceResolver } from "./scm/git-original-resource.js";
import { ResourceResolver } from "@theia/core/lib/common/resource";
import { SpexrGitBlameDecorator } from "./blame/blame-decorator.js";
import { SpexrGitBlameCommandsContribution } from "./blame/blame-commands-contribution.js";
import {
  SpexrSmartSearchContribution,
  bindSmartSearchWidgetFactory,
} from "./search/smart-search-contribution.js";
import { SmartSearchWidget } from "./search/smart-search-widget.js";
import { SpexrSearchServiceProxy, SEARCH_SERVICE_PATH } from "./search/smart-search-service.js";
import { SpexrGenerationModelContribution } from "./search/generation-model-contribution.js";
import { SpexrDecisionServiceProxy } from "./decision/decision-service-proxy.js";
import { SpexrDecisionModelContribution } from "./decision/decision-model-contribution.js";
import { SpexrDecisionModelStatusBar } from "./decision/decision-model-status-bar.js";
import {
  SpexrResourceServiceProxy,
  SpexrResourceStatusBarContribution,
} from "./resources/resource-status-bar-contribution.js";
import { RESOURCE_SERVICE_PATH } from "../common/resource-protocol.js";
import {
  SpexrPowerSaveContribution,
  SpexrPowerServiceProxy,
} from "./power/power-save-contribution.js";
import { SpexrMotionIdleContribution } from "./power/motion-idle.js";
import { POWER_SERVICE_PATH } from "../common/power-protocol.js";
import { DECISION_SERVICE_PATH } from "../common/decision-protocol.js";
import {
  SpexrSearchClientDispatcher,
  SpexrSearchClientToken,
} from "./search/smart-search-client.js";
import { DescriptionJobStatusBarContribution } from "./search/description-job-status-bar-contribution.js";
import { SpexrDarkfactoryWidget } from "./darkfactory/darkfactory-wall-widget.js";
import { SpexrDarkfactoryViewContribution } from "./darkfactory/darkfactory-view-contribution.js";
import { CardBrowserOpenHandler } from "./darkfactory/card-browser-open-handler.js";
import {
  SpexrDarkfactoryServiceProxy,
  DARKFACTORY_SERVICE_PATH,
} from "./darkfactory/darkfactory-service-proxy.js";
import {
  SpexrDarkfactoryClientDispatcher,
  SpexrDarkfactoryClientToken,
} from "./darkfactory/darkfactory-client.js";
import {
  AGENT_PANE_SERVICE_PATH,
  AgentPaneClientDispatcher,
  AgentPaneServiceProxy,
} from "./agent/agent-pane-client.js";
import {
  SpexrScheduleClientDispatcher,
  SpexrScheduleServiceProxy,
} from "./darkfactory/schedule/schedule-client.js";
import { SCHEDULE_SERVICE_PATH } from "../common/schedule/schedule-protocol.js";
import { SpexrDarkfactoryTerminalManager } from "./darkfactory/darkfactory-terminal-manager.js";
import { SpexrDarkfactorySidebarVisibilityContribution } from "./darkfactory/darkfactory-sidebar-visibility-contribution.js";

/**
 * Frontend contributions for SPEXR. Theia handles DI via Inversify and
 * discovers contributions through these bindings.
 */
export default new ContainerModule((bind, _unbind, isBound, rebind) => {
  // Before any view container makes its layout (section-header-height.ts).
  applySectionHeaderHeight();
  bindViewContribution(bind, SpexrSpecViewContribution);
  bind(SpexrSpecWidget).toSelf();
  bind(WidgetFactory)
    .toDynamicValue((ctx) => ({
      id: SPEC_VIEW_ID,
      createWidget: () => ctx.container.get(SpexrSpecWidget),
    }))
    .inSingletonScope();

  bindViewContribution(bind, SpexrMemoryViewContribution);
  bind(SpexrMemoryWidget).toSelf();
  bind(WidgetFactory)
    .toDynamicValue((ctx) => ({
      id: MEMORY_VIEW_ID,
      createWidget: () => ctx.container.get(SpexrMemoryWidget),
    }))
    .inSingletonScope();

  bindViewContribution(bind, SpexrExpertsViewContribution);
  bind(SpexrExpertsWidget).toSelf();
  bind(WidgetFactory)
    .toDynamicValue((ctx) => ({
      id: EXPERTS_VIEW_ID,
      createWidget: () => ctx.container.get(SpexrExpertsWidget),
    }))
    .inSingletonScope();

  bindViewContribution(bind, SpexrSpecResourcesViewContribution);
  bind(SpexrSpecResourcesWidget).toSelf();
  bind(WidgetFactory)
    .toDynamicValue((ctx) => ({
      id: SPEC_RESOURCES_VIEW_ID,
      createWidget: () => ctx.container.get(SpexrSpecResourcesWidget),
    }))
    .inSingletonScope();

  bindViewContribution(bind, SpexrSpecLintViewContribution);
  bind(SpexrSpecLintWidget).toSelf();
  bind(WidgetFactory)
    .toDynamicValue((ctx) => ({
      id: SPEC_LINT_VIEW_ID,
      createWidget: () => ctx.container.get(SpexrSpecLintWidget),
    }))
    .inSingletonScope();
  bind(SpexrSpecCompanionPanelsContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrSpecCompanionPanelsContribution);

  bind(SpexrSpecPreviewWidget).toSelf();
  bind(WidgetFactory)
    .toDynamicValue((ctx) => ({
      id: SPEC_PREVIEW_VIEW_ID,
      createWidget: () => ctx.container.get(SpexrSpecPreviewWidget),
    }))
    .inSingletonScope();
  bind(SpexrSpecPreviewContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrSpecPreviewContribution);
  bind(CommandContribution).toService(SpexrSpecPreviewContribution);

  bindViewContribution(bind, SpexrWelcomeViewContribution);
  bind(SpexrWelcomeWidget).toSelf();
  bind(WidgetFactory)
    .toDynamicValue((ctx) => ({
      id: WELCOME_VIEW_ID,
      createWidget: () => ctx.container.get(SpexrWelcomeWidget),
    }))
    .inSingletonScope();

  // Lumen islands: the shell areas float as the kit's panes on the canvas, and
  // the one that holds the focus is lit (see shell/islands.ts).
  rebind(ApplicationShell).to(SpexrApplicationShell).inSingletonScope();
  // The status bar keeps Lumen's entries, in Lumen's order (S6d, D14).
  rebind(StatusBarViewModel).to(SpexrStatusBarViewModel).inSingletonScope();
  // Debug and Extensions are not in the default activity bar (S6d, D13).
  rebind(DebugFrontendApplicationContribution).to(SpexrDebugContribution).inSingletonScope();
  rebind(VSXExtensionsContribution).to(SpexrExtensionsContribution).inSingletonScope();
  bind(SpexrLitIslandContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrLitIslandContribution);
  // The editor island's place, for the palette and the toasts that float above it (S5f).
  bind(SpexrEditorAnchorContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrEditorAnchorContribution);

  // Lumen keycaps: a browser menu's shortcut is one kit keycap per key
  // (shell/menu-keycaps-factory.ts). Electron only, where Theia binds the
  // factory; BrowserMainMenuFactory resolves to it.
  if (isBound(ElectronMainMenuFactory)) {
    rebind(ElectronMainMenuFactory).to(SpexrElectronMainMenuFactory).inSingletonScope();
  } else {
    console.warn(
      "spexr: Theia's Electron menu factory is not bound; browser menus keep their shortcuts as text.",
    );
  }

  bind(SpexrShellLayoutContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrShellLayoutContribution);
  bind(SpexrPanelTitleContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrPanelTitleContribution);
  // Views that must stay visible across Theia's Electron-wide shell-layout cache
  // (see reveal-on-restore.ts). Add future default-visible views here, not by
  // special-casing SpexrShellLayoutContribution.
  bind(SpexrRevealOnRestore).toService(SpexrExpertsViewContribution);
  bindViewContribution(bind, SpexrTodoViewContribution);
  bind(SpexrTodoWidget).toSelf();
  bind(WidgetFactory)
    .toDynamicValue((ctx) => ({
      id: TODO_VIEW_ID,
      createWidget: () => ctx.container.get(SpexrTodoWidget),
    }))
    .inSingletonScope();
  bind(SpexrRevealOnRestore).toService(SpexrTodoViewContribution);
  // The agent pane: the right island's first tile, in front on a fresh layout
  // and brought forward once on a saved one (SpexrShellLayoutContribution,
  // agent-pane-migration.ts). The Outline no longer opens by default.
  bindViewContribution(bind, AgentPaneViewContribution);
  bind(AgentPaneWidget).toSelf();
  bind(WidgetFactory)
    .toDynamicValue((ctx) => ({
      id: AGENT_PANE_VIEW_ID,
      createWidget: () => ctx.container.get(AgentPaneWidget),
    }))
    .inSingletonScope();
  // S6j: the Sessions part of the Explorer, the status bar's agents pill and
  // model item, and the Agent log in the bottom panel; they share what the pane
  // follows through AgentFollowHub and the scan through SpexrAgentsCountService.
  bind(AgentFollowHub).toSelf().inSingletonScope();
  bind(SessionsWidget).toSelf();
  bind(WidgetFactory)
    .toDynamicValue((ctx) => ({
      id: SESSIONS_VIEW_ID,
      createWidget: () => ctx.container.get(SessionsWidget),
    }))
    .inSingletonScope();
  bind(SpexrSessionsContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrSessionsContribution);
  bind(SpexrAgentsStatusContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrAgentsStatusContribution);
  bindViewContribution(bind, AgentLogViewContribution);
  bind(FrontendApplicationContribution).toService(AgentLogViewContribution);
  bind(AgentLogWidget).toSelf();
  bind(WidgetFactory)
    .toDynamicValue((ctx) => ({
      id: AGENT_LOG_VIEW_ID,
      createWidget: () => ctx.container.get(AgentLogWidget),
    }))
    .inSingletonScope();
  rebind(OutlineViewContribution).to(SpexrOutlineViewContribution).inSingletonScope();
  bind(SpexrRevealOnRestore).toService(ScmContribution);
  bind(FrontendApplicationContribution).to(SpexrBootstrapContribution).inSingletonScope();
  bind(FrontendApplicationContribution).to(SpexrThemeContribution).inSingletonScope();
  bind(FrontendApplicationContribution).to(SpexrTerminalStyleContribution).inSingletonScope();
  // Holds start-up until Geist Mono is in, so editors and terminals measure it.
  bind(FrontendApplicationContribution).to(SpexrFontReadinessContribution).inSingletonScope();
  bind(ColorContribution).to(SpexrColorContribution).inSingletonScope();
  // Theia's theme data outranks those registry defaults for the light error
  // and the remote status grounds; it gives them up (status-theme-data.ts).
  bind(FrontendApplicationContribution).to(SpexrStatusThemeDataContribution).inSingletonScope();
  // The spexr-dark / spexr-light Monaco and colour themes (the kit's syntax palette).
  bind(FrontendApplicationContribution).to(SpexrMonacoThemeContribution).inSingletonScope();
  // The editor's gutter, sized as the demo's: line numbers end at 38, text starts at 56.
  rebind(MonacoEditorProvider).to(SpexrMonacoEditorProvider).inSingletonScope();
  // The glyph lane is off, and shown where debugging needs it (breakpoints in a model, a running session).
  bind(SpexrGlyphLane).toSelf().inSingletonScope();
  bind(SpexrGlyphLaneContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrGlyphLaneContribution);
  // Theia's toasts have no live region: two of the kit's, said once each.
  bind(FrontendApplicationContribution).to(SpexrToastAnnouncer).inSingletonScope();

  bind(ClaudeTerminalManager).toSelf().inSingletonScope();
  bind(SpexrLaunchProfilesService).toSelf().inSingletonScope();

  bind(SpexrAgentServiceProxy)
    .toDynamicValue((ctx) => {
      const connection = ctx.container.get(WebSocketConnectionProvider);
      return connection.createProxy(AGENT_SESSION_SERVICE_PATH);
    })
    .inSingletonScope();

  bind(SpexrProjectSwitchService).toSelf().inSingletonScope();

  bind(SpexrCommandsContribution).toSelf().inSingletonScope();
  bind(CommandContribution).toService(SpexrCommandsContribution);
  bind(KeybindingContribution).toService(SpexrCommandsContribution);
  bind(MenuContribution).toService(SpexrCommandsContribution);

  bind(SpexrSpecEditorToolbarContribution).toSelf().inSingletonScope();
  bind(TabBarToolbarContribution).toService(SpexrSpecEditorToolbarContribution);

  bind(SpexrAgentTerminalToolbarContribution).toSelf().inSingletonScope();
  bind(TabBarToolbarContribution).toService(SpexrAgentTerminalToolbarContribution);

  bind(SpexrSpecRelationsContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrSpecRelationsContribution);

  bind(SpexrSpecExternalReloadContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrSpecExternalReloadContribution);

  bind(SpexrPreferenceContribution).toSelf().inSingletonScope();
  bind(PreferenceContribution).toService(SpexrPreferenceContribution);

  bind(SpexrPreferenceConfigurations).toSelf().inSingletonScope();
  rebind(PreferenceConfigurations).toService(SpexrPreferenceConfigurations);

  bind(SpexrAiSurfaceCurationContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrAiSurfaceCurationContribution);
  bind(PreferenceContribution).toService(SpexrAiSurfaceCurationContribution);

  bind(SpexrAboutDialog).toSelf();
  rebind(AboutDialog).toService(SpexrAboutDialog);

  // --- Git SCM ---
  bind(SpexrGitClientDispatcher).toSelf().inSingletonScope();
  bind(SpexrGitClientToken).toService(SpexrGitClientDispatcher);
  bind(SpexrGitServiceProxySymbol)
    .toDynamicValue((ctx) => {
      const connection = ctx.container.get(WebSocketConnectionProvider);
      const client = ctx.container.get(SpexrGitClientDispatcher);
      return connection.createProxy(GIT_SERVICE_PATH, client);
    })
    .inSingletonScope();

  // The generate-message action lives inside the commit box; Theia's own widget
  // renders that box, so it is replaced by the subclass that adds the action.
  bind(SpexrScmCommitWidget).toSelf();
  rebind(ScmCommitWidget).toService(SpexrScmCommitWidget);

  // Transient, not a singleton: there is one provider per repository in the
  // workspace, and the registry — which IS the contribution — creates them
  // through the factory as workspace folders come and go.
  bind(SpexrGitScmProvider).toSelf();
  bind(SpexrGitScmProviderFactory).toFactory((ctx) => () => ctx.container.get(SpexrGitScmProvider));
  bind(SpexrGitScmRegistry).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrGitScmRegistry);

  // Bound after `SpexrRevealOnRestore -> ScmContribution` above: the reveal
  // registry runs its views in binding order, and this one needs the SCM view
  // container already attached to reach the part inside it.
  bind(ScmRepositoriesRevealView).toSelf().inSingletonScope();
  bind(SpexrRevealOnRestore).toService(ScmRepositoriesRevealView);

  bind(GitStatusBarContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(GitStatusBarContribution);
  bind(ExplorerRepositoryFollow).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(ExplorerRepositoryFollow);

  // A changed file's colour is its letter's alone (S6b, L7).
  rebind(ProblemDecorationsProvider).to(SpexrProblemDecorationsProvider).inSingletonScope();
  rebind(FileTreeDecoratorAdapter).to(SpexrFileTreeDecoratorAdapter).inSingletonScope();
  bind(GitIgnoredDecorationProvider).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(GitIgnoredDecorationProvider);

  // Bound after GitIgnoredDecorationProvider: DecorationsService#getDecoration
  // returns one entry per registered provider that has a decoration for a URI, in
  // the order registerDecorationsProvider() was called (which follows onStart()
  // call order, itself normally following bind order), and the tree consumes only
  // index [0] — so first-registered would win a collision. In practice this never
  // fires: GitIgnoredDecorationProvider's set comes from `git ls-files -o -i
  // --exclude-standard`, and `-o` (others) restricts it to untracked paths, so a
  // tracked, changed file — the only thing this provider decorates — can never
  // also appear in that set.
  bind(GitStateDecorationProvider).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(GitStateDecorationProvider);

  bind(SpexrGitCommandsContribution).toSelf().inSingletonScope();
  bind(CommandContribution).toService(SpexrGitCommandsContribution);
  bind(MenuContribution).toService(SpexrGitCommandsContribution);

  bind(SpexrGitToolbarContribution).toSelf().inSingletonScope();
  bind(TabBarToolbarContribution).toService(SpexrGitToolbarContribution);
  bind(SpexrBreadcrumbMetaService).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrBreadcrumbMetaService);
  bind(SpexrBreadcrumbsRenderer).toSelf();
  // Theia builds each tab bar's breadcrumbs in a child container that binds its own crumb renderer.
  rebind(BreadcrumbsRendererFactory).toFactory((ctx) => () => {
    const child = ctx.container.createChild();
    child.bind(BreadcrumbRenderer).to(SpexrBreadcrumbRenderer).inSingletonScope();
    return child.get(SpexrBreadcrumbsRenderer);
  });
  bind(SpexrAgentsCountService).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrAgentsCountService);
  bind(SpexrAgentBadgeDecorator).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrAgentBadgeDecorator);
  bind(TabBarDecorator).toService(SpexrAgentBadgeDecorator);
  bind(SpexrBottomPanelContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrBottomPanelContribution);
  bind(TabBarToolbarContribution).toService(SpexrBottomPanelContribution);
  bind(CommandContribution).toService(SpexrBottomPanelContribution);
  bind(SpexrOutputAttach).toSelf().inSingletonScope();
  bind(SpexrOutlineIconTheme).toSelf().inSingletonScope();
  bind(IconThemeContribution).toService(SpexrOutlineIconTheme);
  bind(LabelProviderContribution).toService(SpexrOutlineIconTheme);
  bind(SpexrSplitToolbarContribution).toSelf().inSingletonScope();
  bind(TabBarToolbarContribution).toService(SpexrSplitToolbarContribution);
  bind(CommandContribution).toService(SpexrSplitToolbarContribution);

  bind(GitOriginalResourceResolver).toSelf().inSingletonScope();
  bind(ResourceResolver).toService(GitOriginalResourceResolver);

  // --- Git blame ---
  bind(SpexrGitBlameDecorator).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrGitBlameDecorator);
  bind(SpexrGitBlameCommandsContribution).toSelf().inSingletonScope();
  bind(CommandContribution).toService(SpexrGitBlameCommandsContribution);
  bind(KeybindingContribution).toService(SpexrGitBlameCommandsContribution);
  bind(MenuContribution).toService(SpexrGitBlameCommandsContribution);

  // --- Smart Search ---
  bind(SpexrSearchClientDispatcher).toSelf().inSingletonScope();
  bind(SpexrSearchClientToken).toService(SpexrSearchClientDispatcher);
  bind(SpexrSearchServiceProxy)
    .toDynamicValue((ctx) => {
      const connection = ctx.container.get(WebSocketConnectionProvider);
      const client = ctx.container.get(SpexrSearchClientDispatcher);
      return connection.createProxy(SEARCH_SERVICE_PATH, client);
    })
    .inSingletonScope();
  bind(SpexrGenerationModelContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrGenerationModelContribution);
  bind(SpexrDecisionServiceProxy)
    .toDynamicValue((ctx) => {
      const connection = ctx.container.get(WebSocketConnectionProvider);
      return connection.createProxy(DECISION_SERVICE_PATH);
    })
    .inSingletonScope();
  bind(SpexrDecisionModelStatusBar).toSelf().inSingletonScope();
  bind(SpexrDecisionModelContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrDecisionModelContribution);
  bind(SpexrResourceServiceProxy)
    .toDynamicValue((ctx) => {
      const connection = ctx.container.get(WebSocketConnectionProvider);
      return connection.createProxy(RESOURCE_SERVICE_PATH);
    })
    .inSingletonScope();
  bind(SpexrResourceStatusBarContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrResourceStatusBarContribution);
  bind(SpexrPowerServiceProxy)
    .toDynamicValue((ctx) => {
      const connection = ctx.container.get(WebSocketConnectionProvider);
      return connection.createProxy(POWER_SERVICE_PATH);
    })
    .inSingletonScope();
  bind(SpexrPowerSaveContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrPowerSaveContribution);
  bind(SpexrMotionIdleContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrMotionIdleContribution);
  bindSmartSearchWidgetFactory(bind);
  bind(WidgetFactory)
    .toDynamicValue((ctx) => ({
      id: SmartSearchWidget.ID,
      createWidget: () => ctx.container.get(SmartSearchWidget),
    }))
    .inSingletonScope();
  bind(SpexrSmartSearchContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrSmartSearchContribution);
  bind(CommandContribution).toService(SpexrSmartSearchContribution);
  bind(SpexrExplorerChromeContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrExplorerChromeContribution);
  bind(DescriptionJobStatusBarContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(DescriptionJobStatusBarContribution);

  // --- Darkfactory ---
  bindViewContribution(bind, SpexrDarkfactoryViewContribution);
  // Default-visible tab, pinned alongside Welcome/Specs/Agent across Theia's
  // Electron-wide shell-layout cache (see reveal-on-restore.ts).
  bind(SpexrRevealOnRestore).toService(SpexrDarkfactoryViewContribution);
  bind(SpexrDarkfactoryWidget).toSelf();
  bind(WidgetFactory)
    .toDynamicValue((ctx) => ({
      id: SpexrDarkfactoryWidget.ID,
      createWidget: () => ctx.container.get(SpexrDarkfactoryWidget),
    }))
    .inSingletonScope();
  bind(SpexrDarkfactorySidebarVisibilityContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrDarkfactorySidebarVisibilityContribution);
  bind(SpexrDarkfactoryTerminalManager).toSelf().inSingletonScope();
  bind(CardBrowserOpenHandler).toSelf().inSingletonScope();
  bind(OpenHandler).toService(CardBrowserOpenHandler);
  bind(SpexrProjectTerminalService).toSelf().inSingletonScope();
  bind(SpexrDarkfactoryClientDispatcher).toSelf().inSingletonScope();
  bind(SpexrDarkfactoryClientToken).toService(SpexrDarkfactoryClientDispatcher);
  bind(SpexrDarkfactoryServiceProxy)
    .toDynamicValue((ctx) => {
      const connection = ctx.container.get(WebSocketConnectionProvider);
      const client = ctx.container.get(SpexrDarkfactoryClientDispatcher);
      return connection.createProxy(DARKFACTORY_SERVICE_PATH, client);
    })
    .inSingletonScope();
  bind(AgentPaneClientDispatcher).toSelf().inSingletonScope();
  bind(AgentPaneServiceProxy)
    .toDynamicValue((ctx) => {
      const connection = ctx.container.get(WebSocketConnectionProvider);
      return connection.createProxy(
        AGENT_PANE_SERVICE_PATH,
        ctx.container.get(AgentPaneClientDispatcher),
      );
    })
    .inSingletonScope();
  bind(SpexrScheduleClientDispatcher).toSelf().inSingletonScope();
  bind(SpexrScheduleServiceProxy)
    .toDynamicValue((ctx) => {
      const connection = ctx.container.get(WebSocketConnectionProvider);
      return connection.createProxy(
        SCHEDULE_SERVICE_PATH,
        ctx.container.get(SpexrScheduleClientDispatcher),
      );
    })
    .inSingletonScope();

  bind(SpexrInlineDiagnosticsContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrInlineDiagnosticsContribution);
  bind(SpexrTerminalBlocksServiceProxy)
    .toDynamicValue((ctx) =>
      ctx.container.get(WebSocketConnectionProvider).createProxy(TERMINAL_BLOCKS_SERVICE_PATH),
    )
    .inSingletonScope();
  bind(SpexrCommandBlocksContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrCommandBlocksContribution);

  // Keep last: its onDidInitializeLayout reads the default sizes back and sets
  // the layout's settled mark, so it must come after every contribution that
  // touches the layout (Theia runs onDidInitializeLayout in binding order, one
  // at a time). The shell layout injects it for Reset Layout.
  bind(SpexrTrustRevocationContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrTrustRevocationContribution);
  bind(SpexrDefaultLayoutContribution).toSelf().inSingletonScope();
  bind(FrontendApplicationContribution).toService(SpexrDefaultLayoutContribution);
});
