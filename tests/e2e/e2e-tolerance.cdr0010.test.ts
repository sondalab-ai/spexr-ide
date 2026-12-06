import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const launch = vi.hoisted(() => vi.fn());
const fixtureDefs = vi.hoisted(() => ({ current: undefined as any }));

vi.mock("@playwright/test", () => ({
  defineConfig: (c: unknown) => c,
  _electron: { launch },
  test: {
    extend: (defs: unknown) => {
      fixtureDefs.current = defs;
      return { extended: true };
    },
  },
  expect: () => undefined,
}));

vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  const patched = {
    ...actual,
    existsSync: () => true,
    readdirSync: () => ["builtin-ext"],
  };
  return { ...patched, default: patched };
});

const ENV_KEYS = ["GITHUB_ACTIONS"] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  vi.resetModules();
  launch.mockReset();
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("playwright.config.ts", () => {
  it("throws at load when GITHUB_ACTIONS is not 'true'", async () => {
    process.env.GITHUB_ACTIONS = "false";
    await expect(import("./playwright.config")).rejects.toThrow(/GitHub Actions/);
    delete process.env.GITHUB_ACTIONS;
    vi.resetModules();
    await expect(import("./playwright.config")).rejects.toThrow(/GitHub Actions/);
  });

  it("keeps the test directory, testMatch, workers and reporters", async () => {
    process.env.GITHUB_ACTIONS = "true";
    const mod = await import("./playwright.config");
    const cfg = mod.default as any;
    expect(cfg.testDir).toBe("./tests");
    expect(cfg.workers).toBe(1);
    expect(cfg.reporter).toEqual([["list"], ["html", { open: "never" }]]);
    expect(cfg.projects).toHaveLength(1);
    expect(cfg.projects[0].name).toBe("electron");
    expect(cfg.projects[0].testMatch).toBe("**/*.spec.ts");
  });
});

describe("fixtures/app.ts", () => {
  async function load() {
    await import("./fixtures/app");
    return fixtureDefs.current as Record<string, (...a: any[]) => Promise<void>>;
  }

  it("app fixture refuses to run off a GitHub Actions runner", async () => {
    process.env.GITHUB_ACTIONS = "false";
    const defs = await load();
    await expect(defs.app({ workspace: "/ws" }, vi.fn())).rejects.toThrow(/GitHub Actions/);
    expect(launch).not.toHaveBeenCalled();
  });

  it("app fixture launches the same Electron main with the same args, cwd and env", async () => {
    process.env.GITHUB_ACTIONS = "true";
    const close = vi.fn(async () => undefined);
    launch.mockResolvedValue({ close });
    const defs = await load();
    const use = vi.fn(async () => undefined);
    await defs.app({ workspace: "/ws" }, use);
    expect(launch).toHaveBeenCalledTimes(1);
    const opts = launch.mock.calls[0][0];
    const repoRoot = path.resolve(__dirname, "../..");
    expect(opts.cwd).toBe(path.join(repoRoot, "apps/desktop"));
    expect(opts.args).toEqual([path.join(repoRoot, "apps/desktop/src-gen/backend/electron-main.js"), "/ws"]);
    expect(opts.env.THEIA_DEFAULT_PLUGINS).toBe(`local-dir:${path.join(repoRoot, "plugins")}`);
    expect(opts.env.ELECTRON_DISABLE_SECURITY_WARNINGS).toBe("true");
    expect(opts.env.SPEXR_MODEL_DOWNLOAD).toBe("off");
    expect(opts.env.DISPLAY).toBeTruthy();
    expect(opts).not.toHaveProperty("executablePath");
    expect(use).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("page fixture waits for shell, status bar and layout-ready before handing over the page", async () => {
    const waited: string[] = [];
    const page: any = {
      waitForSelector: vi.fn(async (s: string) => {
        waited.push(s);
      }),
      waitForTimeout: vi.fn(async () => undefined),
      waitForFunction: vi.fn(async () => undefined),
      locator: () => ({
        isVisible: async () => false,
        waitFor: async () => undefined,
        click: async () => undefined,
      }),
    };
    const defs = await load();
    let waitedAtUse: string[] = [];
    await defs.page({ app: { firstWindow: async () => page } }, async (p: unknown) => {
      expect(p).toBe(page);
      waitedAtUse = [...waited];
    });
    expect(waitedAtUse).toEqual(
      expect.arrayContaining([".theia-ApplicationShell", "#theia-statusBar", "body[data-spexr-layout-ready]"]),
    );
    expect(waitedAtUse.indexOf("body[data-spexr-layout-ready]")).toBeGreaterThan(
      waitedAtUse.indexOf("#theia-statusBar"),
    );
  });

  it("selectors in sel are unchanged", async () => {
    process.env.GITHUB_ACTIONS = "true";
    const { sel } = await import("./fixtures/app");
    expect(sel.specPanel).toBe(".spexr-spec-panel");
    expect(sel.createBtn).toBe("button:has-text('Create new spec')");
    expect(sel.refreshBtn).toBe("button:has-text('Refresh')");
    expect(sel.specItem).toBe(".spexr-spec-list__item");
    expect(sel.lintWidget).toBe(".spexr-spec-lint-widget");
    expect(sel.tab("Spec")).toBe('.p-TabBar-tab:has-text("Spec")');
    expect(sel.stepItem("done")).toBe(".spexr-stepper__item--done");
    expect(sel.stepBtn("Plan")).toBe('.spexr-stepper__btn:has(.spexr-stepper__label:text("Plan"))');
  });

  it("a visible panel is returned immediately, after one tab activation", async () => {
    const { openLintPanel } = await import("./fixtures/app");
    const evaluate = vi.fn(async () => undefined);
    const waitFor = vi.fn(async () => undefined);
    const page: any = { evaluate, locator: vi.fn(() => ({ waitFor })) };
    await openLintPanel(page);
    expect(page.locator).toHaveBeenCalledWith(".spexr-spec-lint-widget");
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(evaluate.mock.calls[0][1]).toBe("Spec validation");
    expect(waitFor).toHaveBeenCalledTimes(1);
    expect(waitFor.mock.calls[0][0]).toMatchObject({ state: "visible" });
  });
});
