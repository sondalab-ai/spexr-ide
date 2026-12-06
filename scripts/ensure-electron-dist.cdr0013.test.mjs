import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const scriptSource = path.join(here, "ensure-electron-dist.js");
const VERSION = "1.2.3";

function binaryPath() {
  if (process.platform === "darwin") return "Electron.app/Contents/MacOS/Electron";
  if (process.platform === "win32") return "electron.exe";
  return "electron";
}

let sandbox;
let cache;

function run() {
  return spawnSync(process.execPath, [path.join(sandbox, "scripts", "ensure-electron-dist.js")], {
    env: { ...process.env, ELECTRON_CACHE: cache },
    encoding: "utf8",
  });
}

beforeEach(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "ensure-electron-"));
  cache = path.join(sandbox, "cache");
  fs.mkdirSync(cache);
  fs.mkdirSync(path.join(sandbox, "scripts"));
  fs.copyFileSync(scriptSource, path.join(sandbox, "scripts", "ensure-electron-dist.js"));
  const electron = path.join(sandbox, "node_modules", "electron");
  fs.mkdirSync(electron, { recursive: true });
  fs.writeFileSync(path.join(electron, "package.json"), JSON.stringify({ version: VERSION }));
});

afterEach(() => {
  fs.rmSync(sandbox, { recursive: true, force: true });
});

describe("ensure-electron-dist", () => {
  it("does nothing when dist/version matches the installed version", () => {
    const electron = path.join(sandbox, "node_modules", "electron");
    fs.mkdirSync(path.join(electron, "dist"));
    fs.writeFileSync(path.join(electron, "dist", "version"), VERSION);
    fs.writeFileSync(path.join(electron, "path.txt"), binaryPath());
    const marker = path.join(electron, "dist", "marker");
    fs.writeFileSync(marker, "x");
    const r = run();
    expect(r.status).toBe(0);
    expect(fs.existsSync(marker)).toBe(true);
    expect(r.stdout).not.toContain("re-extracting");
  });

  it("only warns and exits 0 when dist is missing and no archive is cached", () => {
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stderr + r.stdout).toContain("no cached archive");
    expect(fs.existsSync(path.join(sandbox, "node_modules", "electron", "path.txt"))).toBe(false);
  });

  it("re-extracts dist and writes path.txt from a cached archive", () => {
    const src = path.join(sandbox, "payload");
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, "version"), VERSION);
    const bin = path.join(src, binaryPath());
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(bin, "bin");
    const zipDir = path.join(cache, "hash1");
    fs.mkdirSync(zipDir);
    const zip = path.join(zipDir, `electron-v${VERSION}-${process.platform}-${process.arch}.zip`);
    try {
      if (process.platform === "darwin") {
        execFileSync("ditto", ["-c", "-k", src, zip]);
      } else {
        execFileSync("zip", ["-qr", zip, "."], { cwd: src });
      }
    } catch {
      return; // no archiver available on this machine
    }
    const r = run();
    expect(r.status).toBe(0);
    const electron = path.join(sandbox, "node_modules", "electron");
    expect(fs.readFileSync(path.join(electron, "dist", "version"), "utf8")).toBe(VERSION);
    expect(fs.readFileSync(path.join(electron, "path.txt"), "utf8")).toBe(binaryPath());
  });

  it("keeps the postinstall script unchanged", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    expect(pkg.scripts.postinstall).toBe("node scripts/ensure-electron-dist.js");
  });
});
