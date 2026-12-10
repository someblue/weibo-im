import { DatabaseSync } from "node:sqlite";
import { open, stat } from "node:fs/promises";
import {
  Reader,
  Uint8ArrayReader,
  ZipWriter,
  ZipReader,
  ERR_INVALID_PASSWORD,
  type FileEntry,
} from "@zip.js/zip.js";
import { getDatabase, resolveDatabasePath } from "@/server/store/db";
import type { ServerSession } from "@/server/weibo/session";
import { version } from "../../../package.json";
import {
  limits,
  FORMAT,
  VERSION,
  manifestSchema,
  pageSchema,
  type Manifest,
  type ChatRecord,
} from "./protocol";
import { listThreads, columns, readRecord, portableRecord } from "./snapshot";
import { hash, mediaSegments, missingAttachment, readMedia } from "./media";

export interface Operation {
  signal: AbortSignal;
  check(): void;
  progress(label: string): void;
}
const codec = { useWebWorkers: false, useCompressionStream: true };
function invalid(reason: string): never {
  throw new Error(reason);
}

export async function exportArchive(
  destination: string,
  session: ServerSession,
  password: string,
  fill: boolean,
  op: Operation,
) {
  getDatabase();
  const db = new DatabaseSync(resolveDatabasePath(), { readOnly: true });
  const output = await open(destination, "wx", 0o600).catch((error) => {
    db.close();
    throw error;
  });
  let stored = 0;
  const zip = new ZipWriter(
    new WritableStream<Uint8Array>({
      async write(chunk) {
        stored += chunk.length;
        if (stored > limits.archive) invalid("备份超过支持的文件大小");
        await output.writeFile(chunk);
      },
    }),
    { ...codec, password: password || undefined, encryptionStrength: 3 },
  );
  try {
    db.exec("begin");
    const manifest: Manifest = {
      format: FORMAT,
      version: VERSION,
      account: session.accountId,
      exportedAt: new Date().toISOString(),
      source: { platform: process.platform, version },
      count: 0,
      coverage: { original: 0, thumbnail: 0, missing: 0 },
      entries: [],
      conversations: listThreads(db, session.accountId),
    };
    const resources = new Map<string, string>();
    let total = 0;
    async function add(name: string, bytes: Uint8Array, digest: string, level: number) {
      op.check();
      total += bytes.length;
      if (manifest.entries.length + 1 >= limits.entries || total > limits.archive)
        invalid("备份超过支持的大小或文件数量");
      if (name.endsWith(".json") && bytes.length > limits.json) invalid("备份中的 JSON 分片过大");
      await zip.add(name, new Uint8ArrayReader(bytes), { level, signal: op.signal });
      manifest.entries.push({ path: name, sha256: digest, bytes: bytes.length });
    }
    let pageIndex = 0;
    let firstTime: number | null = null,
      lastTime: number | null = null;
    const rows = db.prepare(
      `select ${columns} from messages where account_id=? and conversation_key=? order by message_ord`,
    );
    for (const thread of manifest.conversations) {
      let batch: ChatRecord[] = [];
      let pageBytes = 0;
      async function flush() {
        if (!batch.length) return;
        const name = `conversations/${pageIndex++}.json`;
        const page = pageSchema.parse({
          account: session.accountId,
          conversation: thread.key,
          messages: batch,
        });
        const bytes = Buffer.from(JSON.stringify(page));
        await add(name, bytes, hash(bytes), 6);
        thread.pages.push(name);
        batch = [];
        pageBytes = 0;
        op.progress(`已打包 ${manifest.count} 条消息`);
      }
      for (const row of rows.iterate(session.accountId, thread.key)) {
        op.check();
        const message = readRecord(row);
        firstTime = Math.min(firstTime ?? message.time, message.time);
        lastTime = Math.max(lastTime ?? message.time, message.time);
        const segments = mediaSegments(message);
        for (const [slot, segment] of segments.entries()) {
          const file = await readMedia(db, session, thread.key, message, slot, segment, fill);
          op.check();
          const att = missingAttachment(slot);
          if (file) {
            const digest = hash(file.bytes);
            let name = resources.get(digest);
            if (!name) {
              name = `resources/${resources.size}`;
              await add(name, file.bytes, digest, 0);
              resources.set(digest, name);
            }
            Object.assign(att, { path: name, quality: file.quality, mime: file.mime, name: file.name });
          }
          message.attachments.push(att);
          manifest.coverage[att.quality]++;
        }
        const size = Buffer.byteLength(JSON.stringify(message)) + 1;
        if (batch.length >= limits.messagesPerPage || pageBytes + size > limits.json - 512) await flush();
        batch.push(portableRecord(message));
        pageBytes += size;
        manifest.count++;
      }
      await flush();
    }
    manifest.period = { first: firstTime, last: lastTime };
    const data = Buffer.from(JSON.stringify(manifestSchema.parse(manifest)));
    if (data.length > limits.json || total + data.length > limits.archive) invalid("备份清单超过大小限制");
    op.check();
    await zip.add("manifest.json", new Uint8ArrayReader(data), { level: 6, signal: op.signal });
    await zip.close();
    await output.sync();
    return manifest;
  } finally {
    db.close();
    await output.close();
  }
}

export function openStaging(filename: string) {
  const db = new DatabaseSync(filename);
  db.exec(`create table records (thread text, id text, doc text not null, primary key(thread,id));
    create table blobs (path text primary key, digest text not null, bytes blob not null);`);
  return db;
}

async function extract(entry: FileEntry, password: string, op: Operation) {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  await entry.getData(
    new WritableStream<Uint8Array>({
      write(chunk) {
        bytes += chunk.length;
        if (bytes > entry.uncompressedSize) invalid("解压大小超出清单");
        chunks.push(chunk);
      },
    }),
    {
      ...codec,
      password: password || undefined,
      signal: op.signal,
      checkSignature: true,
      checkOverlappingEntry: true,
      strictness: "strict",
    },
  );
  if (bytes !== entry.uncompressedSize) invalid("备份文件不完整");
  return Buffer.concat(chunks, bytes);
}

export async function validateArchive(
  filename: string,
  db: DatabaseSync,
  account: string,
  password: string,
  op: Operation,
) {
  const size = (await stat(filename)).size;
  if (size > limits.archive) invalid("备份文件过大");
  const file = await open(filename, "r");
  class DiskReader extends Reader<string> {
    size = size;
    async readUint8Array(offset: number, length: number) {
      if (length > 32 * 1024 ** 2 || offset < 0 || length < 0 || offset + length > size)
        invalid("ZIP 目录或偏移无效");
      const data = Buffer.alloc(length);
      let used = 0;
      while (used < length) {
        const read = await file.read(data, used, length - used, offset + used);
        if (!read.bytesRead) invalid("备份文件不完整");
        used += read.bytesRead;
      }
      return data;
    }
  }
  const zip = new ZipReader(new DiskReader(filename), { ...codec, strictness: "strict" });
  try {
    const entries = new Map<string, FileEntry>();
    const directories = new Set<string>();
    let budget = 0;
    for await (const entry of zip.getEntriesGenerator()) {
      op.check();
      if (entries.size + directories.size >= limits.entries) invalid("备份含过多条目");
      // Many standard ZIP tools emit the two parent directory markers explicitly.
      if (
        entry.directory &&
        /^(conversations|resources)\/$/.test(entry.filename) &&
        Buffer.from(entry.rawFilename).toString("utf8") === entry.filename &&
        !entry.symlink &&
        !entry.uncompressedSize &&
        !entry.compressedSize &&
        !directories.has(entry.filename)
      ) {
        directories.add(entry.filename);
        continue;
      }
      if (
        entry.directory ||
        entry.symlink ||
        !/^(manifest\.json|conversations\/[0-9]+\.json|resources\/[0-9]+)$/.test(entry.filename) ||
        Buffer.from(entry.rawFilename).toString("utf8") !== entry.filename ||
        entries.has(entry.filename) ||
        entries.size >= limits.entries
      )
        invalid("备份含非法路径、重复或过多文件");
      if (entry.zipCrypto || (entry.encrypted && entry.extraFieldAES?.strength !== 3))
        invalid("备份的加密方式不受支持");
      if (
        entry.uncompressedSize > (entry.filename.endsWith(".json") ? limits.json : limits.resource) ||
        (budget += entry.uncompressedSize) > limits.archive
      )
        invalid("备份解压后超过大小限制");
      entries.set(entry.filename, entry);
    }
    const header = entries.get("manifest.json") ?? invalid("缺少备份清单");
    for (const entry of entries.values())
      if (entry.encrypted !== header.encrypted) invalid("备份存在混合加密条目");
    if (header.encrypted && !password) invalid("此备份需要密码");
    const raw = JSON.parse((await extract(header, password, op)).toString("utf8"));
    if (raw?.format !== FORMAT) invalid("不是微博聊天备份");
    if (raw.version !== VERSION)
      invalid(`不支持备份协议 ${String(raw.version).slice(0, 20)}，当前支持 v1，请升级客户端`);
    const manifest = manifestSchema.parse(raw);
    if (manifest.account !== account) invalid("备份账号与当前账号不一致");
    const descriptions = new Map(manifest.entries.map((entry) => [entry.path, entry]));
    if (descriptions.size !== manifest.entries.length || descriptions.size + 1 !== entries.size)
      invalid("备份文件列表不一致");
    const seen = new Set<string>();
    const threads = new Set<string>();
    const usedResources = new Set<string>();
    let firstTime: number | null = null,
      lastTime: number | null = null;
    const coverage = { original: 0, thumbnail: 0, missing: 0 };
    async function checked(name: string) {
      op.check();
      const entry = entries.get(name),
        spec = descriptions.get(name);
      if (!entry || !spec || seen.has(name) || entry.uncompressedSize !== spec.bytes)
        invalid("清单与文件不一致");
      seen.add(name);
      const data = await extract(entry, password, op);
      if (hash(data) !== spec.sha256) invalid("备份文件校验失败");
      return data;
    }
    db.exec("begin");
    const insert = db.prepare("insert into records values(?,?,?)");
    let count = 0;
    for (const thread of manifest.conversations) {
      if (threads.has(thread.key)) invalid("重复的会话");
      threads.add(thread.key);
      for (const name of thread.pages) {
        const page = pageSchema.parse(JSON.parse((await checked(name)).toString("utf8")));
        if (page.account !== account || page.conversation !== thread.key) invalid("消息的账号或会话不匹配");
        for (const msg of page.messages) {
          firstTime = Math.min(firstTime ?? msg.time, msg.time);
          lastTime = Math.max(lastTime ?? msg.time, msg.time);
          const segments = mediaSegments(msg);
          if (
            msg.attachments.length !== segments.length ||
            msg.attachments.some((a) => a.slot >= segments.length)
          )
            invalid("消息附件清单不一致");
          for (const att of msg.attachments) {
            if (att.path) usedResources.add(att.path);
            coverage[att.quality]++;
          }
          insert.run(thread.key, msg.id, JSON.stringify(portableRecord(msg)));
          count++;
        }
        op.progress(`已校验 ${count} 条消息`);
      }
    }
    for (const resource of usedResources) {
      const data = await checked(resource);
      db.prepare("insert into blobs values(?,?,?)").run(resource, descriptions.get(resource)!.sha256, data);
    }
    if (manifest.period && (manifest.period.first !== firstTime || manifest.period.last !== lastTime))
      invalid("消息时间范围与清单不符");
    if (
      seen.size !== descriptions.size ||
      count !== manifest.count ||
      Object.keys(coverage).some(
        (k) => coverage[k as keyof typeof coverage] !== manifest.coverage[k as keyof typeof coverage],
      )
    )
      invalid("清单统计或引用不一致");
    db.exec("commit");
    return manifest;
  } catch (error) {
    try {
      db.exec("rollback");
    } catch {
      /* Validation may have failed before staging started. */
    }
    if (error instanceof Error && error.message === ERR_INVALID_PASSWORD)
      throw new Error("密码错误，无法打开备份");
    throw error;
  } finally {
    await zip.close();
    await file.close();
  }
}
