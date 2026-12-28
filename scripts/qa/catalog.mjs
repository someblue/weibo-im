import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../../", import.meta.url));
export const read = file => readFileSync(new URL("../../" + file, import.meta.url), "utf8");
export const git = (...args) => execFileSync("git", args, { encoding: "utf8", cwd: root }).trim();
export const platforms = ["mac-arm64", "mac-x64", "win-arm64", "win-x64"];
const kinds = new Set(["native", "package", "ab", "transfer", "provider", "service"]);

// Inventory the union across targets. A cfg attribute closes before the handler list does.
export function nativeHandlers(source) {
  const list = source.match(/generate_handler!\s*\[([\s\S]*?)\]\s*(?:\)|$)/)?.[1];
  if (!list?.trim()) throw Error("未找到原生命令");
  const paths = list.replace(/#\[cfg\([^\]]+\)\]\s*/g, "").trim().replace(/,$/, "");
  return paths.split(",").map(entry => {
    const path = entry.trim();
    if (!/^(?:\w+::)*\w+$/.test(path)) throw Error("无法识别原生命令 " + path);
    return path.split("::").pop();
  });
}

export function inventory() {
  const found = new Map();
  function add(key, path) {
    if (found.has(key)) throw Error("重复入口 " + key);
    found.set(key, path);
  }
  const patterns = [
    ["ui", /^src\/components\/(?!ui\/)(?:.*\/)?([^/]+)\.tsx?$/],
    ["api", /^src\/app\/api\/(.+)\/route\.ts$/],
    ["cli", /^src\/cli\/commands\/(.+)\.ts$/],
    ["host", /^src-tauri\/src\/(?!main\.rs)(.+)\.rs$/],
    // The delivery manager is independent of product behaviour.
    ["test", /^tests\/(?!delivery(?:-cli|-contract|-handoff)?\.test\.)(.+)\.(?:test|spec)\.[cm]?[jt]sx?$/],
  ];
  for (const path of git("ls-files", "-co", "--exclude-standard", "--", "src", "tests", "src-tauri/src").split("\n")) {
    for (const [area, pattern] of patterns) {
      const match = path.match(pattern);
      if (match) add(area + ":" + match[1], path);
    }
  }
  const help = "src/cli/help.ts";
  for (const flag of new Set(read(help).match(/--[a-z][\w-]*/g))) add(flag, help);
  const listed = [...read(help).matchAll(/^  (\w+) .*? {2,}[A-Z]/gm)].map(m => m[1]);
  const commands = [...found.keys()].filter(k => k.startsWith("cli:")).map(k => k.slice(4));
  const registered = [...read("src/cli/run.ts").matchAll(/^  (\w+): run\w+,/gm)].map(m => m[1]);
  for (const names of [listed, registered]) {
    if (commands.sort().join() !== names.sort().join()) throw Error("CLI 帮助、分发和命令不一致 " + names);
  }
  const lib = "src-tauri/src/lib.rs";
  for (const name of nativeHandlers(read(lib))) add("native:" + name, lib);
  const agents = "src/server/acp/local-agents.ts";
  for (const [, slug] of read(agents).matchAll(/slug: "([^"]+)"/g)) add("adapter:" + slug, agents);
  return found;
}

export function parse(text, sources) {
  const core = [], observations = [];
  const journeys = new Map(), owners = new Map(), signatures = new Map();
  const errors = [], references = new Map();
  let current;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("| observe.")) {
      const [id, targets, note, ...extra] = line.split("|").slice(1, -1).map(x => x.trim());
      if (!/^observe\.[a-z]+$/.test(id) || !targets || !note || extra.length || observations.some(o => o.id === id)) {
        throw Error("无效观察 " + line);
      }
      observations.push({ id, targets: targets.split(/\s+/), note });
    } else if (line.startsWith("| core.")) {
      const fields = line.split("|").slice(1, -1).map(x => x.trim());
      const [id, kind, action, expected, proof] = fields;
      if (current || fields.length !== 5 || fields.some(x => !x)) throw Error("无效核心项 " + line);
      core.push({ id, kind, action, expected, proof, journey: "core" });
    } else if (line.startsWith("## ")) {
      const [, id, title] = line.match(/^## ([a-z]+) (.+)$/) ?? [];
      if (!id || id === "core" || journeys.has(id)) throw Error("旅程标题错误或重复 " + line);
      current = { id, title, checks: [] };
      journeys.set(id, current);
    } else if (line.startsWith("- ")) {
      const [, key, value] = line.match(/^- (关联|起点|恢复|风险|共用|分端) (.+)$/) ?? [];
      if (!key || !current || current[key]) throw Error("元数据错误或重复 " + line);
      current[key] = value;
    } else if (line.startsWith("|") && !line.startsWith("| 核心 ") && !line.startsWith("| 功能 ") && !line.startsWith("| 观察 ") && !line.startsWith("|---")) {
      const fields = line.split("|").slice(1, -1).map(x => x.trim());
      const [id, tier, anchors, action, expected, proof] = fields;
      if (fields.length !== 6 || fields.some(x => !x) || !current || !/^[a-z]+\.[a-z]+$/.test(id) ||
          !id.startsWith(current.id + ".")) throw Error("无效检查点 " + line);
      const [kind, os, extra] = tier.split("/").reverse();
      if (!kinds.has(kind) || (os !== undefined && !["mac", "win"].includes(os)) || extra !== undefined ||
          (kind === "service") !== (id === "pair.live")) errors.push(id + " 证据类型错误");
      if (current.checks.some(c => c.id === id)) errors.push(id + " 重复检查点");
      const signature = (action + expected).replace(/\s/g, "");
      if (signatures.has(signature)) errors.push(id + " 动作与预期重复 " + signatures.get(signature));
      signatures.set(signature, id);
      for (const anchor of anchors.split(/\s+/)) {
        if (anchor.startsWith("+")) {
          const key = anchor.slice(1);
          const linked = references.get(key) ?? new Set();
          if (linked.has(id)) errors.push("重复关联 " + key + " " + id);
          references.set(key, linked.add(id));
          continue;
        }
        if (owners.has(anchor)) errors.push(anchor + " 重复归属 " + owners.get(anchor) + " " + id);
        if (!sources.has(anchor)) errors.push(id + " 失效入口 " + anchor);
        owners.set(anchor, id);
      }
      current.checks.push({ id, os, kind, anchors, action, expected, proof });
    }
  }
  const edges = new Set();
  for (const j of journeys.values()) {
    if (!j.checks.length || !j.关联 || !j.起点 || !j.恢复 || !j.风险) errors.push(j.id + " 缺少旅程信息");
    for (const policy of ["共用", "分端"]) {
      for (const name of j[policy]?.split(/\s+/) ?? []) {
        const row = j.checks.find(c => c.id === j.id + "." + name);
        if (!row || row.policy || row.os || row.kind !== "ab" && row.kind !== "provider") {
          errors.push("不可合并或重复的平台项 " + j.id + "." + name);
        } else row.policy = policy;
      }
    }
    j.links = new Set();
    for (const id of j.关联?.split(/\s+/) ?? []) {
      const edge = [id, j.id].sort().join("/");
      if (!journeys.has(id) || id === j.id || edges.has(edge)) errors.push("关联错误或重复 " + edge);
      edges.add(edge);
    }
  }
  for (const edge of edges) {
    const [a, b] = edge.split("/");
    journeys.get(a)?.links.add(b);
    journeys.get(b)?.links.add(a);
  }
  for (const key of sources.keys()) if (!owners.has(key)) errors.push("未覆盖 " + key);
  for (const [key, ids] of references) {
    if (!owners.has(key) || ids.has(owners.get(key))) errors.push("无效交叉入口 " + key);
  }
  if (core.map(c => c.id).join() !== "core.baseline,core.private,core.group,core.media,core.history,core.tools,core.restore" ||
      core.map(c => c.kind).join() !== "ab,ab,ab,ab,ab,provider,native") errors.push("七段核心顺序或证据类型错误");
  const checks = [...journeys.values()].flatMap(j => j.checks);
  for (const row of [...core, ...checks]) {
    row.assertions = row.expected.split("；").map(s => s.trim());
    if (new Set(row.assertions).size !== row.assertions.length || row.assertions.includes("")) errors.push(row.id + " 断言错误");
  }
  for (const o of observations) {
    if (!o.targets.every(id => checks.some(c => c.id === id))) errors.push(o.id + " 缺少受控对照");
  }
  if (errors.length) throw Error(errors.join("\n"));
  return { journeys, owners, sources, references, core, observations };
}

export function select(catalog, mode, target, platform, scope) {
  const { journeys, owners } = catalog;
  if (!["dev", "integration", "release"].includes(mode)) throw Error("未知模式 " + mode);
  if (mode === "release" ? target !== undefined || platform !== undefined : scope !== undefined || !target || !platforms.includes(platform)) {
    throw Error("dev / integration 须指定目标旅程和有效平台，release 不可缩减");
  }
  const selected = new Set([owners.get(target) ?? target, ...(catalog.references.get(target) ?? [])]);
  const applicable = c => !c.os || platform?.startsWith(c.os + "-");
  const direct = [...journeys.values()].filter(j =>
    j.checks.some(c => applicable(c) && (j.id === target || selected.has(c.id))));
  if (mode !== "release" && !direct.length) throw Error("未知目标或平台不适用 " + target + " " + platform);
  const related = new Set(direct.flatMap(j => [j.id, ...j.links]));
  const rows = [];
  for (const j of journeys.values()) {
    if (mode === "integration" && !related.has(j.id)) continue;
    for (const c of j.checks) {
      if (mode === "dev" && target !== j.id && !selected.has(c.id)) continue;
      for (const p of mode === "release" ? platforms : [platform]) {
        if (c.os && !p.startsWith(c.os + "-")) continue;
        rows.push({ ...c, key: p + "." + c.id, journey: j.id, platform: p });
      }
    }
  }
  if (mode === "release") return releaseRows(catalog, rows, scope);
  if (!rows.length) throw Error("目标平台无适用检查点");
  return rows;
}

export function releaseScope() {
  return { mac: "mac-arm64", win: "win-arm64", full: false, change: [], risk: [] };
}

// Keep the same platform/anchor expansion as dev. Extra targets can only add rows.
function releaseRows(catalog, matrix, scope = releaseScope()) {
  const { mac, win, full, change, risk } = scope;
  if (Object.keys(scope).sort().join() !== "change,full,mac,risk,win" ||
      !["win-arm64", "win-x64"].includes(win) || !["mac-arm64", "mac-x64"].includes(mac) || typeof full !== "boolean" ||
      !Array.isArray(change) || !Array.isArray(risk)) throw Error("发布范围无效");
  const extra = new Set();
  for (const item of [...change, ...risk]) {
    const [, platform, target] = typeof item === "string" && item.match(/^([^:]+):(.+)$/) || [];
    if (!target) throw Error("追加项需指定 平台:目标");
    for (const row of select(catalog, "dev", target, platform)) extra.add(row.key);
  }
  const rows = catalog.core.map(c => ({ ...c, platform: mac, key: mac + "." + c.id }));
  const packages = new Set(matrix.filter(c => c.kind === "package").map(c => c.key));
  for (const p of platforms) {
    for (const id of ["install.fresh", "install.check", "install.upgrade"]) {
      if (!packages.has(p + "." + id)) throw Error("发行必验项缺失 " + p + "." + id);
    }
  }
  // Never fold an explicit architecture, including when combined with --full.
  return rows.concat(matrix.filter(c => packages.has(c.key) || extra.has(c.key) ||
    (full && (!c.policy || c.platform === mac || (c.policy === "分端" && c.platform === win)))));
}
