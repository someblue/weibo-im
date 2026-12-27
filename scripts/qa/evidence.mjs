import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, inventory, parse, platforms, read, select } from "./catalog.mjs";

export const hash = value => createHash("sha256").update(value).digest("hex");
export const digest = value => hash(JSON.stringify(value));
export const hex = s => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
export const load = file => JSON.parse(readFileSync(file, "utf8"));
export const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
export const fields = ["取证", "系统", "架构", "版本", "提交", "构建", "动作", "实见", "对端或系统", "证据编号", "恢复"];
export const fieldsFor = meta => meta.scope ? [...fields, "输入至可见", "取证耗时"] : fields;
const buildId = s => typeof s === "string" && /^[a-zA-Z0-9_-]{6,128}$/.test(s);
const filled = s => typeof s === "string" && s.trim() && !/^(?:todo|待填|无|n\/a|null|undefined|[.\s—_-]+)$/i.test(s.trim());
const native = platform => platform.replace("mac-", "darwin-").replace(/^win-/, "win32-");
const check = (ok, message) => { if (!ok) throw Error(message); };

export function pin(dir, rows, meta, path) {
  const bytes = readFileSync(path);
  const manifest = JSON.parse(bytes.toString("utf8"));
  const row = rows.find(r => r.kind !== "service" && native(r.platform) === manifest.platform);
  check(row && manifest.revision === meta.revision && buildId(manifest.buildId) &&
    manifest.dirty === false && !manifest.qaSlot, "需要本轮指定平台的干净产品 manifest");
  save(join(dir, "results", row.platform + ".build.json"), {
    run: meta.id, scope: digest(meta), platform: row.platform, revision: meta.revision,
    buildId: manifest.buildId, manifest: hash(bytes),
  });
}

export function validateService(e, meta, row) {
  const validPort = n => Number.isInteger(n) && n >= 49152 && n <= 65535;
  check(e?.run === meta.id && e.revision === meta.revision && e.version === meta.version &&
    e.platform === native(row.platform) && buildId(e.buildId) && /^v\d+\.\d+\.\d+$/.test(e.node) &&
    Number(e.node.slice(1).split(".")[0]) >= 22 && e.schema === 17 &&
    Array.isArray(e.ports) && e.ports.length === 2 && e.ports.every(validPort) && e.ports[0] !== e.ports[1] &&
    e.whoami === "exit 4 SESSION_MISSING" && e.concurrentOwners === 2 &&
    ["crossTargetRefused", "reboundRefused", "isolatedStoreProbe", "survivorRechecked", "cleanedPair"]
      .every(key => e[key] === true), row.key + " 服务证据缺失或不符");
}

function duration(value) {
  const match = /^(\d+(?:\.\d+)?) *(?:ms|s|min|毫秒|秒|分钟)$/.exec(value);
  return match && Number.isFinite(Number(match[1]));
}

function validateDetails(details, row, meta, build) {
  const [os, arch] = row.platform.split("-");
  const system = os === "mac" ? /^macOS \d+(?:\.\d+){0,3}$/ : /^Windows \d+(?:\.\d+){0,3}$/;
  const required = fieldsFor(meta);
  check(build && details && Object.keys(details).length === required.length &&
    required.every(k => filled(details[k])) && details.取证 === row.kind && system.test(details.系统) &&
    details.架构 === arch && details.版本 === meta.version && details.提交 === meta.revision &&
    details.构建 === build.buildId, row.key + " 请先 bind 并核对取证类型、系统、架构、候选与全部实测字段");
  if (meta.scope) {
    const reason = /^不适用[：:](.+)$/.exec(details.输入至可见)?.[1];
    check((duration(details.输入至可见) || filled(reason)) && duration(details.取证耗时),
      row.key + " 耗时需非负数和单位，确无可见反馈的步骤请注明不适用原因");
  }
}

function binding(row, meta) {
  return { run: meta.id, scope: digest(meta), revision: meta.revision, version: meta.version,
    catalog: meta.catalog, key: row.key, platform: row.platform, kind: row.kind };
}

// The same validator runs before writing and when reading a result copied from another machine.
function validate(event, row, meta, build) {
  check(event && Object.entries(binding(row, meta)).every(([k, v]) => event[k] === v) &&
    Number.isFinite(Date.parse(event.time)) && Date.parse(event.time) >= Date.parse(meta.started),
  row.key + " 记录轮次、候选或范围不符");
  if (event.state === "blocked" || event.state === "skip" || (event.state === "fail" && row.kind === "service")) {
    check(filled(event.reason), row.key + " 需要原因和恢复条件");
    return;
  }
  check(["pass", "fail"].includes(event.state), row.key + " 无效判定");
  if (row.kind === "service") {
    validateService(event.evidence, meta, row);
    check(event.buildId === event.evidence.buildId, row.key + " 服务构建不符");
  } else {
    validateDetails(event.details, row, meta, build);
    check(event.buildId === build.buildId && event.manifest === build.manifest, row.key + " 包摘要不符");
  }
}

export function record(dir, row, meta, data, build) {
  const event = { ...binding(row, meta), time: new Date().toISOString(), ...data,
    buildId: data.evidence?.buildId ?? build?.buildId, manifest: build?.manifest };
  validate(event, row, meta, build);
  save(join(dir, "results", row.key + ".json"), event);
}

export function invalidate(dir, row, meta, event, reason) {
  check(event?.state === "pass" && filled(reason), "只能作废已有通过，需填失败原因");
  save(join(dir, "results", row.key + ".invalid.json"), {
    ...binding(row, meta), time: new Date().toISOString(), invalidates: digest(event), reason, state: "fail",
  });
}

export function report(dir, rows, meta) {
  const folder = join(dir, "results");
  const files = new Set(readdirSync(folder, { withFileTypes: true }).map(entry => {
    check(entry.isFile(), "禁止非普通结果文件 " + entry.name);
    return entry.name;
  }));
  const builds = new Map(), events = new Map(), evidence = [];
  const groups = { pass: [], fail: [], blocked: [], skip: [], pending: [] };
  for (const p of new Set(rows.filter(r => r.kind !== "service").map(r => r.platform))) {
    const name = p + ".build.json";
    if (!files.delete(name)) continue;
    const build = load(join(folder, name));
    check(build.run === meta.id && build.scope === digest(meta) && build.platform === p &&
      build.revision === meta.revision && hex(build.manifest) && buildId(build.buildId), name + " 绑定不符");
    builds.set(p, build);
    evidence.push(build);
  }
  for (const row of rows) {
    const name = row.key + ".json";
    if (!files.delete(name)) {
      groups.pending.push(row.key);
      continue;
    }
    const event = load(join(folder, name));
    validate(event, row, meta, builds.get(row.platform));
    events.set(row.key, event);
    evidence.push(event);
    const invalid = row.key + ".invalid.json";
    if (files.delete(invalid)) {
      const err = load(join(folder, invalid));
      check(event.state === "pass" && err.state === "fail" && err.invalidates === digest(event) &&
        Object.entries(binding(row, meta)).every(([k, v]) => err[k] === v) &&
        Date.parse(err.time) >= Date.parse(event.time) && filled(err.reason), invalid + " 无效作废记录");
      evidence.push(err);
      groups.fail.push(row.key);
    } else groups[event.state].push(row.key);
  }
  check(!files.size, "多余或冲突文件 " + [...files].join(" "));
  const code = groups.fail.length ? 1 : groups.blocked.length ? 2 : groups.skip.length ? 3 : groups.pending.length ? 4 : 0;
  return { dir, groups, builds, events, code, evidence };
}

export const planDigest = (scope, rows) => digest({ scope, keys: rows.map(row => row.key) });

export function review(meta, result, round, actor, confirmation) {
  check(meta.mode === "release" && hex(round) && meta.round === round && hex(actor) && confirmation === "--verified",
    "仅限已核对原证的发布轮，需提供创建时的 review round 和验收者摘要");
  // Re-read the canonical set, including any invalidations since the caller's last report.
  const text = read("docs/testing/regression.md");
  check(meta.scope && meta.revision === git("rev-parse", "HEAD") &&
    meta.version === JSON.parse(read("package.json")).version &&
    meta.catalog === hash(text.replaceAll("\r\n", "\n")) &&
    digest(load(join(result.dir, "run.json"))) === digest(meta), "须按原候选、原清单和原范围核验");
  const required = select(parse(text, inventory()), meta.mode, meta.target, meta.platform, meta.scope);
  check(planDigest(meta.scope, required) === meta.plan, "发布范围与开轮不符");
  const { groups, evidence, builds, code } = report(result.dir, required, meta);
  if (code === 0) {
    check(meta.scope.full === true, "默认范围不能交付整版通过摘要");
    check(platforms.every(p => builds.has(p)) && groups.pass.length === required.length,
      "仍有缺口，不能交付通过摘要");
  } else check(code === 1, "仍有缺口，不能交付通过摘要");
  const candidate = meta.revision;
  return { candidate, round, regression: {
    candidate, kind: "real", result: code === 0 ? "pass" : "fail", actor,
    proof: digest({ meta, evidence }), unverified: groups.pending.length + groups.skip.length + groups.blocked.length,
  } };
}
