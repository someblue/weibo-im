import { NextResponse } from "next/server";
import { registry, fail } from "@/server/accounts/registry";
import { pending, finish } from "@/server/accounts/operations";
import { toErrorResponse } from "@/server/weibo/http";
import { requireLocalOrigin } from "@/server/weibo/mutation";
import type { NextRequest } from "next/server";

function snapshot() {
  const db = registry();
  return {
    accounts: db.rows().map((row) => ({ ...db.view(row), revision: row.revision })),
    operation: pending() ?? null,
  };
}
export async function GET() {
  return NextResponse.json(snapshot(), { headers: { "Cache-Control": "no-store" } });
}
export async function POST(request: NextRequest) {
  try {
    requireLocalOrigin(request);
    const { action, target, id } = await request.json();
    if (action === "switch") registry().select(target);
    else if (action === "cancel") finish(id, false);
    else if (action === "confirm") {
      const op = pending();
      if (!op || op.id !== id || ["add", "login", "logout"].includes(op.change.action))
        fail("INVALID_PARAMS");
      finish(id, true);
    } else fail("INVALID_PARAMS");
    return NextResponse.json(snapshot(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return toErrorResponse(error);
  }
}
