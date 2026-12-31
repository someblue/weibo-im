import { validUid, validProfile, type Account } from "@/domain/accounts";
import { parseCommandArgs } from "../args";
import { issue, connectToDesktop } from "../client";
import { type CliContext, shouldRenderJson, writeJson } from "../context";
import { renderTable } from "../format";

const usage = `weibo-im accounts list | add | login | logout | remove --uid U
weibo-im profile bind NAME --uid U
weibo-im profile rename OLD NEW --uid U
weibo-im profile rebind NAME --from-uid OLD --uid NEW
weibo-im profile unbind NAME --uid U
login/logout: --uid U or --profile NAME required when multiple accounts are registered.
Use --json for machine output. Confirm changes in the desktop window.\n`;

export function selectArgs(args: string[]) {
  const selector: { uid?: string; profile?: string } = {};
  const rest: string[] = [];
  const separator = args.indexOf("--");
  const names = args.slice(0, separator === -1 ? args.length : separator).map((s) => s.split("=")[0]);
  if (names.includes("--account")) issue("ACCOUNT_FLAG_REMOVED");
  if (names.includes("--as")) issue("AS_UNSUPPORTED");
  if (names.includes("--uid") && names.includes("--profile")) issue("ACCOUNT_CONFLICT");
  if (names.filter((n) => n === "--uid" || n === "--profile").length > 1) issue("ACCOUNT_DUPLICATE");
  for (let i = 0; i < args.length; i++) {
    const flag = names[i];
    if (flag !== "--uid" && flag !== "--profile") {
      rest.push(args[i]);
      continue;
    }
    const value = args[i] === flag ? args[++i] : args[i].slice(flag.length + 1);
    if (flag === "--uid") {
      if (!validUid(value)) issue("INVALID_UID");
      selector.uid = value;
    } else {
      if (!validProfile(value)) issue("INVALID_PROFILE");
      selector.profile = value;
    }
  }
  return { selector, rest };
}
function table(rows: Account[]) {
  if (!rows.length) return "尚未添加账号。\n";
  return renderTable(
    ["UID", "NAME", "PROFILE", "LOGIN", "ONLINE", "DESKTOP"],
    rows.map((r) => [
      r.uid,
      r.name?.replace(/[\x00-\x1F\x7F]/g, " ") || "-",
      r.profile ?? "-",
      r.login,
      r.online === null ? "?" : r.online ? "yes" : "no",
      r.desktopCurrent ? "*" : "-",
    ]),
  );
}
export function manage(group: string) {
  return async (context: CliContext, args: string[]) => {
    const parsed = parseCommandArgs(args, { "from-uid": { type: "string" } }, usage);
    if (parsed.helpRequested) {
      context.stdout(
        "Usage: weibo-im " +
          group +
          "\n" +
          usage +
          "Exit status: 0 success, 1 error, 2 usage, 3 unavailable, 4 login required\n",
      );
      return 0;
    }
    const [action, name, newName] = parsed.positionals;
    const profile = group === "profile";
    const options = profile
      ? ["bind", "rename", "rebind", "unbind"]
      : ["list", "add", "login", "logout", "remove"];
    if (
      !options.includes(action) ||
      parsed.positionals.length !== (profile ? (action === "rename" ? 3 : 2) : 1)
    )
      issue("INVALID_PARAMS");
    const { uid, profile: alias } = context.selector ?? {};
    const direct = profile || action === "remove";
    const unscoped = action === "list" || action === "add";
    if ((unscoped && (uid || alias)) || (direct && alias)) issue("ACCOUNT_NOT_ALLOWED");
    if (direct && !uid) issue("UID_REQUIRED");
    if (profile && (!validProfile(name) || (action === "rename" && !validProfile(newName))))
      issue("INVALID_PROFILE");
    const fromUid = parsed.values["from-uid"];
    if (action === "rebind") {
      if (!validUid(fromUid)) issue("INVALID_UID");
    } else if (fromUid !== undefined) issue("INVALID_PARAMS");
    const { client } = await connectToDesktop(context, parsed.global.server, !unscoped);
    const from = typeof fromUid === "string" ? await client.resolve({ uid: fromUid }) : undefined;
    const path = action === "list" ? "accounts" : (profile ? "profiles/" : "accounts/") + action;
    const body = action === "list" ? undefined : { name, newName, fromUid, fromRevision: from?.revision };
    let { value, status } = await client.management(path, body, client.target);
    if (status === 202) {
      context.stderr("请在桌面窗口核对并确认操作。\n");
      const id = value.operationId;
      if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) issue("INVALID_RESPONSE");
      for (let poll = 0; status === 202; poll++) {
        if (poll >= 185) issue("OPERATION_TIMEOUT");
        await context.sleep(1000);
        ({ value, status } = await client.management("operations/" + id));
      }
    }
    if (client.target && (value.account?.uid ?? value.uid) !== client.target.uid) issue("ACCOUNT_MISMATCH");
    if (shouldRenderJson(context, parsed.global)) writeJson(context, value);
    else if (action === "list") context.stdout(table(value.accounts));
    else if (value.account) context.stdout(table([value.account]));
    else context.stdout(action + " · UID " + value.uid + " · PROFILE " + (value.profile ?? "-") + "\n");
    return 0;
  };
}

export const runAccounts = manage("accounts");
