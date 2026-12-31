import { delivered, type Action, type DeliveryState, type Inquiry, type SupportCard } from "@/domain/im/support";
import { getDatabase, runInTransaction } from "./db";

type State = Pick<SupportCard, "version" | "log" | "quoteStored" | "updatedAt" | "attempt">;
type Part = "version" | "log";
const where = "account_id=? and conversation_key=? and ask_mid=?";
const key = (q: Inquiry) => [q.accountId, q.conversationKey, q.askMid];

// Persist uncertainty BEFORE network I/O. A crashed process cannot accidentally
// make a half-completed send retryable. Only live requests need the busy indicator.
const active = new Set<string>();
export function status(q: Inquiry) {
  const row = getDatabase().prepare(`select version_state as version, log_state as log,
    quote_stored as quoteStored, updated_at as updatedAt, attempt from support_replies where ${where}`)
    .get(...key(q)) as State | undefined;
  const empty: State = { version: "idle", log: "idle", quoteStored: null, updatedAt: 0, attempt: 0 };
  return { ...(row ?? empty), busy: active.has(JSON.stringify(key(q))) };
}

export function claim(q: Inquiry, action: Action, attempt: number, retry?: number | null) {
  return runInTransaction(() => {
    const state = status(q);
    if (state.busy || state.attempt !== attempt || delivered(state.log)) return;
    const part: Part = delivered(state.version) ? "log" : "version";
    const manual = action === "confirm";
    // Explicit repeat consent is good only for the uncertain attempt the user saw.
    if (!manual && state[part] === "unknown" && retry !== state.attempt) return;
    if (manual ? state[part] !== "unknown" : part === "log" ? action !== "log" : !["version", "both"].includes(action)) return;
    const db = getDatabase();
    db.prepare(`insert or ignore into support_replies(account_id,conversation_key,ask_mid,choice,updated_at)
      values(?,?,?,?,?)`).run(...key(q), action, Date.now());
    const result = db.prepare(`update support_replies set ${part}_state=?, choice=?, updated_at=?, attempt=attempt+1
      where ${where} and attempt=?`).run(manual ? "manual" : "unknown", action, Date.now(), ...key(q), attempt);
    if (!result.changes || manual) return;
    return part;
  });
}

export function markBusy(q: Inquiry, busy: boolean) {
  const id = JSON.stringify(key(q));
  if (busy) active.add(id);
  else active.delete(id);
}

export function finish(q: Inquiry, attempt: number, part: Part, state: DeliveryState,
  receipt?: { mid: string; quoteRelationStored?: boolean }) {
  if (receipt && (receipt.mid === q.askMid || (part === "log" && getDatabase()
    .prepare(`select 1 from support_replies where ${where} and version_mid=?`).get(...key(q), receipt.mid)))) {
    state = "unknown";
  }
  const result = getDatabase().prepare(`update support_replies set ${part}_state=?, ${part}_mid=?,
    quote_stored=coalesce(?,quote_stored), updated_at=? where ${where} and attempt=?`)
    .run(state, receipt?.mid ?? null, receipt?.quoteRelationStored === undefined ? null : Number(receipt.quoteRelationStored),
      Date.now(), ...key(q), attempt);
  if (!result.changes) throw new Error("Delivery state changed");
  return state === "sent";
}
