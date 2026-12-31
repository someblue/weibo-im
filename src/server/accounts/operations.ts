import { randomUUID } from "node:crypto";
import { registry, fail, type Change, type Credential } from "./registry";
import { WeiboApiError } from "@/server/weibo/errors";
import { issues, type Issue } from "@/domain/accounts";

type Operation = { id: string; change: Change; deadline: number; result?: unknown; error?: Issue };
const globals = globalThis as typeof globalThis & { imOperations?: Map<string, Operation> };
const operations = (globals.imOperations ??= new Map<string, Operation>());
function collect() {
  for (const [id, op] of operations) {
    if (op.deadline + 300000 < Date.now()) operations.delete(id);
    else if (!op.result && !op.error && op.deadline <= Date.now()) op.error = "OPERATION_TIMEOUT";
  }
}
export function enqueue(change: Change) {
  registry().validate(change);
  collect();
  if (operations.size >= 128) fail("INVALID_PARAMS");
  const id = randomUUID();
  operations.set(id, { id, change, deadline: Date.now() + 180000 });
  return { ok: true, operationId: id };
}
export function pending() {
  collect();
  return Array.from(operations.values()).find((op) => !op.result && !op.error);
}
export function operation(id: string) {
  collect();
  const op = operations.get(id);
  if (!op) fail("OPERATION_NOT_FOUND");
  if (op.error) fail(op.error);
  return op;
}
export function finish(id: string, accept: boolean, credential?: Credential) {
  const op = operation(id);
  if (op.result) fail("OPERATION_NOT_FOUND");
  if (!accept) {
    op.error = "OPERATION_CANCELLED";
    return { ok: true };
  }
  try {
    op.result = registry().change(op.change, credential);
    return op.result;
  } catch (error) {
    op.error =
      error instanceof WeiboApiError && Object.hasOwn(issues, error.errorCode)
        ? (error.errorCode as Issue)
        : "OPERATION_CANCELLED";
    throw error;
  }
}
