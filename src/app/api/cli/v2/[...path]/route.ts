import { NextRequest, NextResponse } from "next/server";
import { GET as contacts } from "@/app/api/weibo/contacts/route";
import { GET as messages } from "@/app/api/weibo/messages/route";
import { GET as search } from "@/app/api/weibo/search/route";
import { GET as image } from "@/app/api/avatar/route";
import { POST as like } from "@/app/api/weibo/like/route";
import { POST as send } from "@/app/api/weibo/send-batch/route";
import { binding, fail, instanceId, registry } from "@/server/accounts/registry";
import { enqueue, operation } from "@/server/accounts/operations";
import { issues } from "@/domain/accounts";
import { toErrorResponse } from "@/server/weibo/http";
import { requireLocalOrigin } from "@/server/weibo/mutation";
import { z } from "zod";

const handlers = new Map<string, (r: NextRequest) => Response | Promise<Response>>([
  ["GET contacts", contacts],
  ["GET messages", messages],
  ["GET search", search],
  ["GET image", image],
  ["POST send-batch", send],
  ["POST like", like],
]);
const name = z.string();
const shapes = {
  "accounts/add": z.strictObject({}),
  "accounts/login": z.strictObject({}),
  "accounts/logout": z.strictObject({}),
  "accounts/remove": z.strictObject({}),
  "profiles/bind": z.strictObject({ name }),
  "profiles/unbind": z.strictObject({ name }),
  "profiles/rename": z.strictObject({ name, newName: name }),
  "profiles/rebind": z.strictObject({ name, fromUid: name, fromRevision: name }),
};
function json(value: unknown, status = 200) {
  return NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}
async function handle(req: NextRequest) {
  try {
    const headers = req.headers;
    if (headers.get("x-cli-protocol") !== "2") fail("CLI_INCOMPATIBLE");
    if (headers.get("x-im-instance") !== instanceId) fail("SERVICE_CHANGED");
    const url = req.nextUrl;
    if (["profile", "uid", "accountId", "revision"].some((k) => url.searchParams.has(k)))
      fail("INVALID_PARAMS");
    if (req.method === "POST") requireLocalOrigin(req);
    const path = url.pathname.slice("/api/cli/v2/".length);
    const db = registry();
    const uid = headers.get("x-im-uid"),
      revision = headers.get("x-im-revision");
    const target = uid && revision ? { uid, revision } : undefined;
    const business = handlers.get(req.method + " " + path);
    if (business) {
      if (!target) fail("ACCOUNT_REQUIRED");
      if (path === "send-batch" && !headers.get("content-type")?.startsWith("multipart/form-data;"))
        fail("INVALID_PARAMS");
      const row = db.check(target, true);
      const response = await binding.run({ ...target, credentialGeneration: row.generation }, () =>
        business(req),
      );
      const echo = {
        "X-IM-UID": row.uid,
        "X-IM-Revision": row.revision,
        "Cache-Control": "private, no-store",
      };
      if (path === "image" && response.ok) {
        db.check(target, true);
        for (const [key, value] of Object.entries(echo)) response.headers.set(key, value);
        return response;
      }
      const body = await response.json();
      const reason = body.upstream?.error?.code ?? body.error?.code;
      if (reason === "SESSION_EXPIRED" || reason === "ACCOUNT_BLOCKED") {
        if (db.get(row.uid)?.generation !== row.generation && !body.items) fail("ACCOUNT_CHANGED");
        db.observe(row, reason);
        if (!body.items) fail(reason);
      }
      if (path === "like" && response.status >= 500) fail("LIKE_UNKNOWN");
      if (!response.ok) return json(body, response.status);
      if (body.accountId !== "uid:" + row.uid) fail("ACCOUNT_MISMATCH");
      delete body.accountId;
      if (path === "send-batch") {
        if (!body.ok) {
          const code = body.items.some((i: { status: string }) => i.status === "unknown")
            ? "SEND_UNKNOWN"
            : "SEND_FAILED";
          const cause: keyof typeof issues = body.error?.code ?? code;
          body.error = { code: cause, message: issues[cause][2] };
        }
      } else {
        db.check(target, true);
        if (body.upstream && !body.upstream.cacheOnly) db.observe(row, body.upstream.status);
      }
      return NextResponse.json(
        { ...body, uid: row.uid, profile: row.profile, name: path === "contacts" ? row.name : undefined },
        { headers: echo },
      );
    }
    if (req.method === "GET") {
      if (uid !== null || revision !== null) fail("ACCOUNT_NOT_ALLOWED");
      if (path === "accounts") return json({ ok: true, accounts: db.rows().map((r) => db.view(r)) });
      if (path.startsWith("operations/")) {
        const op = operation(path.slice(11));
        return op.result ? json(op.result) : json({ ok: true, operationId: op.id }, 202);
      }
      fail("INVALID_PARAMS");
    }
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) fail("INVALID_PARAMS");
    if (path === "resolve" || path === "accounts/add") {
      if (uid !== null || revision !== null) fail("ACCOUNT_NOT_ALLOWED");
      if (path === "resolve") return json({ ok: true, ...db.resolve(body) });
    } else if (!target) fail("ACCOUNT_REQUIRED");
    if (!Object.hasOwn(shapes, path)) fail("INVALID_PARAMS");
    const parsed = shapes[path as keyof typeof shapes].safeParse(body);
    if (!parsed.success) fail("INVALID_PARAMS");
    return json(enqueue({ action: path.split("/")[1], target, ...parsed.data }), 202);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function GET(request: NextRequest) {
  return handle(request);
}
export async function POST(request: NextRequest) {
  return handle(request);
}
