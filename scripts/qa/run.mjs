import { randomUUID } from "node:crypto";
import { onsite044, plan044, scope044, validateService, frozenPackages, privateRun, planDigest, hash, hex, load, save, fieldsFor, pin, record, invalidate, defect, report, review } from "./evidence.mjs";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { git, inventory, parse, read, root, select, releaseScope } from "./catalog.mjs";

const usage = `node scripts/qa/run.mjs
  audit | inventory | observations
  dev <journey|checkpoint|anchor> [platform]
  integration <journey|checkpoint|anchor> [platform]
  release [--mac mac-arm64|mac-x64] [--win win-arm64|win-x64] [--change platform:target] [--risk platform:target] [--full] [--round <digest> --actor <digest>] [--plan-044|--scope-044]
  bind <dir> <manifest.json> [installer]
  invalidate <dir> <key> <reason>
  defect <dir> <reason>
  review <dir> <round> <actor> --verified
  auto <dir> [--offline]
  record <dir> <key> pass|fail
  record <dir> <key> blocked|skip <reason>
  status <dir> [--card <key|all>]`;
const host = ({ darwin: "mac", win32: "win" })[process.platform] + "-" + process.arch;
function releaseArgs(args) {
  const scope = releaseScope();
  let round, actor;
  const seen = new Set();
  while (args.length) {
    const flag = args.shift();
    if (seen.has(flag)) throw Error(usage);
    if (flag === "--change" || flag === "--risk") {
      scope[flag.slice(2)].push(args.shift());
      continue;
    }
    seen.add(flag);
    if (flag === "--full") scope.full = true;
    else if ((flag === "--mac" || flag === "--win") && args.length) scope[flag.slice(2)] = args.shift();
    else if (flag === "--round" && hex(args[0])) round = args.shift();
    else if (flag === "--actor" && hex(args[0])) actor = args.shift();
    else throw Error(usage);
  }
  if (!!round !== !!actor) throw Error(usage);
  return { scope, round, actor };
}

function template(meta, row, values = {}) {
  const fields = { 取证: row.kind, 角色: ["native", "package", "provider"].includes(row.kind) ? row.kind : "", ...values };
  return "轮次=" + meta.id + "\n检查点=" + row.key + "\n" +
    fieldsFor(meta, row).map(k => k + "=" + (fields[k] ?? "") + "\n").join("");
}

// report has already matched this directory's bindings against the live freeze.
// Never infer an installed build from the plan or from another card.
function preview(dir, meta, rows, result, key) {
  if (result.code !== 4 || meta.mode !== "release" || !hex(meta.round) || !hex(meta.actor) || !hex(meta.seal) ||
      !basename(dir).startsWith("im-run-" + meta.round + "-") || Date.parse(meta.started) > Date.now()) {
    throw Error("须为已绑定的管理轮待验人工项");
  }
  const groups = new Map();
  for (const row of rows) {
    const build = result.builds.get(row.platform);
    if ((meta.scope044 && !onsite044(row)) || !build || row.kind === "service" || result.events.has(row.key) || (key !== "all" && key !== row.key)) continue;
    const file = join(dir, row.key + ".txt");
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) throw Error("模板须为独立普通文件");
    const empty = template(meta, row);
    if (stat.size > Buffer.byteLength(empty) ||
        ![empty, template(meta, row, { 取证: "", 角色: "" })].includes(readFileSync(file, "utf8"))) continue;
    const values = { 架构: build.platform.split("-")[1], 版本: meta.version, 提交: build.revision, 构建: build.buildId };
    if (key !== "all") return template(meta, row, values);
    if (!groups.has(row.platform)) {
      groups.set(row.platform, [row.platform, ...Object.entries(values).map(([k, v]) => k + "=" + v)]);
    }
    groups.get(row.platform).push(row.key + " 取证=" + row.kind);
  }
  if (!groups.size) throw Error("没有符合条件的原始空表");
  return "轮次=" + meta.id + "\n" + [...groups.values()].map(lines => lines.join("\n")).join("\n\n") + "\n";
}

function cards(dir, catalog, rows, meta) {
  const lines = [meta.id, meta.version + " " + meta.revision + " " + meta.mode,
    "先读 docs/testing/README.md。每次核实例、身份、目标和授权。未授权不操作，回执未知不重发。",
    "先定等待上限，状态可见且稳定再取证。工具失效可直接核实目标及可见结果，否则未验。确认失败优先。",
    "逐项填 实测|来源摘要|实际结果，离线分支用 对照。核对在途和复原。范围外严重失败用 defect。"];
  if (meta.scope044) lines.push("仅 0.4.4 适用范围。Windows 本机及双向恢复暂搁未验，Intel 实机跳过。四包均须绑定。Mac 应用内自动升级已取消，ARM 备份仍核可执行部分。");
  const journeys = [...catalog.journeys.values()];
  if (meta.scope) {
    lines.push(meta.scope044 ? "受限，未覆盖完整矩阵" : meta.scope.full ? "全矩阵" : "默认范围，不能交整版通过摘要", JSON.stringify(meta.scope));
    journeys.unshift({ id: "core", title: "七段核心流程", 起点: "确认同头和测试授权，逐段记录实际回执。",
      恢复: "即使中断也要复原设置。", 风险: "任一步缺证不可通过，工具不能抵消原生失败。" });
  }
  for (const j of journeys) {
    const selected = rows.filter(c => c.journey === j.id);
    if (!selected.length) continue;
    lines.push("", "## " + j.title, j.起点, "恢复 · " + j.恢复, "风险 · " + j.风险);
    for (const row of selected) {
      if (meta.scope044 && !onsite044(row)) {
        lines.push("", (row.platform === "mac-x64" ? "实机跳过 " : "暂搁未验 ") + row.key,
          ...row.assertions.flatMap((a, i) => a.startsWith("对照 ") ? ["另核 " + row.key + "#" + (i + 1) + " " + a] : []));
        continue;
      }
      lines.push("", "### " + row.key + " " + row.kind, row.action,
        ...row.assertions.map((a, i) => (i + 1) + ". " + a), "留证 · " + row.proof);
      if (row.kind !== "service") {
        writeFileSync(join(dir, row.key + ".txt"), template(meta, row), { flag: "wx" });
      }
    }
  }
  writeFileSync(join(dir, "cards.md"), lines.join("\n\n") + "\n", { flag: "wx" });
}

function manual(dir, meta, row, state, reason) {
  if (["blocked", "skip"].includes(state)) return { state, reason };
  if (reason || row.kind === "service" || !["pass", "fail"].includes(state)) throw Error(usage);
  const lines = readFileSync(join(dir, row.key + ".txt"), "utf8").trim().split(/\r?\n/);
  if (lines.shift() !== "轮次=" + meta.id || lines.shift() !== "检查点=" + row.key) throw Error("模板不属于本轮或本项");
  const fields = fieldsFor(meta, row);
  if (lines.length !== fields.length) throw Error("模板字段数量不符");
  const details = Object.fromEntries(fields.map((key, i) => {
    if (!lines[i].startsWith(key + "=")) throw Error("模板缺少 " + key);
    return [key, lines[i].slice(key.length + 1).trim()];
  }));
  return { state, details };
}

function auto(row, meta, offline) {
  console.error(row.key + " 正在验证服务隔离。--offline 仅限 pnpm 安装，构建仍可能联网。");
  const result = spawnSync("bash", ["scripts/qa/parallel.sh", ...(offline ? ["--offline"] : [])], {
    cwd: root, env: { ...process.env, IM_QA_RUN: meta.id }, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8",
  });
  if (result.error || result.status !== 0) {
    const stages = ["QA_INSTALL", "QA_BUILD", "QA_PREPARE", "QA_START", "QA_HEALTH",
      "QA_CONTACTS", "QA_CLI", "QA_STORE", "QA_ISOLATION", "QA_SURVIVOR"];
    const stage = stages.find(name => result.stdout === name + "\n") ?? "QA_UNKNOWN";
    return { state: "blocked", reason: stage + " 服务检查未完成，核对环境及原证，确证缺陷另记 defect，退出 " +
      (result.status ?? result.signal ?? "unknown") };
  }
  try {
    const evidence = JSON.parse(result.stdout);
    validateService(evidence, meta, row);
    return { state: "pass", evidence };
  } catch {
    return { state: "blocked", reason: "QA_SERVICE_OUTPUT 服务回执格式或身份不符，需核原证" };
  }
}

function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || cmd === "--help") return console.log(usage);
  if (["dev", "integration", "release"].includes(cmd) && args.includes("--offline")) {
    console.error("选例已停用 --offline，不启动服务。双服务依赖离线安装时，先选例，再运行 node scripts/qa/run.mjs auto \"$RUN\" --offline，构建仍可能联网。");
    process.exitCode = 64;
    return;
  }
  const offline = cmd === "auto" && args.at(-1) === "--offline";
  if (offline) args.pop();
  const text = read("docs/testing/regression.md");
  const catalog = parse(text, inventory());
  const { journeys, owners, sources } = catalog;
  if (cmd === "observations") {
    for (const o of catalog.observations) console.log(o.id, o.targets.join(" "), o.note);
    return;
  }
  if (cmd === "inventory" || cmd === "audit") {
    if (cmd === "inventory") {
      for (const [anchor, file] of sources) console.log(anchor, owners.get(anchor), ...(catalog.references.get(anchor) ?? []), file);
    }
    const checks = [...journeys.values()].flatMap(j => j.checks);
    const count = rows => rows.reduce((n, r) => n + r.assertions.length, 0);
    console.log(journeys.size, "journeys", checks.length, "checks", owners.size, "anchors",
      count([...catalog.core, ...checks]), "assertions including core", catalog.observations.length, "observations");
    for (const full of [false, true]) {
      const rows = select(catalog, "release", undefined, undefined, { ...releaseScope(), full });
      console.log(rows.length, full ? "full rows" : "default rows", count(rows), "assertions",
        rows.filter(r => r.kind === "service").length, "service");
    }
    return;
  }
  const current = {
    version: JSON.parse(read("package.json")).version, revision: git("rev-parse", "HEAD"),
    catalog: hash(text.replaceAll("\r\n", "\n")),
  };
  const boundary = cmd === "release" && ["--plan-044", "--scope-044"].includes(args.at(-1)) ? args.pop() : null;
  const create = ["dev", "integration", "release"].includes(cmd);
  let dir, meta;
  if (create) {
    if (cmd !== "release" && args.length > 2) throw Error(usage);
    const selection = cmd === "release" ? releaseArgs(args) : { target: args[0], platform: args[1] ?? host };
    meta = { ...current, id: randomUUID(), mode: cmd, ...selection, started: new Date().toISOString() };
    if (meta.round && meta.scope.full && JSON.parse(git("show", "HEAD:package.json")).version !== meta.version)
      throw Error("候选版本不符");
    if (meta.round && (process.env.IM_QA_TICKET || process.env.IM_QA_MANIFEST)) meta.seal = frozenPackages(meta).seal;
  } else {
    const counts = { status: args[1] === "--card" ? [3] : [1], auto: [1], record: [3, 4], invalidate: [3], defect: [2], bind: [2, 3], review: [4] };
    if (!Object.hasOwn(counts, cmd) || !counts[cmd].includes(args.length)) throw Error(usage);
    dir = privateRun(args[0]);
    meta = load(join(dir, "run.json"));
    if (Object.keys(current).some(key => meta[key] !== current[key]) ||
        !/^[a-f0-9-]{36}$/.test(meta.id) || !Number.isFinite(Date.parse(meta.started))) {
      throw Error("基线、轮次或用例已变化，请用原提交判定或新开一轮");
    }
  }
  if (meta.mode === "release" && !meta.scope) throw Error("旧轮请在原候选按原规则核验");
  const rows = select(catalog, meta.mode, meta.target, meta.platform, meta.scope);
  if (meta.scope) {
    const plan = planDigest(meta.scope, rows);
    if (boundary === "--plan-044") return console.log(JSON.stringify(plan044(meta, rows), null, 2));
    if (boundary === "--scope-044") {
      meta.scope044 = scope044(meta, rows).plan;
      if (readdirSync(tmpdir()).some(n => n.startsWith("im-run-" + meta.round + "-"))) throw Error("范围轮已存在");
    } else if (create && meta.round && meta.scope.full && meta.version === "0.4.4") {
      throw Error("已有限定范围，不能按普通轮开表");
    }
    if (create) meta.plan = plan;
    else if (plan !== meta.plan) throw Error("发布范围与开轮不符");
    console.error(meta.scope044 ? "0.4.4 受限范围，非全量通过" : meta.scope.full ? "全矩阵" : "默认范围，不能交整版通过摘要");
  }
  if (create) {
    const prefix = join(tmpdir(), meta.round ? "im-run-" + meta.round + "-" : "im-run-");
    if (meta.scope044) {
      dir = prefix + "scoped";
      mkdirSync(dir, { mode: 0o700 });
    } else dir = mkdtempSync(prefix);
    mkdirSync(join(dir, "results"), { mode: 0o700 });
    save(join(dir, "run.json"), meta);
    cards(dir, catalog, rows, meta);
    console.log(dir);
    console.error(rows.length, "项，查看 cards.md，运行 status 判定");
    if (rows.some(r => r.kind === "service" && (!meta.scope044 || onsite044(r)))) console.error("双服务尚未执行。核对资源后在对应 Mac 用 auto 单独运行。");
  }
  const negative = meta.scope044 && cmd === "record" && args[2] === "fail";
  const collectConflicts = negative || ["review", "defect", "invalidate"].includes(cmd);
  const result = report(dir, rows, meta, collectConflicts, cmd === "auto");
  if (cmd === "status") {
    if (result.context.conflict) console.error("QA_SOURCE_CONFLICT 原证冲突");
    if (result.context.packageConflict) console.error("QA_PACKAGE_CONFLICT 批次待核");
    if (args[1] === "--card") {
      if ([1, 2, 3].includes(result.code)) console.error("已有失败、阻塞或跳过，请核对 status");
      else {
        const text = preview(dir, meta, rows, result, args[2]);
        console.error("仅供核对绑定。须另核原包、在用实例与实测结果，勿重定向覆盖原表。");
        process.stdout.write(text);
      }
    } else {
      for (const [state, keys] of Object.entries(result.groups)) console.log(state, keys.length, keys.join(" "));
    }
    process.exitCode = result.code;
  } else if (cmd === "bind") {
    if (args.length === 3 && !meta.round) throw Error(usage);
    pin(dir, rows, meta, args[1], args[2]);
  } else if (cmd === "defect") {
    defect(dir, meta, args[1]);
  } else if (cmd === "review") {
    const summary = review(meta, result, ...args.slice(1));
    console.log(JSON.stringify(summary));
    process.exitCode = summary.regression.result === "fail" ? 1 : summary.regression.result === "scoped" ? 5 : 0;
  } else if (cmd === "record" || cmd === "invalidate") {
    const row = rows.find(r => r.key === args[1]);
    if (!row) throw Error("目标不在本轮");
    if (cmd === "invalidate") invalidate(dir, row, meta, result.events.get(row.key), args[2]);
    else record(dir, row, meta, manual(dir, meta, row, args[2], args[3]), result.builds.get(row.platform), result.context);
  } else if (cmd === "auto") {
    const row = rows.find(r => r.kind === "service" && (!meta.scope044 || onsite044(r)) && r.platform === host && !result.events.has(r.key));
    if (!row) throw Error("无适合本机的待测服务项");
    const data = auto(row, meta, offline);
    record(dir, row, meta, data);
    console.error(row.key, data.state, data.reason ?? "");
    if (data.state === "blocked") process.exitCode = 2;
  }
}

try { main(); } catch (error) {
  // Only fixed diagnostics. Parser exceptions, paths and user-supplied targets are private.
  const reason = error instanceof SyntaxError ? "QA_JSON 原件格式损坏" :
    error.code ? "QA_IO 核对目录、权限和原件" :
    /耗时/.test(error.message) ? "QA_TIME 核对耗时与单位" :
    /原证跨|重复来源/.test(error.message) ? "QA_SOURCE_CONFLICT 原证冲突" :
    /缺口/.test(error.message) ? "QA_INCOMPLETE 存在缺项" :
    /批次|安装包|生产|原清单/.test(error.message) ? "QA_PACKAGE 核对冻结批次与实包" :
    "QA_INPUT 核对参数、记录与当前范围";
  console.error(reason);
  process.exitCode = 64;
}
