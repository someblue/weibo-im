import { withDesktopView } from "@/server/accounts/desktop";
import type { NextRequest } from "next/server";
import { requireLocalOrigin, sessionForAccount } from "@/server/weibo/mutation";
import { parseConversationKeyParam } from "@/server/weibo/validation";
import { InvalidParamsError } from "@/server/weibo/errors";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";
import { searchEdge } from "@/server/im/search-edge";
import { loadSearchHistory } from "@/server/im/search-load";
import type { SearchProgress } from "@/types/api";

const jobs = new Map<string, AbortController>();
// A cancel POST can overtake its start POST. Retain a short-lived tombstone
// even if the original request has not yet registered its stream.
const cancelled = new Map<string, number>();

export const POST = withDesktopView(async function POST(request: NextRequest) {
  try {
    requireLocalOrigin(request);
    const body = await request.json().catch(() => null);
    const session = sessionForAccount(body?.accountId);
    const key = parseConversationKeyParam(body.conversationKey);
    if (!key || typeof body.job !== "string" || body.job.length > 64) throw new InvalidParamsError("Invalid load");
    const id = JSON.stringify([session.accountId, key, body.job]);
    if (body.cancel === true) {
      const running = jobs.get(id);
      if (running) running.abort();
      else {
        const expiry = Date.now() + 60000;
        cancelled.set(id, expiry);
        setTimeout(() => {
          if (cancelled.get(id) === expiry) cancelled.delete(id);
        }, 60000).unref();
      }
      return jsonResponse({ ok: true });
    }
    const goal = body.goal;
    if (
      jobs.has(id) ||
      (goal !== "all" &&
        goal !== "batch" &&
        !(Number.isSafeInteger(goal) && goal > 0 && goal <= Date.now() / 1000))
    )
      throw new InvalidParamsError("Invalid goal");
    const task = new AbortController();
    if (cancelled.delete(id)) task.abort();
    jobs.set(id, task);
    const signal = AbortSignal.any([task.signal, request.signal]);
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const publish = (progress: SearchProgress) => {
          if (!request.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(progress) + "\n"));
        };
        try {
          publish({ edge: searchEdge(session.accountId, key), added: 0 });
          publish(
            await loadSearchHistory(session, key, goal, signal, publish, () =>
              sessionForAccount(session.accountId),
            ),
          );
          controller.close();
        } finally {
          jobs.delete(id);
        }
      },
      cancel() {
        task.abort();
      },
    });
    return new Response(stream, {
      headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" },
    });
  } catch (error) {
    return toErrorResponse(error);
  }
});
