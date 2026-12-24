import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = readFileSync(new URL("../package-macos.sh", import.meta.url), "utf8");
const setup = script.match(/^# Tauri rejects[\s\S]*?^trap cleanup EXIT$/m)?.[0];
const bare = script.match(/^bare_id=\$\([\s\S]*?^mount_dir_id=\$bare_id$/m)?.[0];
const attach = script.match(/^same_dir "\$stage"[^\n]*\nhdiutil attach [\s\S]*?^volume_id=\$attached_id$/m)?.[0];
assert.ok(setup && bare && attach, "expected the staging and mount checks");

test("macOS packaging only cleans up its own new stage", { skip: process.platform === "win32" }, () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "stage test ")));
  const stage = join(root, "weibo-im.0123456789");
  mkdirSync(stage);
  mkdirSync(join(stage, "mount"));
  // No executables on PATH. Record each detach and deletion request without performing it.
  function probe(create, finish = ":", detach = "return 1") {
    const result = spawnSync("/bin/bash", ["--noprofile", "--norc", "-s"], {
      cwd: root,
      env: { PATH: "/dev/null", TMPDIR: root, NEW_STAGE: stage },
      encoding: "utf8",
      input: `set -euo pipefail
        mktemp() { ${create}; }
        parent=1:2 point=1:3 volume=2:4 dmg=sample
        stat() {
          local id=$parent
          if [[ "$3" == "$NEW_STAGE/mount" ]]; then id=$point; fi
          [[ "$id" != missing ]] || return 1
          echo "$id"
        }
        rm() { printf '%s\\n' "$@"; }
        hdiutil() {
          if [[ "$1" == attach ]]; then point=$volume; return 0; fi
          echo "$*"
          ${detach}
        }
        ${setup}
        ${bare}
        ${finish}
      `,
    });
    assert.ifError(result.error);
    assert.equal(result.stderr, "");
    return [result.status, result.stdout];
  }
  try {
    const created = 'echo "$NEW_STAGE"';
    for (const failure of ["return 73", created + "; return 73", "return 0", 'echo "$PWD"']) {
      assert.deepEqual(probe(failure), [1, ""], failure);
    }
    const target = `-rf\n--\n${stage}\n`;
    assert.deepEqual(probe(created), [0, target]);
    assert.deepEqual(probe(created, "exit 29"), [29, target]);
    const normal = `detach ${stage}/mount\n`;
    const forced = `detach -force ${stage}/mount\n`;
    assert.deepEqual(probe(created, attach, "point=1:3"), [0, normal + target]);
    assert.deepEqual(probe(created, attach, '[[ "$2" == -force ]] || return 1; point=1:3'), [0, normal + forced + target]);
    assert.deepEqual(probe(created, attach), [1, normal + forced]);
    assert.deepEqual(probe(created, "volume=missing\n" + attach), [1, ""]);
    assert.deepEqual(probe(created, "volume=1:3\n" + attach), [1, ""]);
    for (const change of ["parent=1:9", "parent=missing", "point=3:4", "point=missing"]) {
      assert.deepEqual(probe(created, change), [1, ""], change);
      assert.deepEqual(probe(created, attach + "\n" + change), [1, ""], change);
      assert.deepEqual(probe(created, attach, change + "; return 1"), [1, normal], change);
      assert.deepEqual(probe(created, attach, "point=1:3; " + change), [1, normal], change);
    }
  } finally {
    rmdirSync(join(stage, "mount"));
    rmdirSync(stage);
    rmdirSync(root);
  }
});
