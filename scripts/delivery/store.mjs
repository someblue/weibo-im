import { strict as assert } from "node:assert";
import { homedir } from "node:os";
import { join } from "node:path";
import { lstatSync, mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { digest, project } from "./github.mjs";

export const directory = join(homedir(), ".weibo-im-delivery");
export const initial = () => ({ events: {}, decisions: {}, seen: {}, report: null, review: null });

export function transact(command, token, callback, home = directory) {
  const init = command === "init";
  const file = join(home, project + ".sqlite");
  if (init) mkdirSync(home, { mode: 0o700, recursive: true });
  const stat = lstatSync(home);
  assert(stat.isDirectory() && (stat.mode & 0o077) === 0 && stat.uid === process.getuid());
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const entry = lstatSync(file + suffix, { throwIfNoEntry: false });
    assert(!entry || (entry.isFile() && entry.nlink === 1 && entry.uid === stat.uid));
  }
  const readOnly = command === "show" || command === "preflight";
  const db = new DatabaseSync(file, { open: true, readOnly });
  try {
    // Acquire before collection. A stale response cannot overtake another process.
    db.exec(readOnly ? "BEGIN" : "BEGIN IMMEDIATE");
    if (init) db.exec("CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY, data TEXT NOT NULL)");
    const data = db.prepare("SELECT data FROM ledger WHERE id=1").get()?.data;
    assert(init || data);
    const state = data ? JSON.parse(data) : initial();
    const authenticated = token && /^[0-9a-f]{64}$/.test(token);
    if (init && token) {
      assert(authenticated && (!state.operator || state.operator === digest(token)));
      state.operator = digest(token);
    }
    if (!["init", "once", "show", "sheet", "prepare", "observe"].includes(command)) {
      assert(authenticated && state.operator === digest(token));
    }
    const result = callback(state);
    if (!readOnly && !(command === "review" && result?.check?.ok === false)) {
      db.prepare("INSERT OR REPLACE INTO ledger VALUES (1, ?)").run(JSON.stringify(state));
    }
    db.exec("COMMIT");
    return result;
  } finally {
    db.close();
  }
}
