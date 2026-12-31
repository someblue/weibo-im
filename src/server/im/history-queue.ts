import { AsyncLocalStorage } from "node:async_hooks";
import { binding, desktopView } from "@/server/accounts/registry";
import { storeGlobals } from "@/server/store/globals";
import { WeiboApiError } from "@/server/weibo/errors";

export interface HistoryLane {
  next: number;
  blocked: number;
  strikes: number;
  running: boolean;
  jobs: { background: boolean; run: () => Promise<void> }[];
}

async function drain(lane: HistoryLane) {
  lane.running = true;
  while (lane.jobs.length) {
    const wait = lane.next - Date.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    if (!lane.jobs.length) break; // all waiters cancelled during the interval
    const interactive = lane.jobs.findIndex(job => !job.background);
    const [job] = lane.jobs.splice(Math.max(0, interactive), 1);
    await job.run();
  }
  lane.running = false;
}

export function historyRequest<T>(account: string, work: () => Promise<T>, background = false, signal?: AbortSignal): Promise<T> {
  // The lane may be drained by a different caller. Keep the enqueuing
  // request's credentials and view even across a desktop switch.
  const execute = AsyncLocalStorage.bind(work);
  const lanes = storeGlobals().historyLanes ??= new Map<string, HistoryLane>();
  const lane: HistoryLane = lanes.get(account) ?? { next: 0, blocked: 0, strikes: 0, running: false, jobs: [] };
  lanes.set(account, lane);
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    function cancel() {
      const index = lane.jobs.indexOf(job);
      if (index === -1) return;
      lane.jobs.splice(index, 1);
      reject(signal?.reason);
    }
    const job = { background, async run() {
      signal?.removeEventListener("abort", cancel);
      if (Date.now() < lane.blocked) {
        reject(new WeiboApiError("历史请求暂缓", 429, "RATE_LIMITED"));
        return;
      }
      lane.next = Date.now() + 150;
      try {
        resolve(await execute());
        lane.strikes = 0;
      } catch (error) {
        if (error instanceof WeiboApiError && (error.statusCode === 429 ||
            /^(10022|10023|10024|429|RATE_LIMITED)$/.test(error.errorCode) ||
            /status (429|403)\b/.test(error.message))) {
          lane.blocked = Date.now() + 30000 * 2 ** Math.min(lane.strikes++, 5);
        }
        reject(error);
      }
    } };
    lane.jobs.push(job);
    signal?.addEventListener("abort", cancel, { once: true });
    if (!lane.running) void drain(lane);
  });
}

/**
 * Share reads only inside the same credential generation and window view.
 * A desktop switch must not cancel a CLI reader of the same page.
 */
export function singleFlight<Result>(key: string, run: () => Promise<Result>): Promise<Result> {
  key = flightKey(key);
  const globals = storeGlobals();
  const existing = globals.inflight.get(key);
  if (existing) {
    return existing as Promise<Result>;
  }
  const pending = run().finally(() => {
    globals.inflight.delete(key);
  });
  globals.inflight.set(key, pending);
  return pending;
}

/** A renewal leaves the public revision intact but retires upstream requests using the old cookie. */
export function flightKey(key: string) {
  const target = binding.getStore();
  const view = desktopView.getStore();
  if (view) key += ":view:" + view;
  return target?.credentialGeneration ? key + ":" + target.revision + ":" + target.credentialGeneration : key;
}
