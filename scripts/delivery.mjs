import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { collect, github, history, run, remoteName } from "./delivery/github.mjs";
import { refresh, brief, daily, schema } from "./delivery/manager.mjs";
import { freezeSheet, prepare, hash, checklist, reconcileReplies } from "./delivery/decisions.mjs";
import { acceptance } from "./delivery/review.mjs";
import { observe } from "./delivery/handoff.mjs";
import { transact } from "./delivery/store.mjs";

process.umask(0o077);
const token = process.env.IM_MANAGER_TOKEN;
delete process.env.IM_MANAGER_TOKEN;
const [command, option, ...extra] = process.argv.slice(2);
const available = fn => {
  try { fn(); return true; } catch { return false; }
};

function doctor() {
  const git = available(() => run("git", ["rev-parse", "--git-dir"]));
  const gh = available(() => run("gh", ["--version"]));
  const live = git && gh && available(github);
  const authenticated = gh && available(() => run("gh", ["auth", "status", "--hostname", "github.com"]));
  const ready = available(() => transact("show", null, () => {}));
  const bound = ready && transact("show", null, state => !!state.operator);
  console.log("Node " + process.versions.node + " · Git " + (git ? "就绪" : "检查工作区") +
    " · gh " + (gh ? "可用" : "缺失") + " · GitHub " + (live ? "可读" : "不可读，检查 origin、认证和网络"));
  console.log((ready ? "已初始化" : "需 init") + " · " + (bound ? "已绑定本机适配器" : "只读，无批复凭据") +
    " · 无计划任务，无外部投递");
  console.log(authenticated ? "gh 登录状态已核实" : "gh 登录未核实，匿名读取可能限流");
  if (!live || !ready) process.exitCode = 2;
}

try {
  assert(!extra.length && (!option || option === "--json" || (command === "once" && option === "--daily")));
  if (command === "doctor") doctor();
  else if (command === "init") {
    transact("init", token, () => {});
    console.log("本机状态已初始化。运行 doctor 检查 GitHub，只读采集用 once。");
  } else if (["once", "show", "decide", "confirm", "verify-pr", "preflight", "review", "accept", "handoff", "receipt", "observe", "prepare", "sheet"].includes(command)) {
    const input = ["once", "show"].includes(command) ? null : JSON.parse(readFileSync(0, "utf8"));
    const report = transact(command, token, state => {
      if (["show", "observe", "prepare"].includes(command) && state.report?.issues && state.report.schema !== schema) {
        assert(command !== "observe"); // refresh before using legacy PR associations
        state.report.repository ??= remoteName();
        state.report.upgradeRequired = true;
        state.report.sheet = freezeSheet(state, state.report);
        state.report.work ??= [];
        state.report.review = null;
        state.report.release = "旧快照，先重新对账";
        acceptance(state, state.report);
      }
      if (["show", "sheet", "prepare"].includes(command) && state.report?.issues) {
        reconcileReplies(state, state.report);
      }
      if (command === "show") {
        assert(state.report);
        const cached = { ...state.report, cached: true, newDrafts: [] };
        delete cached.check;
        if (cached.review?.bump) {
          cached.review = null;
          cached.release = "离线快照，重新对账原轮回归记录";
        }
        return cached;
      }
      if (command === "observe") return observe(state, input);
      if (command === "sheet" || command === "prepare") {
        const report = state.report;
        if (command === "sheet" && input.id === undefined) {
          return { cached: true, sheets: Object.values(state.sheets ?? {}).map(({ id, kind, at, main, revision, rows }) =>
            ({ id, kind, at, main, revision, count: rows.length })) };
        }
        const sheet = command === "prepare" ? prepare(state, report, input) :
          hash(input.id) && state.sheets[input.id];
        assert(sheet);
        const decisions = Object.values(state.events).flatMap(event => {
          if (event.sheet === sheet.id) return [event];
          const receipts = event.receipts?.filter(r => r.parent === sheet.id) ?? [];
          return receipts.length ? [{ ...event, receipts }] : [];
        });
        const combined = sheet.kind === "combined" ? {
          originals: { P: state.sheets[sheet.parents.P], T: state.sheets[sheet.parents.T] } } : {};
        return { sheet, decisions, ...combined, ...checklist(sheet, report), cached: true, upgradeRequired: !!report.upgradeRequired };
      }
      const source = collect();
      const current = refresh(source, history(source.releases[0], source.main, source.prs), state, command, input);
      return option === "--daily" ? { brief: daily(current, source.prs, state.sheets) } : current;
    });
    if (report.check?.ok === false) process.exitCode = 2;
    if (option !== "--json" && report.brief) console.log(report.brief);
    else if (option === "--json" || !report.issues || report.check?.ok === false) console.log(JSON.stringify(report));
    else console.log((report.cached ? "离线快照，仅供核查\n" : "") + brief(report));
  } else {
    console.error("用法 node scripts/delivery.mjs once --daily 或 init|doctor|once|show|prepare|sheet|decide|confirm|verify-pr|handoff|receipt|observe|accept|preflight|review [--json]");
    process.exitCode = 2;
  }
} catch (error) {
  // Neither GitHub payloads nor subprocess errors belong in logs.
  console.error(error.errcode === 5 ? "另一轮正在执行，请稍后重试。" :
    command === "prepare" ? "未生成新表。检查原提案、研究提交和最新快照，按原 ID 用 sheet --json 查历史回执。" :
    "未完成，保留原状态待核实。检查 doctor、完整分页、采集期间变更、批复权限或证据格式。");
  process.exitCode = 1;
}
