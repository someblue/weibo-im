import type { DatabaseSync } from "node:sqlite";

/**
 * Process-wide runtime state for the store and the read-through service (ADR-0003).
 *
 * It lives on `globalThis` because `next dev` re-evaluates server modules on every hot
 * reload: a module-level singleton would open a second `DatabaseSync` handle and reset the
 * TTL timestamps on each edit. TTL timestamps are deliberately memory-only, so the first
 * read after a restart always goes upstream and `upstream.fetchedAt` shares their lifetime.
 */
export interface StoreGlobals {
  db: DatabaseSync | null;
  dbPath: string | null;
  /** Scope key -> `Date.now()` of the last successful upstream fetch for that scope. */
  lastFetchMs: Map<string, number>;
  /** Scope key -> in-flight upstream call, so concurrent UI and CLI reads share one request. */
  inflight: Map<string, Promise<unknown>>;
  /** Backfills started after a response; tracked so tests can await them deterministically. */
  backfills: Set<Promise<void>>;
}

interface GlobalWithStore {
  __weiboImStoreGlobals__?: StoreGlobals;
}

export function storeGlobals(): StoreGlobals {
  const holder = globalThis as unknown as GlobalWithStore;
  if (!holder.__weiboImStoreGlobals__) {
    holder.__weiboImStoreGlobals__ = {
      db: null,
      dbPath: null,
      lastFetchMs: new Map(),
      inflight: new Map(),
      backfills: new Set(),
    };
  }
  return holder.__weiboImStoreGlobals__;
}
