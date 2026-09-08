import { Worker } from "node:worker_threads";
import { resolveDatabasePath } from "./db";
import type { StoredMessageHit } from "./messages";

interface SearchRequest {
  accountId: string;
  query: string;
  conversationKey: string | null;
  count: number;
}

interface SerializedHit extends Omit<StoredMessageHit, "ord"> {
  ord: string;
}

interface WorkerReply {
  id: number;
  hits?: SerializedHit[];
  error?: string;
}

interface PendingSearch {
  resolve: (hits: StoredMessageHit[]) => void;
  reject: (error: Error) => void;
}

interface SearchWorkerState {
  path: string;
  worker: Worker;
  nextId: number;
  pending: Map<number, PendingSearch>;
}

interface GlobalWithSearchWorker {
  __weiboImSearchWorker__?: SearchWorkerState;
}

// Kept self-contained because an eval worker works from both Next's standalone output and the
// source checkout; a URL pointing at a TypeScript module would only work in one of those layouts.
const WORKER_SOURCE = String.raw`
  const { parentPort, workerData } = require("node:worker_threads");
  const { DatabaseSync } = require("node:sqlite");
  const database = new DatabaseSync(workerData.path, { readOnly: true });
  database.exec("pragma busy_timeout = 5000");
  const columns = "message_id, message_ord, time, raw_json, preserved_text, preserved_image, is_recalled";

  function escapeLikePattern(query) {
    return query.replace(/[\\%_]/g, character => "\\" + character);
  }

  parentPort.on("message", ({ id, accountId, query, conversationKey, count }) => {
    try {
      const pattern = "%" + escapeLikePattern(query) + "%";
      const statement = conversationKey
        ? database.prepare(
            "select conversation_key, " + columns + " from messages " +
            "where account_id = ? and conversation_key = ? " +
            "and preserved_text is not null and preserved_text like ? escape '\\' " +
            "order by time desc, message_ord desc limit ?"
          )
        : database.prepare(
            "select conversation_key, " + columns + " from messages " +
            "where account_id = ? " +
            "and preserved_text is not null and preserved_text like ? escape '\\' " +
            "order by time desc, message_ord desc limit ?"
          );
      statement.setReadBigInts(true);
      const records = conversationKey
        ? statement.all(accountId, conversationKey, pattern, count)
        : statement.all(accountId, pattern, count);
      const hits = records.map(record => ({
        conversationKey: record.conversation_key,
        messageId: record.message_id,
        ord: String(record.message_ord),
        time: Number(record.time),
        rawJson: record.raw_json,
        preservedText: record.preserved_text,
        preservedImage: record.preserved_image,
        isRecalled: Number(record.is_recalled) === 1,
      }));
      parentPort.postMessage({ id, hits });
    } catch (error) {
      parentPort.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
    }
  });
`;

function rejectPending(state: SearchWorkerState, error: Error): void {
  for (const search of state.pending.values()) search.reject(error);
  state.pending.clear();
}

function workerState(databasePath: string): SearchWorkerState {
  const holder = globalThis as unknown as GlobalWithSearchWorker;
  const existing = holder.__weiboImSearchWorker__;
  if (existing?.path === databasePath) return existing;
  if (existing) {
    rejectPending(existing, new Error("Search database changed"));
    void existing.worker.terminate();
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
    search.resolve((reply.hits ?? []).map((hit) => ({ ...hit, ord: BigInt(hit.ord) })));
  });
  worker.on("error", (error) => {
    rejectPending(state, error);
    if (holder.__weiboImSearchWorker__ === state) delete holder.__weiboImSearchWorker__;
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
export function searchFileDatabase(request: SearchRequest): Promise<StoredMessageHit[]> | null {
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
