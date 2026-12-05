import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const browserDir = fileURLToPath(new URL("..", import.meta.url));
const read = (rel: string): string => readFileSync(browserDir + rel, "utf8");

const dialogsDir = browserDir + "dialogs/";
const dialogFiles = (): Array<[string, string]> =>
  existsSync(dialogsDir)
    ? readdirSync(dialogsDir)
        .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
        .map((f): [string, string] => [f, readFileSync(dialogsDir + f, "utf8")])
    : [];

const helperSources = (): string[] =>
  dialogFiles()
    .filter(([, s]) => /\bdissolveIn\b/.test(s) && /\bdissolveOut\b/.test(s))
    .map(([, s]) => s);

describe("CDR-0005 shared dialog motion helper", () => {
  it("lives under dialogs/ and imports dissolveIn/dissolveOut from @spexr/ui-kit/motion", () => {
    const srcs = helperSources();
    expect(srcs.length).toBeGreaterThan(0);
    const s = srcs[0];
    expect(s).toMatch(/from\s*["']@spexr\/ui-kit\/motion["']/);
    expect(s).toMatch(/dissolveIn\(\s*\w+\s*,\s*["']dialog["']/);
    expect(s).toMatch(/await\s+dissolveOut\(\s*\w+\s*,\s*["']dialog["']/);
    expect(s).toContain(".dialogBlock");
  });

  it("awaits the out phase before super.close() disposes", () => {
    const s = helperSources()[0] ?? "";
    const out = s.search(/dissolveOut\(/);
    const close = s.search(/super\.close\(/);
    expect(out).toBeGreaterThanOrEqual(0);
    expect(close).toBeGreaterThan(out);
  });

  it("is implemented once: dissolveIn is called only in the helper", () => {
    const callers = dialogFiles().filter(([, s]) => /\bdissolveIn\(/.test(s));
    expect(callers.length).toBe(1);
    const about = read("about/spexr-about-dialog.tsx");
    expect(about).not.toMatch(/dissolveIn\(|dissolveOut\(/);
  });

  it("SpexrAboutDialog uses the shared helper", () => {
    const about = read("about/spexr-about-dialog.tsx");
    expect(about).toMatch(/from\s*["']\.\.\/dialogs\//);
  });

  it("SpexrConfirmDialog extends ConfirmDialog and uses the shared helper", () => {
    const hit = dialogFiles().find(([, s]) => /class\s+SpexrConfirmDialog\s+extends\s+ConfirmDialog/.test(s));
    expect(hit).toBeDefined();
    expect(hit![1]).not.toMatch(/dissolveIn\(/);
    expect(hit![1]).toMatch(/from\s*["']\.\/[\w.-]+["']/);
  });
});

describe("CDR-0005 call sites construct SpexrConfirmDialog", () => {
  const SITES: Array<[string, number]> = [
    ["commands/spexr-commands-contribution.ts", 7],
    ["scm/git-commands-contribution.ts", 3],
    ["search/smart-search-widget.tsx", 1],
    ["views/spec-workflow-stepper.tsx", 1],
  ];
  for (const [rel, n] of SITES) {
    it(`${rel} constructs SpexrConfirmDialog ${n}x and never ConfirmDialog`, () => {
      const s = read(rel);
      expect(s).not.toMatch(/new\s+ConfirmDialog\b/);
      expect(s.match(/new\s+SpexrConfirmDialog\b/g)?.length ?? 0).toBe(n);
    });
  }
});
