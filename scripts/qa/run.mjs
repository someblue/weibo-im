import { randomUUID } from "node:crypto";
import { hash, hex, load, save, fields, pin, record, invalidate, report, review } from "./evidence.mjs";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, inventory, parse, read, root, select } from "./catalog.mjs";

const usage = `node scripts/qa/run.mjs
  audit | inventory | assertions
  dev <journey|checkpoint|anchor> [platform] [--offline]
  integration <journey|checkpoint|anchor> [platform] [--offline]
  release [--round <digest>] [--offline]
  bind <dir> <manifest.json>
  invalidate <dir> <key> <reason>
  review <dir> <round> <actor> --verified
  auto <dir> [--offline]
  record <dir> <key> pass|fail
  record <dir> <key> blocked|skip <reason>
  status <dir>`;
const host = ({ darwin: "mac", win32: "win" })[process.platform] + "-" + process.arch;
function cards(dir, catalog, rows, meta) {
  const lines = [meta.id, meta.version + " " + meta.revision + " " + meta.mode,
    "先读 docs/testing/README.md 的授权和取证边界。每行独立记录，未获授权不得操作。"];
  for (const j of catalog.journeys.values()) {
    const selected = rows.filter(c => c.journey === j.id);
    if (!selected.length) continue;
    lines.push("", "## " + j.title, j.起点, "恢复 · " + j.恢复, "风险 · " + j.风险);
    for (const row of selected) {
      lines.push("", "### " + row.key + " " + row.kind, row.action, "核对 · " + row.expected, "留证 · " + row.proof);
      if (row.kind !== "service") {
        writeFileSync(join(dir, row.key + ".txt"), "轮次=" + meta.id + "\n检查点=" + row.key + "\n" +
          fields.map(x => x + "=\n").join(""), { flag: "wx" });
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
  if (lines.length !== fields.length) throw Error("模板字段数量不符");
  const details = Object.fromEntries(fields.map((key, i) => {
    if (!lines[i].startsWith(key + "=")) throw Error("模板缺少 " + key);
    return [key, lines[i].slice(key.length + 1).trim()];
  }));
  return { state, details };
}

function auto(row, meta, offline) {
  console.error(row.key + " 正在验证服务隔离");
  const result = spawnSync("bash", ["scripts/qa/parallel.sh", ...(offline ? ["--offline"] : [])], {
    cwd: root, env: { ...process.env, IM_QA_RUN: meta.id }, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8",
  });
  if (result.error || result.status === 2) return { state: "blocked", reason: "检查依赖、平台和磁盘" };
  if (result.status !== 0) return { state: "fail", reason: "parallel.sh exit " + (result.status ?? result.signal) };
  return { state: "pass", evidence: JSON.parse(result.stdout) };
}

function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || cmd === "--help") return console.log(usage);
  const offline = args.at(-1) === "--offline" && ["dev", "integration", "release", "auto"].includes(cmd);
  if (offline) args.pop();
  const text = read("docs/testing/regression.md");
  const catalog = parse(text, inventory());
  const { journeys, owners, sources } = catalog;
  if (cmd === "assertions") {
    for (const [anchor, file] of sources) {
      if (!anchor.startsWith("test:")) continue;
      const scope = [owners.get(anchor), ...(catalog.references.get(anchor) ?? [])].join(",");
      const mode = anchor === "test:e2e/screenshots" ? "截图工具，默认跳过" : "未执行";
      console.log(file, scope, mode);
      for (const [n, line] of read(file).split(/\r?\n/).entries()) {
        const match = line.match(/^\s*(?:it|test)(?:\.\w+)*\(\s*(["'`])(.+?)\1/);
        if (match) console.log(" ", n + 1, match[2]);
      }
    }
    return;
  }
  if (cmd === "inventory" || cmd === "audit") {
    if (cmd === "inventory") {
      for (const [anchor, file] of sources) console.log(anchor, owners.get(anchor), ...(catalog.references.get(anchor) ?? []), file);
    }
    console.log(journeys.size, "journeys", [...journeys.values()].flatMap(j => j.checks).length,
      "checks", owners.size, "anchors", select(catalog, "release").length, "release rows");
    return;
  }
  const current = {
    version: JSON.parse(read("package.json")).version, revision: git("rev-parse", "HEAD"),
    catalog: hash(text.replaceAll("\r\n", "\n")),
  };
  const create = ["dev", "integration", "release"].includes(cmd);
  let dir, meta;
  if (create) {
    let round;
    if (cmd === "release" && args[0] === "--round" && hex(args[1])) [, round] = args.splice(0, 2);
    if (args.length > (cmd === "release" ? 0 : 2)) throw Error(usage);
    meta = { ...current, id: randomUUID(), round, mode: cmd, target: args[0],
      platform: cmd === "release" ? undefined : args[1] ?? host, started: new Date().toISOString() };
  } else {
    const counts = { status: [1], auto: [1], record: [3, 4], invalidate: [3], bind: [2], review: [4] };
    if (!Object.hasOwn(counts, cmd) || !counts[cmd].includes(args.length)) throw Error(usage);
    dir = args[0];
    meta = load(join(dir, "run.json"));
    if (Object.keys(current).some(key => meta[key] !== current[key]) ||
        !/^[a-f0-9-]{36}$/.test(meta.id) || !Number.isFinite(Date.parse(meta.started))) {
      throw Error("基线、轮次或用例已变化，请用原提交判定或新开一轮");
    }
  }
  const rows = select(catalog, meta.mode, meta.target, meta.platform);
  if (create) {
    dir = mkdtempSync(join(tmpdir(), "im-run-"));
    mkdirSync(join(dir, "results"), { mode: 0o700 });
    save(join(dir, "run.json"), meta);
    cards(dir, catalog, rows, meta);
    console.log(dir);
    console.error(rows.length, "项，查看 cards.md，运行 status 判定");
  }
  const result = report(dir, rows, meta);
  if (cmd === "status") {
    for (const [state, keys] of Object.entries(result.groups)) console.log(state, keys.length, keys.join(" "));
    process.exitCode = result.code;
  } else if (cmd === "bind") {
    pin(dir, rows, meta, args[1]);
  } else if (cmd === "review") {
    console.log(JSON.stringify(review(meta, result, ...args.slice(1))));
    process.exitCode = result.code;
  } else if (cmd === "record" || cmd === "invalidate") {
    const row = rows.find(r => r.key === args[1]);
    if (!row) throw Error("目标不在本轮 " + args[1]);
    if (cmd === "invalidate") invalidate(dir, row, meta, result.events.get(row.key), args[2]);
    else record(dir, row, meta, manual(dir, meta, row, args[2], args[3]), result.builds.get(row.platform));
  } else {
    const row = rows.find(r => r.kind === "service" && r.platform === host && !result.events.has(r.key));
    if (row) {
      const data = auto(row, meta, offline);
      record(dir, row, meta, data);
      console.error(row.key, data.state);
      if (data.state !== "pass") process.exitCode = data.state === "blocked" ? 2 : 1;
    } else if (cmd === "auto") throw Error("无适合本机的待测服务项");
  }
}

try { main(); } catch (error) {
  console.error(error.message);
  process.exitCode = 64;
}
