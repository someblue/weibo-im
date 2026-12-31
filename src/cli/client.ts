import type { HealthResponse } from "@/types/api";
import { capabilities, issues, validUid, validProfile, type Target, type Issue } from "@/domain/accounts";
import type { CliContext } from "./context";
import { resolveServer } from "./discovery";
import { CliError, UsageError, sanitizeServerMessage } from "./errors";
import { requestHttp, type HttpResponse } from "./http";

export const HEALTH_PATH = "/api/desktop/health";
export const DESKTOP_SERVICE_NAME = "weibo-im-desktop";
const prefix = "/api/cli/v2/";
type QueryParameters = Record<string, string | number | boolean | undefined>;
export function issue(code: Issue): never {
  const [, exit, message] = issues[code];
  throw new CliError(message, exit, null, code);
}
function decode(response: HttpResponse, uncertain?: "SEND_UNKNOWN" | "LIKE_UNKNOWN") {
  let payload;
  try {
    payload = JSON.parse(response.body.toString("utf8"));
  } catch {
    issue(uncertain ?? "INVALID_RESPONSE");
  }
  if (response.status < 200 || response.status >= 300) {
    const { code, message } = payload?.error ?? {};
    if (Object.hasOwn(issues, code)) issue(code);
    if (uncertain && response.status >= 500) issue(uncertain);
    throw new CliError(
      sanitizeServerMessage(message || "Request failed"),
      response.status === 401 ? 4 : response.status === 400 ? 2 : 1,
      null,
      code,
    );
  }
  if (!payload || typeof payload !== "object") issue(uncertain ?? "INVALID_RESPONSE");
  return payload;
}
export async function connectToDesktop(context: CliContext, server?: string, scoped: boolean | "like" = true) {
  const { baseUrl } = resolveServer(context, server);
  const url = new URL(baseUrl);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.pathname !== "/")
    throw new UsageError("Expected a local desktop origin");
  const client = new ApiClient(baseUrl);
  const health = await client.probeHealth();
  if (scoped === "like" && !health.capabilities.includes(scoped)) issue("CLI_INCOMPATIBLE");
  if (scoped) client.target = await client.resolve(context.selector ?? {});
  return { client, health };
}
export class ApiClient {
  private instance = "";
  target?: Target;
  constructor(readonly baseUrl: string) {}
  get identity() {
    if (!this.target) issue("ACCOUNT_REQUIRED");
    return { uid: this.target.uid, profile: this.target.profile };
  }
  get heading() {
    return "UID " + this.identity.uid + "  PROFILE " + (this.identity.profile ?? "-") + "\n";
  }
  async probeHealth(): Promise<HealthResponse & { capabilities: string[] }> {
    const response = await requestHttp(new URL(this.baseUrl + HEALTH_PATH), 5000, { method: "GET" }).catch(
      () => issue("SERVICE_UNAVAILABLE"),
    );
    if (response.status !== 200) issue("SERVICE_UNAVAILABLE");
    let health;
    try {
      health = JSON.parse(response.body.toString());
    } catch {
      issue("SERVICE_UNAVAILABLE");
    }
    if (health?.service !== DESKTOP_SERVICE_NAME) issue("SERVICE_UNAVAILABLE");
    if (
      health.cliProtocol !== 2 ||
      typeof health.instanceId !== "string" ||
      !health.instanceId ||
      !Array.isArray(health.capabilities) ||
      !capabilities.every((c) => health.capabilities.includes(c))
    )
      issue("CLI_INCOMPATIBLE");
    this.instance = health.instanceId;
    return health;
  }
  private async call(
    path: string,
    query: QueryParameters = {},
    body?: Buffer,
    contentType = "application/json",
    target?: Target,
  ) {
    const url = new URL(this.baseUrl + prefix + path);
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) url.searchParams.set(key, String(value));
    const headers: Record<string, string> = { "X-CLI-Protocol": "2", "X-IM-Instance": this.instance };
    if (target) Object.assign(headers, { "X-IM-UID": target.uid, "X-IM-Revision": target.revision });
    if (body) Object.assign(headers, { origin: this.baseUrl, "content-type": contentType });
    return requestHttp(url, 30000, { method: body ? "POST" : "GET", body, headers }).catch(() =>
      issue(
        path === "send-batch" ? "SEND_UNKNOWN" : path === "like" ? "LIKE_UNKNOWN" : "SERVICE_UNAVAILABLE",
      ),
    );
  }
  async management(path: string, body?: object, target?: Target) {
    const response = await this.call(
      path,
      {},
      body ? Buffer.from(JSON.stringify(body)) : undefined,
      undefined,
      target,
    );
    const value = decode(response);
    if (value.ok !== true) issue("INVALID_RESPONSE");
    return { value, status: response.status };
  }
  async resolve(selector: { uid?: string; profile?: string }): Promise<Target> {
    const { value } = await this.management("resolve", selector);
    if (
      !validUid(value.uid) ||
      (value.profile !== null && !validProfile(value.profile)) ||
      typeof value.revision !== "string" ||
      !value.revision
    )
      issue("INVALID_RESPONSE");
    if (
      (selector.uid && selector.uid !== value.uid) ||
      (selector.profile && selector.profile !== value.profile)
    )
      issue("ACCOUNT_MISMATCH");
    return value;
  }
  private verify(response: HttpResponse, payload?: Target, sending = false) {
    const target = this.target;
    if (
      !target ||
      response.uid !== target.uid ||
      response.revision !== target.revision ||
      (payload &&
        (payload.uid !== target.uid || payload.profile !== target.profile || "accountId" in payload))
    )
      issue(sending ? "SEND_UNKNOWN" : "ACCOUNT_MISMATCH");
  }
  async getJson<T>(path: string, query: QueryParameters): Promise<T> {
    const response = await this.call(path, query, undefined, undefined, this.target);
    const payload = decode(response);
    this.verify(response, payload);
    if (
      payload.ok !== true ||
      (path !== "search" && !["ok", "unreachable"].includes(payload.upstream?.status))
    )
      issue("INVALID_RESPONSE");
    if (payload.upstream?.error?.code === "SESSION_EXPIRED") issue("SESSION_EXPIRED");
    if (path === "messages" && payload.conversationKey !== (query.isGroup ? "group:" : "dm:") + query.id)
      issue("ACCOUNT_MISMATCH");
    return payload;
  }
  async getBinary(path: string, query: QueryParameters) {
    const response = await this.call(path, query, undefined, undefined, this.target);
    if (response.status !== 200 || response.contentType.includes("application/json")) {
      decode(response);
      issue("INVALID_RESPONSE");
    }
    this.verify(response);
    return response;
  }
  async like(conversationKey: string, messageId: string, selected: boolean) {
    const body = Buffer.from(JSON.stringify({ conversationKey, messageId, selected }));
    const response = await this.call("like", {}, body, "application/json", this.target);
    const report = decode(response, "LIKE_UNKNOWN");
    this.verify(response, report);
    if (
      response.status !== 200 ||
      report.ok !== true ||
      report.conversationKey !== conversationKey ||
      report.messageId !== messageId ||
      !Array.isArray(report.reactions)
    )
      issue("LIKE_UNKNOWN");
    let found = false;
    let confirmed = false;
    for (const item of report.reactions) {
      if (
        typeof item?.name !== "string" ||
        (item.selected !== undefined && typeof item.selected !== "boolean") ||
        !Number.isSafeInteger(item.count) ||
        item.count <= 0
      )
        issue("LIKE_UNKNOWN");
      if (item.name !== "good") continue;
      if (found) issue("LIKE_UNKNOWN");
      found = true;
      confirmed = item.selected === true;
    }
    if (confirmed !== selected) issue("LIKE_UNKNOWN");
    return report;
  }
  async send(body: Buffer, contentType: string, key: string) {
    const response = await this.call("send-batch", {}, body, contentType, this.target);
    const report = decode(response, "SEND_UNKNOWN");
    this.verify(response, report, true);
    if (
      typeof report.ok !== "boolean" ||
      !Array.isArray(report.items) ||
      !report.items.length ||
      report.conversationKey !== key
    )
      issue("SEND_UNKNOWN");
    return report;
  }
}
