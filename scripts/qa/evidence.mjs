import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readFileSync, readdirSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { git, inventory, parse, platforms, read, select } from "./catalog.mjs";

export const hash = value => createHash("sha256").update(value).digest("hex");
export const digest = value => hash(JSON.stringify(value));
export const hex = s => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
export function load(file, identifiers) {
  check(lstatSync(file).isFile(), "记录须为普通文件");
  const bytes = readFileSync(file);
  const value = JSON.parse(bytes);
  if (identifiers) {
    identifiers.add(hash(bytes));
    identifiers.add(digest(value));
  }
  return value;
}

// Reject redirected ancestors as well as a redirected leaf. macOS aliases
// /var and /tmp to /private even for a fresh system temporary directory.
export function privateRun(dir) {
  const path = resolve(dir);
  const expected = process.platform === "darwin" ? path.replace(/^\/(tmp|var)\//, "/private/$1/") : path;
  check(realpathSync.native(path) === expected, "运行路径不能通过链接转向其他目录");
  for (const folder of [path, join(path, "results")]) {
    const stat = lstatSync(folder);
    check(stat.isDirectory() && (process.platform === "win32" ||
      (stat.uid === process.getuid() && !(stat.mode & 0o077))), "需要本人独占的普通运行目录和结果目录");
  }
  return path;
}
export const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
export const fieldsFor = (meta, row) => [
  "取证", "系统", "架构", "版本", "提交", "构建", "角色", "对象", "取证时间", "动作",
  ...row.assertions.map((_, i) => "实见" + (i + 1)), "对端或系统", "在途", "恢复",
  ...(meta.scope ? ["输入至可见", "取证耗时"] : []),
];
const buildId = s => typeof s === "string" && /^[a-zA-Z0-9_-]{6,128}$/.test(s);
const filled = s => typeof s === "string" && s.trim() && !/^(?:todo|待填|无|n\/a|null|undefined|[.\s—_-]+)$/i.test(s.trim());
const native = platform => platform.replace("mac-", "darwin-").replace(/^win-/, "win32-");
const check = (ok, message) => { if (!ok) throw Error(message); };

// Consume only the identity part of an independently verified producer ticket.
// Neither the QA directory nor a review payload may choose these inputs.
export function frozenPackages(meta) {
  const { IM_QA_TICKET: ticketFile, IM_QA_MANIFEST: original } = process.env;
  const readOriginal = path => {
    const stat = path && lstatSync(path);
    check(stat && stat.isFile() && stat.size <= 512 * 1024, "缺受信批次原件");
    return readFileSync(path);
  };
  const ticketBytes = readOriginal(ticketFile);
  const ticket = JSON.parse(ticketBytes);
  const raw = readOriginal(original);
  const number = n => Number.isSafeInteger(n) && n > 0;
  const sha = s => typeof s === "string" && /^[a-f0-9]{40}$/.test(s);
  check(ticket.manifest === hash(raw) && sha(ticket.sha) && ticket.sha === meta.revision &&
    sha(ticket.main) && ticket.attempt <= 3 && Object.keys(ticket).length === 10 && ticket.tag === "v" + meta.version &&
    [ticket.run, ticket.attempt, ticket.bundle, ticket.job, ticket.bytes].every(number) && hex(ticket.zip),
    "原清单与独立批次、版本或候选不符");
  const batch = JSON.parse(raw);
  check(batch.schema === 3 && batch.repository === "someblue/weibo-im" && batch.repository_id === 1356000418 &&
    batch.workflow === ".github/workflows/release.yml" && batch.workflow_id === 437099190 &&
    Object.keys(batch.source).length === 5 && ["sha", "main", "tag", "run", "attempt"].every(k => batch.source[k] === ticket[k]) &&
    number(batch.signer) && batch.signer !== ticket.job && Object.keys(batch.packages).length === 4,
    "生产来源、签名或冻结作业不符");
  const seal = digest([ticket.manifest, ticket.bundle, ticket.job, ticket.bytes, ticket.zip]);
  const expected = new Map(), jobs = new Set([batch.signer, ticket.job]), artifacts = new Set([ticket.bundle]);
  const payloads = new Set(), runtimes = new Set();
  for (const platform of platforms) {
    const mac = platform.startsWith("mac-");
    const arch = mac && platform === "mac-x64" ? "x86_64" : platform.split("-")[1];
    const name = (mac ? "macos" : "windows") + "-release-" + arch;
    const base = "Weibo-IM-" + (mac ? "macOS-" : "Windows-") + arch;
    const { identity: id, files, artifact, producer, mode } = batch.packages[name];
    check(id.revision === ticket.sha && id.platform === native(platform) && buildId(id.buildId) && hex(id.runtime) &&
      id.tag === ticket.tag && id.run === ticket.run && id.main === ticket.main &&
      number(id.attempt) && id.attempt <= ticket.attempt && id.attempt === producer.attempt &&
      number(id.job) && id.job === producer.job && !jobs.has(id.job) &&
      producer.name === (mac ? "Mac " : "package-windows / Windows ") + arch &&
      number(artifact.id) && !artifacts.has(artifact.id) && artifact.name === name &&
      number(artifact.size_in_bytes) && /^sha256:[a-f0-9]{64}$/.test(artifact.digest) &&
      Date.parse(artifact.created_at) <= Date.now() && Date.parse(artifact.expires_at) > Date.now() &&
      !runtimes.has(id.runtime) && mode === (mac ? "release-adhoc" : "unsigned-publisher"),
      "平台、生产批次或运行时身份不符");
    jobs.add(id.job);
    artifacts.add(artifact.id);
    runtimes.add(id.runtime);
    // Windows installs and updates with one EXE. Each Mac ships two distinct files.
    for (const ext of mac ? [".dmg", ".app.tar.gz"] : [".exe"]) {
      const file = files[base + ext], asset = batch.assets[base + ext];
      check(number(file.bytes) && hex(file.sha256) && file.bytes === asset.bytes && file.sha256 === asset.sha256,
        "原件与汇总清单不符");
      check(!payloads.has(file.sha256), "安装或更新载荷复用");
      payloads.add(file.sha256);
    }
    const key = base + (mac ? ".dmg" : ".exe");
    const file = files[key];
    expected.set(platform, { name: key, bytes: file.bytes, package: file.sha256, manifest: id.runtime, buildId: id.buildId });
  }
  const identifiers = [hash(ticketBytes), ticket.manifest, ticket.zip, batch.updaterKey, ...runtimes, ...payloads,
    ...Object.values(batch.packages).flatMap(p => [p.artifact.digest.slice(7), p.identity.buildId])];
  return { seal, manifest: ticket.manifest, expected, ...(meta.scope044 && { identifiers }) };
}

function matchPackages(meta, builds) {
  const batch = frozenPackages(meta);
  check(meta.seal === batch.seal, "受测批次已变化");
  for (const [platform, build] of builds) {
    const item = batch.expected.get(platform);
    check(["manifest", "package", "buildId"].every(k => item[k] === build[k]),
      "安装包、运行时与目标平台不符");
  }
  return batch;
}

// Compare target releases numerically, including candidates for the same target.
function olderTarget(left, right) {
  const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?$/;
  const a = version.exec(left), b = version.exec(right);
  check(a && b, "版本格式不符");
  for (let i = 1; i <= 3; i++) {
    if (a[i] !== b[i]) return BigInt(a[i]) < BigInt(b[i]);
  }
  return false;
}

// The 044 names remain part of the CLI and on-disk format.
export const onsite044 = row => row.platform === "mac-arm64";
const cancelled044 = Object.freeze(["mac.in-app-auto-upgrade"]);
const directions044 = Object.freeze(["mac-to-windows", "windows-to-mac"]);
const mixed = row => onsite044(row) && row.kind === "transfer" && row.journey === "backup";
const disposition = row => row.platform === "mac-x64" ? "skip-intel" : !onsite044(row) ? "defer-windows" :
  mixed(row) ? "arm-only" : "required";

// Independent checks remain mandatory even when no local desktop is available.
function independent044(rows) {
  return ["cloud.win-x64.checks", "cloud.win-x64.export", "cloud.win-x64.restore",
    ...platforms.flatMap(p => ["build", "artifact", "update-manifest", "update-signature", "reject-bad-update"]
      .map(k => p + "." + k)),
    ...rows.filter(r => !onsite044(r)).flatMap(r => r.assertions.flatMap((a, i) =>
      a.startsWith("对照 ") ? [r.key + "#" + (i + 1)] : []))];
}

export function plan044(meta, rows) {
  check(meta.mode === "release" && meta.scope.full === true && meta.scope.mac === "mac-arm64" && !olderTarget(meta.version, "0.4.4") &&
    git("show", "HEAD:docs/testing/regression.md") === read("docs/testing/regression.md").replaceAll("\r\n", "\n").trim() &&
    hex(meta.round) && hex(meta.actor) && meta.actor !== meta.round &&
    JSON.parse(git("show", "HEAD:package.json")).version === meta.version &&
    meta.revision === git("rev-parse", "HEAD"), "范围决定与版本或轮次不符");
  const { manifest, seal } = matchPackages(meta, []);
  return { policy: "local-mac-arm64-scoped", tag: "v" + meta.version, candidate: meta.revision, round: meta.round,
    actor: meta.actor, manifest, seal, catalog: meta.catalog, scope: meta.scope,
    cancelled: cancelled044, deferred: directions044,
    independent: independent044(rows),
    actions: rows.map(r => [r.key, disposition(r),
      digest([r.kind, r.action, r.assertions, r.proof])]),
    decision: "", risk: "", until: "" };
}

function original044(path, pin) {
  const stat = path && lstatSync(path);
  check(hex(pin) && stat?.isFile() && stat.nlink === 1 && stat.size <= 512 * 1024 &&
    (process.platform === "win32" || (stat.uid === process.getuid() && !(stat.mode & 0o077))),
    "缺范围原件或独立摘要");
  const bytes = readFileSync(path);
  check(hash(bytes) === pin && bytes.length, "范围摘要变化");
  return bytes;
}

export function scope044(meta, rows) {
  const { IM_QA_SCOPE_044: path, IM_QA_SCOPE_044_SHA256: plan } = process.env;
  const bytes = original044(path, plan);
  const { policy, decision, risk, until } = JSON.parse(bytes);
  const draft = plan044(meta, rows);
  if (draft.tag === "v0.4.4" && policy === "v0.4.4-mac-arm64-v2") draft.policy = policy;
  const ids = [decision, risk, plan, meta.actor, meta.round, draft.manifest, draft.seal, meta.catalog];
  check(ids.every(id => hex(id) && !/^0+$/.test(id)) && new Set(ids).size === ids.length &&
    typeof until === "string" && Date.parse(until) > Date.now() && new Date(until).toISOString() === until &&
    bytes.equals(Buffer.from(JSON.stringify({ ...draft, decision, risk, until }, null, 2) + "\n")),
    "范围原件已失效或与计划不符");
  original044(process.env.IM_QA_DECISION_044, decision);
  original044(process.env.IM_QA_RISK_044, risk);
  return { policy: draft.policy, decision, risk, plan };
}

// The same source may cover multiple checks in its own domain. Only controlled
// comparisons may share a record across platforms, never a desktop observation.
function checks044(meta, rows, approved, context, sources) {
  const { IM_QA_CHECKS_044: path, IM_QA_CHECKS_044_SHA256: pin } = process.env;
  const reserved = new Set([approved.decision, approved.risk, approved.plan, meta.actor, meta.round,
    meta.catalog, meta.seal, meta.plan, ...context.identifiers, ...matchPackages(meta, []).identifiers,
    ...rows.map(r => digest([r.kind, r.action, r.assertions, r.proof]))]);
  const domains = new Map();
  if (sources || path || pin) {
    const raw = original044(path, pin);
    const keys = independent044(rows);
    const { checks } = JSON.parse(raw);
    check(!reserved.has(pin) && Array.isArray(checks) && checks.length === keys.length &&
      raw.equals(Buffer.from(JSON.stringify({ plan: approved.plan, checks }, null, 2) + "\n")),
      "独立核验索引不符");
    reserved.add(pin);
    const folder = path + ".d";
    const privateFile = stat => process.platform === "win32" || (stat.uid === process.getuid() && !(stat.mode & 0o077));
    const dir = lstatSync(folder);
    check(dir.isDirectory() && privateFile(dir), "独立原件目录不符");
    for (const [i, pair] of checks.entries()) {
      check(Array.isArray(pair) && pair.length === 2 && pair[0] === keys[i], "独立核验项不符");
      const [key, h] = pair;
      const domain = key.includes("#") ? "control" : key.split(".")[0];
      check(hex(h) && !/^0+$/.test(h) && !reserved.has(h) &&
        (!domains.has(h) || domains.get(h) === domain), "独立原证跨目标或冒用标识");
      if (domains.has(h)) continue;
      const file = join(folder, h), stat = lstatSync(file);
      check(stat.isFile() && stat.nlink === 1 && privateFile(stat) && packageHash(file) === h,
        "独立核验原件不符");
      domains.set(h, domain);
    }
  }
  // On entry the index can still be pending. Repeat this check when it arrives.
  context.checkSources = () => {
    for (const h of context.sources.keys()) {
      check(!/^0+$/.test(h) && !reserved.has(h) && (!domains.has(h) ||
        (domains.get(h) === "control" && context.controls?.has(h))), "实见原证跨目标或冒用标识");
    }
  };
  context.checkSources();
  if (sources) {
    for (const h of domains.keys()) sources.add(h);
    for (const h of [approved.decision, approved.risk, approved.plan, pin]) sources.add(h);
  }
  return pin;
}

function packageHash(file) {
  const stat = file && lstatSync(file);
  check(stat && stat.isFile() && stat.size > 0, "管理轮须提供受测安装包原件");
  const sum = createHash("sha256"), buffer = Buffer.alloc(1024 * 1024);
  const fd = openSync(file, "r");
  try {
    let n;
    while ((n = readSync(fd, buffer)) > 0) sum.update(buffer.subarray(0, n));
    return sum.digest("hex");
  } finally {
    closeSync(fd);
  }
}

export function pin(dir, rows, meta, path, installer) {
  check(lstatSync(path).isFile(), "manifest 须为普通文件");
  const bytes = readFileSync(path);
  const manifest = JSON.parse(bytes.toString("utf8"));
  const row = rows.find(r => r.kind !== "service" && native(r.platform) === manifest.platform);
  check(row && manifest.revision === meta.revision && buildId(manifest.buildId) &&
    manifest.dirty === false && !Object.hasOwn(manifest, "qaSlot") && !Object.hasOwn(manifest, "qaPort"),
    "需要本轮指定平台的干净产品 manifest");
  const binding = {
    run: meta.id, scope: digest(meta), platform: row.platform, revision: meta.revision,
    buildId: manifest.buildId, manifest: hash(bytes), ...(meta.round && { package: packageHash(installer) }),
  };
  if (meta.round) {
    const batch = matchPackages(meta, [[row.platform, binding]]);
    const expected = batch.expected.get(row.platform);
    check(basename(installer) === expected.name && lstatSync(installer).size === expected.bytes, "安装包名称或大小不符");
  }
  save(join(privateRun(dir), "results", row.platform + ".build.json"), binding);
}

const serviceFlags = ["crossTargetRefused", "reboundRefused", "isolatedStoreProbe", "survivorRechecked", "cleanedPair"];
const serviceFields = ["run", "revision", "buildId", "version", "node", "platform", "ports", "schema",
  "whoami", "concurrentOwners", ...serviceFlags];

export function validateService(e, meta, row) {
  const validPort = n => Number.isInteger(n) && n >= 49152 && n <= 65535;
  check(e && Object.keys(e).length === serviceFields.length && serviceFields.every(k => Object.hasOwn(e, k)) &&
    e.run === meta.id && e.revision === meta.revision && e.version === meta.version && typeof e.node === "string" &&
    e.platform === native(row.platform) && buildId(e.buildId) && /^v\d+\.\d+\.\d+$/.test(e.node) &&
    Number(e.node.slice(1).split(".")[0]) >= 22 && e.schema === 21 &&
    Array.isArray(e.ports) && e.ports.length === 2 && e.ports.every(validPort) && e.ports[0] !== e.ports[1] &&
    e.whoami === "exit 4 SESSION_MISSING" && e.concurrentOwners === 2 &&
    serviceFlags.every(key => e[key] === true), row.key + " 服务证据缺失或不符");
}

function duration(value) {
  const match = /^(\d+(?:\.\d+)?) *(?:ms|s|min|毫秒|秒|分钟)$/.exec(value);
  return match && Number.isFinite(Number(match[1]));
}

function validateDetails(event, row, meta, build) {
  const { details, state } = event;
  const [os, arch] = row.platform.split("-");
  const system = os === "mac" ? /^macOS \d+(?:\.\d+){0,3}$/ : /^Windows \d+(?:\.\d+){0,3}$/;
  const required = fieldsFor(meta, row);
  check(build && details && Object.keys(details).length === required.length &&
    required.every(k => filled(details[k])) && details.取证 === row.kind && system.test(details.系统) &&
    details.架构 === arch && details.版本 === meta.version && details.提交 === meta.revision &&
    details.构建 === build.buildId, row.key + " 请先 bind 并核对取证类型、系统、架构、候选与全部实测字段");
  const at = Date.parse(details.取证时间);
  check(/^\d{4}-\d\d-\d\dT.*Z$/.test(details.取证时间) && at >= Date.parse(meta.started) && at <= Date.parse(event.time),
    row.key + " 取证时间不在本轮内");
  const [role, peer, revision, id, ...extra] = details.角色.split("/");
  const official = /^官方\/[\w.-]*\d[\w.-]*$/.test(details.角色);
  const oldArm = meta.scope044 && role === "旧版" && peer === "mac-arm64" && id === undefined &&
    /^v?\d+\.\d+\.\d+$/.test(revision) && olderTarget(revision.replace(/^v/, ""), meta.version);
  const same = role === "同头" && platforms.includes(peer) && revision === meta.revision && buildId(id) && !extra.length;
  check(row.kind === "ab" ? official || (row.journey === "core" && same) :
    row.kind === "transfer" ? same || oldArm || ((!meta.scope044 || state === "fail") &&
      /^旧版\/v?\d+\.\d+\.\d+$/.test(details.角色)) : details.角色 === row.kind,
    row.key + " 对端角色或构建不符");
  check(/^[A-Za-z][\w-]*\/[A-Za-z][\w-]*\/(?:收|发|双向|只读|本机)$/.test(details.对象),
    row.key + " 须填身份及会话别名和方向");
  // Only exact, field-specific non-results contradict a pass. Negative observations can be valid.
  const observed = (value, missing) => filled(value) && (state !== "pass" || value.trim() !== missing);
  let failed = false;
  for (const [i, assertion] of row.assertions.entries()) {
    const [result, source, observation, ...rest] = details["实见" + (i + 1)].split("|");
    const kind = assertion.startsWith("对照 ") ? "对照" : "实测";
    check((result === kind || (state === "fail" && ["失败", "未验"].includes(result))) &&
      (result === "未验" ? source === "-" : hex(source)) && observed(observation, "未验") && !rest.length,
      row.key + " 请逐个填写断言结果、来源摘要和实际结果 " + (i + 1));
    failed ||= result === "失败";
  }
  check(state === "pass" ? details.在途 === "0" && /^已复核[：:]/.test(details.恢复) && observed(details.恢复.slice(4), "未恢复") &&
    /^已核[：:]/.test(details.对端或系统) && observed(details.对端或系统.slice(3), "未确认") : failed,
    row.key + " 核对独立失败、对端或系统回执、在途和恢复");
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
    Date.parse(event.time) <= Date.now() && Date.parse(event.time) >= Date.parse(meta.started),
  row.key + " 记录轮次、候选或范围不符");
  if (event.state === "blocked" || event.state === "skip") {
    check(filled(event.reason), row.key + " 需要原因和恢复条件");
    return;
  }
  check(["pass", "fail"].includes(event.state) && !Object.hasOwn(event, "reason"), row.key + " 无效判定");
  if (row.kind === "service") {
    validateService(event.evidence, meta, row);
    check(event.buildId === event.evidence.buildId, row.key + " 服务构建不符");
  } else {
    validateDetails(event, row, meta, build);
    check(event.buildId === build.buildId && event.manifest === build.manifest && event.package === build.package, row.key + " 包摘要不符");
  }
}

function verifyContext(row, event, meta, context) {
  if (meta.scope044 && event.state === "pass") {
    const peer = event.details?.角色;
    if (!onsite044(row) || (peer?.startsWith("同头/") && !peer.startsWith("同头/mac-arm64/")))
      context.conflict = "本版仅可登记 ARM Mac 现场通过";
  }
  if (event.state === "fail" && row.kind !== "service") {
    for (const i of row.assertions.keys()) {
      const [, source] = event.details["实见" + (i + 1)].split("|");
      if (hex(source)) context.failedSources.add(source);
    }
  }
  if (event.state === "pass" && row.kind !== "service") {
    const d = event.details;
    if (meta.scope && d.角色.startsWith("同头/")) {
      const [, peer, , peerBuild] = d.角色.split("/");
      check(context.builds.get(peer)?.buildId === peerBuild, row.key + " 另一候选未绑定或构建不符");
    }
    if (row.journey === "core") {
      const [account, chat, direction] = d.对象.split("/");
      context.subject ??= digest([account, d.系统]);
      check(context.subject === digest([account, d.系统]), row.key + " 七段身份或系统变化");
      if (["core.baseline", "core.private", "core.restore"].includes(row.id)) {
        context.chat ??= chat;
        check(chat === context.chat, row.key + " 基线私聊对象变化");
      }
      if (["core.private", "core.group", "core.media"].includes(row.id)) {
        check(direction === "双向", row.key + " 需双向收发实证");
      }
    }
    if (row.journey === "core" && row.kind === "ab") {
      context.corePeer ??= d.角色;
      check(d.角色 === context.corePeer, row.key + " 七段对端角色或构建变化");
    }
    for (const i of row.assertions.keys()) {
      const [kind, source] = d["实见" + (i + 1)].split("|");
      const identity = digest([kind, row.platform, event.manifest, d.系统, d.角色, d.对象, d.取证时间]);
      if (context.sources.has(source) && context.sources.get(source) !== identity) context.conflict = row.key + " 原证跨对象或环境复用";
      if (meta.scope044 && kind === "对照") (context.controls ??= new Set()).add(source);
      context.sources.set(source, identity);
    }
  }
}

export function record(dir, row, meta, data, build, context) {
  const event = { ...binding(row, meta), time: new Date().toISOString(), ...data,
    buildId: data.evidence?.buildId ?? build?.buildId, manifest: build?.manifest, package: build?.package };
  validate(event, row, meta, build);
  if (context) {
    if (event.state === "pass") check(!context.packageConflict, context.packageConflict);
    verifyContext(row, event, meta, context);
    if (meta.scope044 && event.state === "pass") {
      check(context.checkSources, "失败轮不能追加受限通过");
      context.checkSources();
    }
    check(!context.conflict, context.conflict);
  }
  save(join(privateRun(dir), "results", row.key + ".json"), event);
}

export function invalidate(dir, row, meta, event, reason) {
  check(event?.state === "pass" && filled(reason), "只能作废已有通过，需填失败原因");
  save(join(privateRun(dir), "results", row.key + ".invalid.json"), {
    ...binding(row, meta), time: new Date().toISOString(), invalidates: digest(event), reason, state: "fail",
  });
}

// A confirmed defect outside the selected rows is never a positive observation.
export function defect(dir, meta, reason) {
  check(filled(reason), "需填写失败事实和证据编号");
  save(join(privateRun(dir), "results", "defect.json"), {
    scope: digest(meta), state: "fail", time: new Date().toISOString(), reason,
  });
}

export function report(dir, rows, meta, collectConflicts = false) {
  const folder = join(privateRun(dir), "results");
  const files = new Set(readdirSync(folder, { withFileTypes: true }).map(entry => {
    check(entry.isFile(), "禁止非普通结果文件");
    return entry.name;
  }));
  const builds = new Map(), events = new Map(), evidence = [];
  const groups = { pass: [], fail: [], blocked: [], skip: [], pending: [] };
  if (meta.scope044) Object.assign(groups, { deferred: [], intelSkipped: [], macOnly: [],
    crossDevice: directions044, cancelled: cancelled044,
    independentPending: independent044(rows) });
  const context = { builds, sources: new Map(), failedSources: new Set() };
  if (meta.scope044) {
    // Neither the actual bytes nor the parsed identity can stand in for evidence.
    context.identifiers = new Set();
    check(isDeepStrictEqual(load(join(dir, "run.json"), context.identifiers), meta), "运行记录变化");
  }
  if (files.delete("defect.json")) {
    const item = load(join(folder, "defect.json"));
    check(item.scope === digest(meta) && item.state === "fail" && filled(item.reason) &&
      Date.parse(item.time) >= Date.parse(meta.started) && Date.parse(item.time) <= Date.now(), "范围外失败记录不符");
    groups.fail.push("defect");
    evidence.push(item);
  }
  for (const p of new Set(rows.filter(r => r.kind !== "service").map(r => r.platform))) {
    const name = p + ".build.json";
    if (!files.delete(name)) continue;
    const build = load(join(folder, name), context.identifiers);
    check(build.run === meta.id && build.scope === digest(meta) && build.platform === p &&
      build.revision === meta.revision && hex(build.manifest) && (!meta.round || hex(build.package)) && buildId(build.buildId), name + " 绑定不符");
    builds.set(p, build);
    evidence.push(build);
  }
  for (const row of rows) {
    const name = row.key + ".json";
    if (!files.delete(name)) {
      if (meta.scope044 && !onsite044(row)) {
        (row.platform === "mac-x64" ? groups.intelSkipped : groups.deferred).push(row.key);
      } else groups.pending.push(row.key);
      continue;
    }
    const event = load(join(folder, name));
    validate(event, row, meta, builds.get(row.platform));
    verifyContext(row, event, meta, context);
    events.set(row.key, event);
    evidence.push(event);
    const invalid = row.key + ".invalid.json";
    if (files.delete(invalid)) {
      const err = load(join(folder, invalid));
      check(event.state === "pass" && err.state === "fail" && err.invalidates === digest(event) &&
        Object.entries(binding(row, meta)).every(([k, v]) => err[k] === v) &&
        Date.parse(err.time) >= Date.parse(event.time) && Date.parse(err.time) <= Date.now() &&
        filled(err.reason), invalid + " 无效作废记录");
      evidence.push(err);
      groups.fail.push(row.key);
    } else if (meta.scope044 && mixed(row) && event.state === "pass") groups.macOnly.push(row.key);
    else groups[event.state].push(row.key);
  }
  check(!files.size, "有多余或冲突文件");
  // Structural damage remains fatal. A well-formed but conflicting observation
  // cannot hide a verified negative here or in another directory.
  if (meta.round && builds.size) {
    try { matchPackages(meta, builds); }
    catch { context.packageConflict = "缺失或冲突的冻结批次原件"; }
  }
  if (meta.scope044) groups.unbound = platforms.filter(p => !builds.has(p));
  if (!collectConflicts && !groups.fail.length) {
    if (meta.round && meta.scope?.full && meta.version === "0.4.4") check(meta.scope044, "本版缺范围决定");
    if (meta.scope044) {
      const approved = scope044(meta, rows);
      check(meta.scope044 === approved.plan, "范围复核不符");
      if (checks044(meta, rows, approved, context)) {
        groups.independentVerified = groups.independentPending;
        groups.independentPending = [];
      }
    }
    check(!context.conflict, context.conflict);
    check(!context.packageConflict, context.packageConflict);
  }
  const code = groups.fail.length ? 1 : context.conflict || context.packageConflict ? 64 :
    groups.blocked.length ? 2 : groups.skip.length ? 3 :
    groups.pending.length || groups.unbound?.length || groups.independentPending?.length ? 4 : meta.scope044 ? 5 : 0;
  return { dir, groups, builds, events, code, evidence, sources: context.sources, context };
}

export const planDigest = (scope, rows) => digest({ scope, keys: rows.map(row => row.key) });

// Re-read the selected run and every companion filed under this management round.
// A caller's filtered rows, old status or digest are never authoritative.
function reconcile(dir, meta, round, actor) {
  const text = read("docs/testing/regression.md");
  const catalog = parse(text, inventory());
  dir = privateRun(dir);
  const prefix = "im-run-" + round + "-";
  check(git("show", "HEAD:docs/testing/regression.md") === text.replaceAll("\r\n", "\n").trim(),
    "不能用未提交的清单判定整版");
  check(hex(round) && hex(actor) && meta.actor === actor && meta.round === round && meta.revision === git("rev-parse", "HEAD") &&
    meta.version === JSON.parse(read("package.json")).version && meta.catalog === hash(text.replaceAll("\r\n", "\n")),
    "须按原候选、原清单和原范围核验");
  const entries = readdirSync(dirname(dir), { withFileTypes: true }).filter(e => e.name.startsWith(prefix));
  check(entries.some(e => e.name === basename(dir)), "须保留原轮目录名并汇齐同轮记录");
  const bundles = [], sources = new Set(), identities = new Map(), conflicts = new Set();
  const match = (key, value) => {
    if (identities.has(key) && identities.get(key) !== value) conflicts.add(key);
    identities.set(key, value);
  };
  const affected = new Set();
  let missing = 0, failed = false, full = 0, scopedRows, scopedContext;
  for (const entry of entries) {
    check(entry.isDirectory(), "同轮目录不符");
    const path = join(dirname(dir), entry.name);
    const file = join(path, "run.json");
    check(lstatSync(file).isFile(), "轮次记录须为普通文件");
    const m = load(file);
    check(m.round === round && m.mode === "release" && m.scope && m.revision === meta.revision &&
      m.catalog === meta.catalog && m.version === meta.version && /^[a-f0-9-]{36}$/.test(m.id) &&
      Date.parse(m.started) <= Date.now() && (entry.name !== basename(dir) || digest(m) === digest(meta)),
      "同轮记录与开轮不符");
    const rows = select(catalog, m.mode, m.target, m.platform, m.scope);
    check(planDigest(m.scope, rows) === m.plan, "发布范围与开轮不符");
    const result = report(path, rows, m, true);
    const { groups, evidence, builds } = result;
    if (result.context.conflict) conflicts.add(result.context.conflict);
    if (result.context.packageConflict) conflicts.add(result.context.packageConflict);
    match("冻结批次", m.seal);
    match("范围决定", m.scope044);
    if (m.scope044) {
      scopedRows = rows;
      scopedContext = result.context;
      for (const row of rows) if (disposition(row) !== "required") affected.add(row.key);
      if (groups.unbound.length) conflicts.add("四包缺口");
    }
    match("目标", digest([m.scope.mac, m.scope.win]));
    check(m.actor === actor, "同轮验收者不符");
    for (const [platform, b] of builds) match(platform, digest([b.buildId, b.manifest, b.package]));
    for (const [key, e] of result.events) {
      if (e.state !== "pass" || !e.details) continue;
      const d = e.details;
      match(key, digest([d.系统, d.对象, d.角色]));
    }
    if (m.scope.full) full++;
    failed ||= result.code === 1;
    const gaps = [...groups.pending, ...groups.skip, ...groups.blocked];
    missing += gaps.filter(k => !m.scope044 || !affected.has(k)).length;
    if (m.scope044 && gaps.length) conflicts.add("仍有缺口");
    if (!result.code) check(platforms.every(p => builds.has(p)) && groups.pass.length === rows.length, "仍有缺口");
    for (const source of new Set([...result.sources.keys(), ...result.context.failedSources])) {
      if (sources.has(source)) conflicts.add("跨目录重复来源");
      sources.add(source);
    }
    bundles.push(digest({ meta: m, evidence }));
  }
  let manifest, scope, independent;
  if (!failed) {
    check(!conflicts.size, "同轮冲突 " + [...conflicts].join(" "));
    check(!missing, "仍有缺口，不能交付通过摘要");
    check(meta.scope.full === true && full === 1, "默认范围或多份全量不能交付整版通过摘要");
    manifest = matchPackages(meta, []).manifest;
    const version = JSON.parse(git("show", "HEAD:package.json")).version;
    check(version === meta.version, "候选版本不符");
    if (meta.scope044 || version === "0.4.4") {
      check(meta.scope044 && entries.length === 1 && affected.size > 0, "本版仅接受受限回执");
      const approved = scope044(meta, scopedRows);
      check(approved.plan === meta.scope044, "范围决定变化");
      independent = checks044(meta, scopedRows, approved, scopedContext, sources);
      scope = { ...approved, applicableUnverified: 0 };
    } else check(!scopedRows, "未获准的版本");
  }
  const candidate = meta.revision;
  const coverage = scope ? { scope, independent, unverified: affected.size } : {};
  return { manifest, sources: [...sources], conflicts: [...conflicts], regression: {
    candidate, kind: "real", result: failed ? "fail" : scope ? "scoped" : "pass", actor,
    proof: digest({ candidate, round, actor, bundles: bundles.sort(), ...coverage }),
    unverified: missing + affected.size, ...(scope && { scope }),
  } };
}

export function review(meta, result, round, actor, confirmation) {
  check(meta.mode === "release" && confirmation === "--verified", "仅限已核对原证的发布轮");
  const { manifest, regression, conflicts } = reconcile(result.dir, meta, round, actor);
  if (conflicts.length) console.error("同轮失败，另有冲突 " + conflicts.join(" "));
  return { candidate: meta.revision, round, ...(manifest && { manifest }), regression };
}

// The private path comes only from the operator, never from a PR or receipt.
export function verifiedSources(candidate, round, actor, proof, result = "pass", unverified = 0, expectedManifest, expectedReview) {
  const dir = process.env.IM_QA_REVIEW_DIR;
  if (!dir) return null;
  try {
    const file = join(privateRun(dir), "run.json");
    const { manifest, sources, regression } = reconcile(dir, load(file), round, actor);
    if (regression.candidate !== candidate) return null;
    // A scoped receipt must match an independent expectation in full, not just a copied proof.
    if (regression.scope && !isDeepStrictEqual(expectedReview, { candidate, round, manifest, regression })) return false;
    return manifest === expectedManifest && regression.result === result && regression.unverified === unverified &&
      regression.proof === proof ? sources : false;
  } catch {
    return null;
  }
}
