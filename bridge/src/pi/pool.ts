import { resolve } from "node:path";
import { PiRpc, type PiRpcEvent, type PiRpcOptions } from "./rpc";
import { PiSessionIndex, type PiSessionIndexOptions } from "./sessions";

/** Pool and Pi launch settings; storage flags are managed by the pool, not args. */
export type PiPoolOptions = PiSessionIndexOptions & Omit<PiRpcOptions, "cwd" | "onEvent"> & {
  maxProcesses?: number;
  idleMs?: number;
  onEvent?: (sessionId: string, event: PiRpcEvent, rpc: PiRpc) => void;
};

/** Every process slot is occupied by a Pi session doing work. */
export class PiPoolCapacityError extends Error {
  /** Stable error identifier. */
  readonly _tag = "PiPoolCapacityError";

  constructor(readonly maxProcesses: number) {
    super(`Pi process pool is full: all ${maxProcesses} slots are busy`);
  }
}

/** The process pool is shutting down and cannot acquire another session. */
export class PiPoolClosedError extends Error {
  /** Stable error identifier. */
  readonly _tag = "PiPoolClosedError";

  constructor() {
    super("Pi process pool is closed");
  }
}

type LiveSession = { rpc: PiRpc; lastUsed: number; timer?: ReturnType<typeof setTimeout> };

/** Owns live Pi processes; least-recently-used idle sessions make room for new ones. */
export class PiProcessPool {
  /** The session index using the same storage precedence as this pool. */
  readonly sessions: PiSessionIndex;

  #maxProcesses: number;
  #idleMs: number;
  #live = new Map<string, LiveSession>();
  #tail: Promise<unknown> = Promise.resolve();
  #closed?: Promise<void>;

  constructor(private readonly options: PiPoolOptions = {}) {
    this.#maxProcesses = options.maxProcesses ?? 8;
    this.#idleMs = options.idleMs ?? 10 * 60_000;
    if (!Number.isSafeInteger(this.#maxProcesses) || this.#maxProcesses < 1) throw new RangeError("Pi pool maxProcesses must be a positive integer");
    if (!Number.isInteger(this.#idleMs) || this.#idleMs < 1 || this.#idleMs > 2_147_483_647) throw new RangeError("Pi pool idleMs must be a valid positive timer delay");
    this.sessions = new PiSessionIndex(options);
  }

  /** Acquire the ready Pi for this ID; cwd is the session's project directory. */
  acquire(sessionId: string, cwd: string): Promise<PiRpc> {
    return this.#serialize(() => this.#acquire(sessionId, resolve(cwd)));
  }

  /** Stop granting acquisitions and close all live children, including busy sessions. */
  close(): Promise<void> {
    return this.#closed ??= this.#serialize(async () => {
      await Promise.all([...this.#live].map(([id, entry]) => this.#retire(id, entry)));
    });
  }

  async #acquire(sessionId: string, cwd: string): Promise<PiRpc> {
    if (this.#closed) throw new PiPoolClosedError();
    const existing = this.#live.get(sessionId);
    if (existing?.rpc.acceptingRequests) {
      this.#armIdleTimer(sessionId, existing);
      return existing.rpc;
    }
    if (existing) await this.#retire(sessionId, existing);
    const path = await this.sessions.find(sessionId, cwd);
    await this.#makeRoom();

    const rpc: PiRpc = PiRpc.spawn({
      ...this.options, cwd,
      args: [
        ...(this.options.args ?? []),
        ...(this.options.sessionDir ? ["--session-dir", this.options.sessionDir] : []),
        ...(path ? ["--session", path] : ["--session-id", sessionId]),
      ],
      onEvent: (event) => this.options.onEvent?.(sessionId, event, rpc),
    });
    const entry: LiveSession = { rpc, lastUsed: performance.now() };
    this.#live.set(sessionId, entry);
    void rpc.exited.then(() => this.#remove(sessionId, entry));
    rpc.onIdle(() => this.#armIdleTimer(sessionId, entry));
    await rpc.ready;
    return rpc;
  }

  async #makeRoom(): Promise<void> {
    if (this.#live.size < this.#maxProcesses) return;
    let candidate: [string, LiveSession] | undefined;
    for (const [id, entry] of this.#live) {
      if (!entry.rpc.acceptingRequests) return this.#retire(id, entry);
      if (!entry.rpc.busy && (!candidate || entry.lastUsed < candidate[1].lastUsed)) candidate = [id, entry];
    }
    if (!candidate) throw new PiPoolCapacityError(this.#maxProcesses);
    await this.#retire(...candidate);
  }

  #armIdleTimer(id: string, entry: LiveSession): void {
    clearTimeout(entry.timer);
    entry.lastUsed = performance.now();
    entry.timer = setTimeout(() => {
      const timer = entry.timer;
      void this.#serialize(async () => {
        if (this.#live.get(id) === entry && entry.timer === timer && !entry.rpc.busy) await this.#retire(id, entry);
      });
    }, this.#idleMs);
    entry.timer.unref();
  }

  async #retire(id: string, entry: LiveSession): Promise<void> {
    this.#remove(id, entry);
    await entry.rpc.close();
  }

  #remove(id: string, entry: LiveSession): void {
    clearTimeout(entry.timer);
    if (this.#live.get(id) === entry) this.#live.delete(id);
  }

  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(operation);
    this.#tail = result.catch(() => {});
    return result;
  }
}
