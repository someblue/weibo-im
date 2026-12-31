export const capabilities = ["explicit-uid", "profiles", "accounts", "pinned-session"];
export type Identity = { uid: string; profile: string | null };
export type Target = Identity & { revision: string };
export type Account = Identity & {
  name: string | null;
  login: "signed_in" | "expired" | "signed_out" | "blocked";
  online: boolean | null;
  desktopCurrent: boolean;
};
export const issues = {
  ACCOUNT_REQUIRED: [400, 2, "请用 --uid 或 --profile 指定账号。"],
  NO_ACCOUNTS: [404, 2, "尚未添加账号，请先用 accounts add 添加账号。"],
  UID_REQUIRED: [400, 2, "此操作必须用 --uid 指定账号。"],
  ACCOUNT_CONFLICT: [400, 2, "--uid 和 --profile 只能选一个。"],
  ACCOUNT_DUPLICATE: [400, 2, "账号参数只能写一次。"],
  ACCOUNT_NOT_ALLOWED: [400, 2, "此命令不接受该账号参数。"],
  ACCOUNT_FLAG_REMOVED: [400, 2, "--account 已移除，请核对目标后改用 --uid。"],
  AS_UNSUPPORTED: [400, 2, "不支持 --as，请用 --uid 加纯数字。"],
  INVALID_UID: [400, 2, "UID 必须是 1 至 20 位数字，不能以 0 开头。"],
  INVALID_PROFILE: [
    400,
    2,
    "别名须以小写字母开头，限 1 至 32 位小写字母、数字、短横线或下划线，且不能用保留字。",
  ],
  PROFILE_NOT_FOUND: [404, 2, "找不到该别名，请运行 accounts list。"],
  ACCOUNT_NOT_FOUND: [404, 2, "未添加该账号，请运行 accounts list。"],
  PROFILE_TAKEN: [409, 1, "该别名已绑定其他账号，请核对后使用 profile rebind。"],
  UID_ALREADY_BOUND: [409, 1, "该账号已有别名，请先改名或解绑。"],
  PROFILE_MISMATCH: [409, 1, "原绑定不符，请重新核对账号列表。"],
  ACCOUNT_EXISTS: [409, 1, "该账号已添加，请使用 accounts login。"],
  LOGOUT_REQUIRED: [409, 1, "请先退出该账号再移除。"],
  ACCOUNT_MISMATCH: [409, 1, "账号与目标不符，操作已停止。"],
  ACCOUNT_CHANGED: [409, 1, "账号状态已变化，请核对后重新执行。"],
  SESSION_MISSING: [401, 4, "该账号未登录，请用 accounts login 重新登录。"],
  SESSION_EXPIRED: [401, 4, "该账号登录已过期，请用 accounts login 重新登录。"],
  ACCOUNT_BLOCKED: [403, 1, "该账号已被微博禁用，请在微博核实。"],
  OPERATION_CANCELLED: [409, 1, "已取消，未更改账号。"],
  OPERATION_TIMEOUT: [408, 1, "确认超时，未更改账号。"],
  OPERATION_NOT_FOUND: [404, 1, "操作记录已失效，请核对账号列表。"],
  SERVICE_UNAVAILABLE: [503, 3, "无法连接微博 IM，请检查桌面应用和服务地址。"],
  CLI_INCOMPATIBLE: [426, 3, "CLI 与桌面服务协议不兼容，请同时升级。"],
  SERVICE_CHANGED: [409, 3, "桌面服务已重启，请重新核对账号。"],
  INVALID_RESPONSE: [502, 1, "服务响应不完整，已停止处理。"],
  INVALID_PARAMS: [400, 2, "参数有误，请查看 --help。"],
  UPSTREAM_UNAVAILABLE: [502, 1, "暂时连不上微博，监听尚未启动。"],
  LIKE_UNKNOWN: [502, 1, "点赞状态不确定，请核对原消息，勿自动重试。"],
  SEND_FAILED: [200, 1, "发送中止，请逐项核对回执。"],
  SEND_UNKNOWN: [200, 1, "发送结果不确定，请核对原会话，勿自动重发。"],
} as const;
export type Issue = keyof typeof issues;
export function validUid(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);
}
export function validProfile(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-z][a-z0-9_-]{0,31}$/.test(value) &&
    !"all default current self none null uid profile accounts help list".split(" ").includes(value)
  );
}
