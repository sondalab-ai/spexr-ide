import { injectable, unmanaged } from "@theia/core/shared/inversify";
import { fork, execFileSync } from "node:child_process";
import { resolveModelsDir, resolveWorkerPath } from "./models-dir.js";
import {
  DEFAULT_GENERATION_MODEL,
  GEN_DTYPE_ENV,
  GEN_MODEL_ENV,
  sameGenerationModel,
  type GenerationModelConfig,
} from "../../common/generation-model.js";
import type {
  DescriptionGenerator,
  PromptedKind,
  WorkerRequest,
  WorkerResponse,
} from "./description-format.js";

/** Minimal surface of the model worker used by the host (for test fakes). */
export interface WorkerLike {
  postMessage(msg: WorkerRequest): void;
  on(event: "message", cb: (msg: WorkerResponse) => void): void;
  on(event: "error" | "exit", cb: (arg: unknown) => void): void;
  terminate(): unknown;
}

let cachedNode: string | null | undefined; // undefined=unresolved, null=none found

/**
 * Absolute path to a real Node binary on PATH, or undefined if none.
 *
 * onnxruntime-node segfaults during inference when the fork runs under
 * `ELECTRON_RUN_AS_NODE` (the Electron binary as Node); the same model runs fine
 * under a genuine Node. So prefer a real Node when one is resolvable (dev launched
 * from a shell), and fall back to Electron-as-Node only when it is not (a packaged
 * app), where the worker may fail and degrade to no summaries.
 */
export function resolveNodeBinary(): string | undefined {
  if (cachedNode !== undefined) return cachedNode ?? undefined;
  try {
    cachedNode =
      execFileSync("node", ["-p", "process.execPath"], {
        encoding: "utf8",
        timeout: 5000,
      }).trim() || null;
  } catch {
    cachedNode = null;
  }
  return cachedNode ?? undefined;
}

/**
 * Env for the forked model worker. A genuine-Node child must NOT inherit
 * ELECTRON_RUN_AS_NODE: the backend itself usually runs as Electron-as-node, so
 * the flag sits in the inherited env even though the child (via `execPath`) is
 * real Node. (The worker's own GPU decision does not trust this flag either —
 * it keys on `process.versions.electron`, which env injection cannot fake.)
 * Electron-as-node children need the flag set instead.
 */
export function buildWorkerEnv(
  base: NodeJS.ProcessEnv,
  realNode: boolean,
  model: GenerationModelConfig,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    SPEXR_MODELS_DIR: resolveModelsDir(),
    [GEN_MODEL_ENV]: model.id,
    [GEN_DTYPE_ENV]: model.dtype,
  };
  if (realNode) delete env.ELECTRON_RUN_AS_NODE;
  else env.ELECTRON_RUN_AS_NODE = "1";
  return env;
}

function defaultWorkerFactory(model: GenerationModelConfig): WorkerLike {
  const node = resolveNodeBinary();
  const env = buildWorkerEnv(process.env, !!node, model);
  console.error(
    `[darkfactory] forking model worker via ${node ?? "electron-as-node"} for ${model.id} (${model.dtype})`,
  );
  const child = fork(resolveWorkerPath(), [], {
    ...(node ? { execPath: node } : {}),
    env,
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  return {
    postMessage: (msg) => void child.send(msg),
    on: (event: "message" | "error" | "exit", cb: (arg: never) => void) =>
      void child.on(event, cb as (arg: unknown) => void),
    terminate: () => child.kill(),
  } as WorkerLike;
}

interface Pending {
  resolve: (value: string | null) => void;
}

/** Give up on the worker only after this many consecutive crashes. */
const MAX_CONSECUTIVE_CRASHES = 3;

/**
 * Drives description generation in a worker thread. Spawns the worker lazily on
 * first use. A worker crash (error/exit) rejects in-flight work and tears the
 * worker down, but the next request respawns it — one crash no longer disables
 * generation forever. Only after {@link MAX_CONSECUTIVE_CRASHES} back-to-back
 * crashes (with no successful result between) does it degrade to null. Crash
 * reasons are logged so the cause (e.g. OOM) is visible in the backend output.
 */
@injectable()
export class WorkerDescriptionGenerator implements DescriptionGenerator {
  private worker: WorkerLike | undefined;
  private failed = false;
  private crashes = 0;
  private disposing = false;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();

  /** Choice the next worker will be spawned with. */
  private model: GenerationModelConfig = DEFAULT_GENERATION_MODEL;
  /** Choice the *running* worker was spawned with, or undefined when none runs. */
  private spawnedWith: GenerationModelConfig | undefined;

  // @unmanaged(): inversify must not try to inject this defaulted factory param.
  constructor(
    @unmanaged()
    private readonly factory: (model: GenerationModelConfig) => WorkerLike = defaultWorkerFactory,
  ) {}

  /**
   * Choose the weights generation runs on. Compares against what the *running*
   * worker was spawned with rather than the last value set, so a preference push
   * that loses the race with a worker already starting still takes effect.
   *
   * A change clears the crash streak: different weights deserve a fresh chance,
   * including after a model that could not load disabled generation.
   */
  setModel(config: GenerationModelConfig): void {
    this.model = config;
    if (this.spawnedWith && !sameGenerationModel(this.spawnedWith, config)) this.restart();
    else if (this.failed) this.reset();
  }

  isAvailable(): boolean {
    return !this.failed;
  }

  generate(relPath: string, content: string): Promise<string | null> {
    const worker = this.ensureWorker();
    if (!worker) return Promise.resolve(null);
    const id = ++this.seq;
    return new Promise<string | null>((resolve) => {
      this.pending.set(id, { resolve });
      worker.postMessage({ id, relPath, content });
    });
  }

  summarize(prompt: string, kind: PromptedKind): Promise<string | null> {
    const worker = this.ensureWorker();
    if (!worker) return Promise.resolve(null);
    const id = ++this.seq;
    return new Promise<string | null>((resolve) => {
      this.pending.set(id, { resolve });
      worker.postMessage({ id, kind, relPath: "", content: prompt });
    });
  }

  dispose(): void {
    this.disposing = true;
    this.worker?.terminate();
    this.worker = undefined;
    this.spawnedWith = undefined;
  }

  /**
   * Tear the worker down so the next request respawns it on the current model.
   *
   * Deliberately not `dispose()`: that latches `disposing`, which would make
   * every later crash invisible — in-flight promises would never resolve and the
   * crash streak would stop counting. Here the flag is cleared synchronously,
   * before the terminate-induced `exit` can be delivered.
   */
  private restart(): void {
    this.disposing = true;
    try {
      this.worker?.terminate();
    } finally {
      this.disposing = false;
    }
    for (const entry of this.pending.values()) entry.resolve(null);
    this.pending.clear();
    this.reset();
  }

  private reset(): void {
    this.worker = undefined;
    this.spawnedWith = undefined;
    this.crashes = 0;
    this.failed = false;
  }

  private ensureWorker(): WorkerLike | undefined {
    if (this.failed) return undefined;
    if (!this.worker) {
      try {
        const worker = this.factory(this.model);
        worker.on("message", (msg: WorkerResponse) => this.onMessage(msg));
        worker.on("error", (err) => this.onCrash("error", err));
        worker.on("exit", (code) => this.onCrash("exit", code));
        this.worker = worker;
        this.spawnedWith = this.model;
        console.error("[darkfactory] description worker started");
      } catch (err) {
        console.error("[darkfactory] description worker failed to spawn:", err);
        this.fail();
        return undefined;
      }
    }
    return this.worker;
  }

  private onMessage(msg: WorkerResponse): void {
    if (msg.type === "done") this.crashes = 0; // a real result clears the crash streak
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    entry.resolve(msg.type === "done" ? msg.text : null);
  }

  /**
   * Handle a worker `error`/`exit`. `error` fires first and nulls the worker, so
   * the following `exit` is ignored; a self-initiated `terminate()` is ignored too.
   * In-flight work resolves null and the worker is dropped so the next request
   * respawns it — unless the crash streak hits the cap.
   */
  private onCrash(kind: "error" | "exit", info: unknown): void {
    if (this.disposing) return; // our own terminate()
    if (!this.worker && kind === "exit") return; // already handled via the preceding "error"
    this.crashes++;
    console.error(
      `[darkfactory] description worker ${kind} (crash ${this.crashes}/${MAX_CONSECUTIVE_CRASHES}):`,
      info,
    );
    for (const entry of this.pending.values()) entry.resolve(null);
    this.pending.clear();
    this.worker = undefined;
    this.spawnedWith = undefined;
    if (this.crashes >= MAX_CONSECUTIVE_CRASHES) {
      console.error("[darkfactory] too many description-worker crashes; disabling local model");
      this.failed = true;
    }
  }

  private fail(): void {
    this.failed = true;
    for (const entry of this.pending.values()) entry.resolve(null);
    this.pending.clear();
    this.worker = undefined;
    this.spawnedWith = undefined;
  }
}
