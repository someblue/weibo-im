// Separate process using product storage code. No credential and no synthetic message.
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { getDatabase, resolveDatabasePath, currentSchemaVersion } from "@/server/store/db";
import { ensureAgentWorkspace } from "@/server/acp/env";

const root = process.cwd();
assert.equal(resolveDatabasePath(), path.join(root, "weibo-im.sqlite"));
const workspace = ensureAgentWorkspace();
assert.equal(workspace, path.join(root, "agent", "guest"));
assert.equal(fs.readFileSync(path.join(workspace, "CLAUDE.md"), "utf8"),
  fs.readFileSync(process.env.WEIBO_IM_AGENTS_TEMPLATE!, "utf8"));
const db = getDatabase();
const marker = path.join(workspace, "qa-marker");
const [mode, token] = process.argv.slice(2);
if (mode === "write") {
  db.exec("create table qa_marker(value text)");
  db.prepare("insert into qa_marker values (?)").run(token);
  fs.writeFileSync(marker, token, { flag: "wx" });
}
assert.equal(fs.readFileSync(marker, "utf8"), token);
assert.equal(db.prepare("select value from qa_marker").get()?.value, token);
console.log(currentSchemaVersion());
db.close();
