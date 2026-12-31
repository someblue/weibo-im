import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { issues, validProfile, validUid, type Account, type Issue, type Target } from "@/domain/accounts";
import { WeiboApiError } from "@/server/weibo/errors";

type Row = Target & {
  cookie: string | null;
  store: string | null;
  name: string | null;
  login: Account["login"];
  checked: number | null;
  saved: number;
  generation: number;
  current: number;
};
export type Binding = Pick<Target, "uid" | "revision"> & { credentialGeneration?: number; desktop?: boolean };
export type Credential = { uid: string; cookie: string; store: string };
export type Change = {
  action: string;
  target?: Binding;
  name?: string;
  newName?: string;
  fromUid?: string;
  fromRevision?: string;
};
export function fail(code: Issue): never {
  throw new WeiboApiError(issues[code][2], issues[code][0], code);
}
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = work();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export class Registry {
  readonly db: DatabaseSync;
  constructor(directory: string | DatabaseSync, legacy?: string) {
    if (typeof directory !== "string") {
      this.db = directory;
      return;
    }
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = path.join(directory, "accounts.sqlite");
    fs.closeSync(fs.openSync(file, "a", 0o600));
    this.db = new DatabaseSync(file);
    try {
      this.initialize(legacy ?? path.join(directory, "weibo-session.json"));
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  private initialize(legacy: string) {
    const db = this.db;
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS accounts (
        uid TEXT PRIMARY KEY, profile TEXT UNIQUE, name TEXT, revision TEXT NOT NULL,
        login TEXT NOT NULL, cookie TEXT, store TEXT UNIQUE, saved INTEGER NOT NULL,
        checked INTEGER, current INTEGER NOT NULL DEFAULT 0, generation INTEGER NOT NULL DEFAULT 1
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_current ON accounts(current) WHERE current=1;
      CREATE TABLE IF NOT EXISTS desktop_view (id INTEGER PRIMARY KEY, nonce TEXT NOT NULL);
      INSERT OR IGNORE INTO desktop_view VALUES (1,hex(randomblob(16)));
      CREATE TRIGGER IF NOT EXISTS set_view AFTER UPDATE OF current ON accounts
        WHEN OLD.current<>NEW.current BEGIN UPDATE desktop_view SET nonce=hex(randomblob(16)); END;
      CREATE TRIGGER IF NOT EXISTS initial_view AFTER INSERT ON accounts
        WHEN NEW.current=1 BEGIN UPDATE desktop_view SET nonce=hex(randomblob(16)); END;`);
    // Commit before unlinking. A crash cannot cause an old login to be adopted twice.
    if (fs.existsSync(legacy)) {
      let old;
      try {
        old = JSON.parse(fs.readFileSync(legacy, "utf8"));
      } catch {
        return;
      } // A malformed legacy file stays untouched for recovery.
      if (validUid(old?.uid) && typeof old.cookie === "string" && old.cookie.trim()) {
        transaction(db, () => {
          if (!this.rows().length && !db.prepare("PRAGMA user_version").get()?.user_version) {
            db.prepare(
              "INSERT INTO accounts(uid,cookie,store,login,revision,current,saved) VALUES(?,?,?,'signed_in',?,1,?)",
            ).run(old.uid, old.cookie, old.store || null, randomUUID(), fs.statSync(legacy).mtimeMs);
            db.exec("PRAGMA user_version=1");
          }
        });
        if (this.get(old.uid)?.cookie === old.cookie) fs.rmSync(legacy, { force: true });
      }
    }
  }
  rows() {
    return this.db.prepare("SELECT * FROM accounts ORDER BY length(uid),uid").all() as Row[];
  }
  get(uid: string) {
    return this.db.prepare("SELECT * FROM accounts WHERE uid=?").get(uid) as Row | undefined;
  }
  viewToken() {
    return this.db.prepare("SELECT nonce FROM desktop_view WHERE id=1").get()!.nonce as string;
  }
  current() {
    return this.db.prepare("SELECT * FROM accounts WHERE current=1").get() as Row | undefined;
  }
  view(row: Row): Account {
    const { uid, profile, name, login, current, checked } = row;
    const online =
      login !== "signed_in"
        ? false
        : checked === 0
          ? false
          : checked && Date.now() - checked < 300000
            ? true
            : null;
    return { uid, profile, name, login, online, desktopCurrent: !!current };
  }
  resolve(input: Record<string, unknown>): Target {
    if ("uid" in input && "profile" in input) fail("ACCOUNT_CONFLICT");
    if (Object.keys(input).some((k) => k !== "uid" && k !== "profile")) fail("INVALID_PARAMS");
    if ("uid" in input && !validUid(input.uid)) fail("INVALID_UID");
    if ("profile" in input && !validProfile(input.profile)) fail("INVALID_PROFILE");
    const rows = this.rows();
    if (!rows.length) fail("NO_ACCOUNTS");
    if (!Object.keys(input).length && rows.length !== 1) fail("ACCOUNT_REQUIRED");
    const row = rows.find((r) =>
      input.uid ? r.uid === input.uid : input.profile ? r.profile === input.profile : true,
    );
    if (!row) fail(input.profile ? "PROFILE_NOT_FOUND" : "ACCOUNT_NOT_FOUND");
    return { uid: row.uid, profile: row.profile, revision: row.revision };
  }
  check(target: Binding, business = false) {
    if (!validUid(target.uid)) fail("INVALID_UID");
    const row = this.get(target.uid);
    if (!row) fail("ACCOUNT_NOT_FOUND");
    if (business) {
      if (row.login === "blocked") fail("ACCOUNT_BLOCKED");
      if (row.login === "expired") fail("SESSION_EXPIRED");
      if (!row.cookie || row.login !== "signed_in") fail("SESSION_MISSING");
    }
    if (
      row.revision !== target.revision ||
      (target.desktop && !row.current) ||
      (target.credentialGeneration !== undefined && target.credentialGeneration !== row.generation)
    )
      fail("ACCOUNT_CHANGED");
    return row;
  }
  select(target: Binding) {
    transaction(this.db, () => {
      this.check(target, true);
      this.db.exec("UPDATE accounts SET current=0 WHERE current=1");
      this.db.prepare("UPDATE accounts SET current=1 WHERE uid=?").run(target.uid);
    });
  }
  observe(target: Binding & { generation: number }, status: string, name?: string) {
    const login = status === "SESSION_EXPIRED" ? "expired" : status === "ACCOUNT_BLOCKED" ? "blocked" : null;
    this.db
      .prepare(
        `UPDATE accounts SET login=coalesce(?,login),revision=coalesce(?,revision),
      checked=?,name=coalesce(?,name) WHERE uid=? AND revision=? AND generation=? AND login='signed_in'`,
      )
      .run(
        login,
        login ? randomUUID() : null,
        status === "ok" ? Date.now() : 0,
        name ?? null,
        target.uid,
        target.revision,
        target.generation,
      );
  }
  validate(change: Change) {
    const { action, target, name, newName, fromUid, fromRevision } = change;
    if (action === "add") return;
    if (!target) fail("UID_REQUIRED");
    const row = this.check(target);
    if (action === "remove" && row.login !== "signed_out") fail("LOGOUT_REQUIRED");
    if (["login", "logout", "remove", "renew"].includes(action)) return;
    if (!["bind", "rename", "unbind", "rebind"].includes(action)) fail("INVALID_PARAMS");
    if (!validProfile(name) || (action === "rename" && !validProfile(newName))) fail("INVALID_PROFILE");
    if (action === "rename" && name === newName) fail("INVALID_PARAMS");
    const owner = this.rows().find((r) => r.profile === name);
    if (action !== "bind" && !owner) fail("PROFILE_NOT_FOUND");
    if (action === "rebind") {
      if (!fromUid || !fromRevision || fromUid === row.uid) fail("INVALID_PARAMS");
      this.check({ uid: fromUid, revision: fromRevision });
      if (owner?.uid !== fromUid) fail("PROFILE_MISMATCH");
    } else if (owner && owner.uid !== row.uid) fail(action === "bind" ? "PROFILE_TAKEN" : "PROFILE_MISMATCH");
    if (action === "rename" && this.rows().some((r) => r.profile === newName)) fail("PROFILE_TAKEN");
    if ((action === "bind" || action === "rebind") && row.profile && row.profile !== name)
      fail("UID_ALREADY_BOUND");
  }
  change(change: Change, credential?: Credential) {
    return transaction(this.db, () => {
      this.validate(change);
      const { action, target, name, newName, fromUid } = change;
      const uid = target?.uid ?? credential?.uid;
      if (!validUid(uid)) fail("INVALID_UID");
      const old = this.get(uid);
      if (action === "add" || action === "login" || action === "renew") {
        if (!credential || credential.uid !== uid) fail("ACCOUNT_MISMATCH");
        if (!credential.cookie.trim() || !/^[a-f0-9]{32}$/.test(credential.store)) fail("INVALID_PARAMS");
        if (action === "add" && old) fail("ACCOUNT_EXISTS");
        if (action === "renew" && (old?.store !== credential.store || old.login === "blocked"))
          fail("ACCOUNT_CHANGED");
        const rev = action === "renew" && old?.login === "signed_in" ? old.revision : randomUUID();
        this.db
          .prepare(
            `INSERT INTO accounts(uid,login,cookie,store,revision,saved,checked,current)
          VALUES(?,'signed_in',?,?,?,?,?,?)
          ON CONFLICT(uid) DO UPDATE SET login='signed_in',cookie=excluded.cookie,store=excluded.store,
          revision=excluded.revision,saved=excluded.saved,checked=excluded.checked,generation=accounts.generation+1`,
          )
          .run(
            uid,
            credential.cookie,
            credential.store,
            rev,
            Date.now(),
            Date.now(),
            this.rows().length ? 0 : 1,
          );
      } else if (action === "logout") {
        if (old?.login !== "signed_out")
          this.db
            .prepare(
              "UPDATE accounts SET cookie=NULL,store=NULL,current=0,login='signed_out',revision=? WHERE uid=?",
            )
            .run(randomUUID(), uid);
      } else if (action === "remove") {
        this.db.prepare("DELETE FROM accounts WHERE uid=?").run(uid);
        return { ok: true, action, uid, profile: null };
      } else {
        const set = this.db.prepare("UPDATE accounts SET profile=?,revision=? WHERE uid=?");
        if (action === "rebind") set.run(null, randomUUID(), fromUid!);
        const profile = action === "unbind" ? null : action === "rename" ? newName! : name!;
        if (profile !== old?.profile) set.run(profile, randomUUID(), uid);
        return {
          ok: true,
          action,
          uid,
          profile,
          previousUid: action === "bind" ? null : (fromUid ?? uid),
          previousProfile: action === "bind" ? null : name,
        };
      }
      const account = this.view(this.get(uid)!);
      return { ok: true, action, uid, profile: account.profile, account };
    });
  }
}

const shared = globalThis as typeof globalThis & {
  imRegistry?: { directory: string; legacy: string; db: DatabaseSync };
  imInstance?: string;
  imBinding?: AsyncLocalStorage<Binding>;
  imDesktopView?: AsyncLocalStorage<string>;
};
export const desktopView = (shared.imDesktopView ??= new AsyncLocalStorage<string>());
export function assertView() {
  const expected = desktopView.getStore();
  if (expected && registry().viewToken() !== expected) fail("ACCOUNT_CHANGED");
}
export const instanceId = (shared.imInstance ??= randomUUID());
export const binding = (shared.imBinding ??= new AsyncLocalStorage<Binding>());
// Route chunks may bundle separate Error constructors. Keep methods local to the
// caller's module, sharing only SQLite state, ALS and plain operation data.
let local: Registry | undefined;
export function registry() {
  const directory = path.resolve(process.env.WEIBO_IM_DATA_DIR || ".local");
  const legacy = path.resolve(process.env.WEIBO_SESSION_FILE || path.join(directory, "weibo-session.json"));
  const current = shared.imRegistry;
  if (current && (current.directory !== directory || current.legacy !== legacy)) closeRegistry();
  if (!shared.imRegistry) {
    local = new Registry(directory, legacy);
    shared.imRegistry = { directory, legacy, db: local.db };
  } else if (local?.db !== shared.imRegistry.db) {
    local = new Registry(shared.imRegistry.db);
  }
  return local;
}
export function closeRegistry() {
  shared.imRegistry?.db.close();
  delete shared.imRegistry;
  local = undefined;
}
export function resetRegistryForTests() {
  if (!process.env.VITEST) throw new Error("test only");
  closeRegistry();
}
