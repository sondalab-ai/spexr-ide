import { injectable, inject } from "@theia/core/shared/inversify";
import type { FrontendApplicationContribution } from "@theia/core/lib/browser";
import { ThemeService } from "@theia/core/lib/browser/theming";
import { getThemeMode } from "@theia/core/lib/common/theme";
import { PreferenceService } from "@theia/core/lib/common/preferences/preference-service";
import { TerminalService } from "@theia/terminal/lib/browser/base/terminal-service";
import type { TerminalWidget } from "@theia/terminal/lib/browser/base/terminal-widget";
import { TerminalThemeService } from "@theia/terminal/lib/browser/terminal-theme-service";
import { Unicode11Addon } from "xterm-addon-unicode11";
import { readTerminalStyle, terminalKindOf, xtermOptions, xtermTheme } from "./terminal-style.js";
import {
  themeReport,
  trackThemeReports,
  type CsiParserLike,
  type ThemeReportTracker,
} from "./terminal-theme-report.js";
import { enableUnicode11, type XtermUnicodeLike } from "./terminal-unicode.js";

/** The slice of the xterm instance we write to. */
interface XtermLike {
  options: Record<string, unknown> & { theme?: Record<string, string | undefined> };
}

/**
 * Applies the per-family terminal style preferences, switches every terminal
 * to Unicode 11 character widths (see `terminal-unicode`), and tells programs
 * that asked for it when the colour theme changes (see `terminal-theme-report`).
 *
 * Theia styles every terminal from one global source — `TerminalThemeService`
 * for colours and `terminal.integrated.*` for the font — and exposes no seam to
 * vary that per terminal: neither `TerminalWidgetOptions` nor the abstract
 * `TerminalWidget` carries anything about style. The only way to differ is to
 * write the xterm instance's own options, which the widget keeps in a protected
 * `term` field.
 *
 * That is private API and is treated as such: the access is guarded, so a Theia
 * release that renames the field costs us the styling, not a crash.
 *
 * Theia re-applies its global values whenever the colour theme or a terminal
 * preference changes (see `terminal-widget-impl`: the theme listener and the
 * preference handler both assign straight onto `term.options`). Our own values
 * are therefore re-applied *after* those events rather than in place of them,
 * which is what the deferral below is for — listener order is registration
 * order, and widgets created after this contribution would otherwise win.
 */
@injectable()
export class SpexrTerminalStyleContribution implements FrontendApplicationContribution {
  @inject(TerminalService) private readonly terminals!: TerminalService;
  @inject(PreferenceService) private readonly preferences!: PreferenceService;
  @inject(TerminalThemeService) private readonly terminalTheme!: TerminalThemeService;
  @inject(ThemeService) private readonly themeService!: ThemeService;

  private readonly themeReports = new WeakMap<TerminalWidget, ThemeReportTracker>();

  onStart(): void {
    this.terminals.onDidCreateTerminal((widget) => {
      this.useUnicode11(widget);
      this.trackThemeReports(widget);
      this.applyLater(widget);
    });
    for (const widget of this.terminals.all) {
      this.useUnicode11(widget);
      this.trackThemeReports(widget);
    }
    // The report goes out after our colours land: the program answers it by
    // asking xterm for the background, which must already be the new one.
    this.terminalTheme.onDidChange(() =>
      setTimeout(() => (this.applyAll(), this.reportTheme()), 0),
    );
    this.preferences.onPreferenceChanged((event) => {
      if (
        event.preferenceName.startsWith("spexr.terminal.") ||
        event.preferenceName.startsWith("terminal.integrated.")
      ) {
        this.applyLater();
      }
    });
    this.applyAll();
  }

  /** Re-apply after Theia's own handlers for the same event have run. */
  private applyLater(widget?: TerminalWidget): void {
    setTimeout(() => (widget ? this.apply(widget) : this.applyAll()), 0);
  }

  private applyAll(): void {
    for (const widget of this.terminals.all) this.apply(widget);
  }

  private apply(widget: TerminalWidget): void {
    const xterm = this.xtermOf(widget);
    if (!xterm) return;
    const style = readTerminalStyle(
      (key) => this.preferences.get(key),
      terminalKindOf(widget.kind),
    );
    Object.assign(xterm.options, xtermOptions(style));
    const theme = xtermTheme(style, xterm.options.theme ?? {});
    // Assigning a theme redraws, so only do it when a colour is actually set.
    if (theme) xterm.options.theme = theme;
  }

  /** Gives the widget's xterm the emoji widths Claude Code lays out with. */
  private useUnicode11(widget: TerminalWidget): void {
    const term = (widget as unknown as { term?: Partial<XtermUnicodeLike> }).term;
    if (!term || typeof term.loadAddon !== "function" || !term.options) return;
    try {
      enableUnicode11(term as XtermUnicodeLike, () => new Unicode11Addon());
    } catch (err) {
      console.warn("[spexr] could not switch terminal to Unicode 11 widths", err);
    }
  }

  /** Starts watching the widget's xterm for programs that want theme-change reports. */
  private trackThemeReports(widget: TerminalWidget): void {
    const parser = (widget as unknown as { term?: { parser?: Partial<CsiParserLike> } }).term
      ?.parser;
    if (typeof parser?.registerCsiHandler !== "function" || this.themeReports.has(widget)) return;
    this.themeReports.set(widget, trackThemeReports(parser as CsiParserLike));
  }

  /** Sends the current dark/light report to every terminal whose program asked for it. */
  private reportTheme(): void {
    const report = themeReport(getThemeMode(this.themeService.getCurrentTheme().type) === "dark");
    for (const widget of this.terminals.all) {
      if (this.themeReports.get(widget)?.enabled) widget.sendText(report);
    }
  }

  /** The widget's xterm instance, when this Theia still keeps it where we expect. */
  private xtermOf(widget: TerminalWidget): XtermLike | undefined {
    const term = (widget as unknown as { term?: unknown }).term;
    if (!term || typeof term !== "object") return undefined;
    const options = (term as { options?: unknown }).options;
    return options && typeof options === "object" ? (term as XtermLike) : undefined;
  }
}
