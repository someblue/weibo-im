import { z } from "zod";
import { supportReply } from "@/server/im/support-reply";
import { jsonResponse } from "@/server/weibo/http";

const requestBody = z.strictObject({
  target: z.strictObject({
    accountId: z.string().regex(/^uid:\d{1,20}$/),
    conversationKey: z.templateLiteral(["group:", z.string().regex(/^[1-9]\d{0,18}$/)]),
    askMid: z.string().regex(/^[1-9]\d{0,18}$/),
    session: z.string().max(36),
  }),
  action: z.enum(["inspect", "version", "both", "log", "confirm"]),
  attempt: z.int().nonnegative(),
  retry: z.int().nonnegative().nullish(),
  text: z.string().max(32768).nullable(),
});

// Private shell-to-child channel. No endpoint returns a log or accepts a file path.
export async function POST(request: Request) {
  const key = (process as NodeJS.Process & { __imShellKey?: string }).__imShellKey;
  if (!key || request.headers.get("x-im-shell") !== key) return new Response(null, { status: 403 });
  const input = requestBody.safeParse(await request.json().catch(() => null));
  if (!input.success) return new Response(null, { status: 400 });
  try {
    return jsonResponse(await supportReply(input.data));
  } catch {
    return new Response(null, { status: 409 });
  }
}
