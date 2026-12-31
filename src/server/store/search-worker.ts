import { Worker } from "node:worker_threads";
import { resolveDatabasePath } from "./database-path";
import type { RawSearchRecord } from "./messages";

export interface SearchQuery {
  sql: string;
  bindings: (string | number)[];
  cancelled?: Int32Array;
}

interface WorkerReply {
  id: number;
  rows?: RawSearchRecord[];
  error?: string;
}

interface PendingSearch {
  resolve: (rows: RawSearchRecord[]) => void;
  reject: (error: Error) => void;
}

interface SearchWorkerState {
  path: string;
  source: string;
  worker: Worker;
  nextId: number;
  pending: Map<number, PendingSearch>;
}

interface GlobalWithSearchWorker {
  __weiboImSearchWorker__?: SearchWorkerState;
  __weiboImRetiringReaders__?: Set<Promise<void>>;
}

// Kept self-contained because an eval worker works from both Next's standalone output and the
// source checkout; a URL pointing at a TypeScript module would only work in one of those layouts.
const WORKER_SOURCE = String.raw`
  const { parentPort, workerData } = require("node:worker_threads");
  const { DatabaseSync } = require("node:sqlite");
  const database = new DatabaseSync(workerData.path, { readOnly: true });
  database.exec("pragma busy_timeout = 5000");
  parentPort.on("message", ({ id, sql, bindings, cancelled, close }) => {
    if (close) {
      database.close();
      parentPort.close();
      return;
    }
    // Skip stale work behind an in-flight SQLite scan, even if the worker
    // hasn't had a turn to process another message since cancellation.
    if (cancelled && Atomics.load(cancelled, 0)) {
      parentPort.postMessage({ id, rows: [] });
      return;
    }
    try {
      const statement = database.prepare(sql);
      statement.setReadBigInts(true);
      parentPort.postMessage({ id, rows: statement.all(...bindings) });
    } catch (error) {
      parentPort.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
    }
  });
`;

function rejectPending(state: SearchWorkerState, error: Error): void {
  for (const search of state.pending.values()) search.reject(error);
  state.pending.clear();
}

// A synchronous store reset or route reload can retire a reader before teardown
// starts. Keep its exit fence until Windows has released even that old file.
function retire(state: SearchWorkerState, reason: string) {
  const holder = globalThis as unknown as GlobalWithSearchWorker;
  delete holder.__weiboImSearchWorker__;
  rejectPending(state, new Error(reason));
  const retiring = (holder.__weiboImRetiringReaders__ ??= new Set());
  const exited = new Promise<void>((resolve) => state.worker.once("exit", () => resolve()));
  retiring.add(exited);
  void exited.then(() => retiring.delete(exited));
  state.worker.ref();
  if (state.source === WORKER_SOURCE) state.worker.postMessage({ close: true });
  else void state.worker.terminate(); // A previous dev build may not understand close.
}

/** SQLite needs the last connection to be writable to checkpoint and remove WAL/SHM. */
export async function closeSearchWorker(closeWriter?: () => void): Promise<void> {
  const holder = globalThis as unknown as GlobalWithSearchWorker;
  const state = holder.__weiboImSearchWorker__;
  if (state) retire(state, "Search worker closed");
  if (holder.__weiboImRetiringReaders__?.size) await Promise.all(holder.__weiboImRetiringReaders__);
  closeWriter?.();
}

function workerState(databasePath: string): SearchWorkerState {
  const holder = globalThis as unknown as GlobalWithSearchWorker;
  const existing = holder.__weiboImSearchWorker__;
  // A dev-server reload can preserve the global worker with an older message format.
  if (existing?.path === databasePath && existing.source === WORKER_SOURCE) return existing;
  if (existing) {
    retire(existing, existing.path === databasePath ? "Search worker changed" : "Search database changed");
  }

  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: { path: databasePath },
    name: "weibo-im-sqlite-search",
  });
  // Search must not keep the packaged Node process alive after its desktop owner exits.
  worker.unref();
  const state: SearchWorkerState = {
    path: databasePath,
    source: WORKER_SOURCE,
    worker,
    nextId: 1,
    pending: new Map(),
  };
  worker.on("message", (reply: WorkerReply) => {
    const search = state.pending.get(reply.id);
    if (!search) return;
    state.pending.delete(reply.id);
    if (reply.error) {
      search.reject(new Error(reply.error));
      return;
    }
    search.resolve(reply.rows ?? []);
  });
  worker.on("error", (error) => {
    rejectPending(state, error);
  });
  worker.on("exit", (code) => {
    rejectPending(state, new Error(`Search worker exited with code ${code}`));
    if (holder.__weiboImSearchWorker__ === state) delete holder.__weiboImSearchWorker__;
  });
  holder.__weiboImSearchWorker__ = state;
  return state;
}

/**
 * Runs file-backed substring scans away from the API/SSE event loop. In-memory databases cannot
 * be shared with another connection, so tests and explicitly ephemeral deployments use the
 * caller's synchronous fallback instead.
 */
export function searchFileDatabase(request: SearchQuery): Promise<RawSearchRecord[]> | null {
  const databasePath = resolveDatabasePath();
  if (databasePath === ":memory:") return null;
  const state = workerState(databasePath);
  const id = state.nextId;
  state.nextId += 1;
  return new Promise((resolve, reject) => {
    state.pending.set(id, { resolve, reject });
    try {
      state.worker.postMessage({ id, ...request });
    } catch (error: unknown) {
      state.pending.delete(id);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
