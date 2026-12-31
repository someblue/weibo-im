import { registry, fail } from "@/server/accounts/registry";
import { finish, operation } from "@/server/accounts/operations";
import { jsonResponse, toErrorResponse } from "@/server/weibo/http";
import { fetchAccountProfile } from "@/server/weibo/profile";

// Rust alone knows the host key. No credentials or store handles reach the UI.
export async function POST(request: Request) {
  const key =
    (process as NodeJS.Process & { __imShellKey?: string }).__imShellKey || process.env.WEIBO_SHELL_KEY;
  if (!key || request.headers.get("x-im-shell") !== key) return new Response(null, { status: 403 });
  try {
    const db = registry();
    const { action, target, credential, id } = await request.json();
    if (action === "list")
      return jsonResponse(
        db.rows().map(({ uid, revision, current, store, saved, login }) => ({
          uid,
          revision,
          current,
          store,
          saved,
          login,
        })),
      );
    if (!["renew", "login", "add", "logout"].includes(action)) fail("INVALID_PARAMS");
    const change = id ? operation(id).change : { action, target };
    if (change.action !== action) fail("ACCOUNT_CHANGED");
    const previous = change.target ? db.check(change.target) : undefined;
    const result = id ? finish(id, true, credential) : db.change(change, credential);
    if (action !== "logout") {
      const row = db.get(credential.uid)!;
      if (!id && action !== "renew") db.select(row);
      if (!row.name || action !== "renew") {
        void fetchAccountProfile({ cookie: row.cookie!, ownUserId: row.uid, accountId: "uid:" + row.uid })
          .then((p) => db.observe(row, "ok", p.screen_name || p.name))
          .catch(() => {});
      }
    }
    return jsonResponse({
      result,
      wasCurrent: previous?.current === 1,
      discard: previous?.store !== credential?.store ? previous?.store : null,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
