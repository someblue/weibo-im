"""Offline release rehearsal. The only subprocess allowed is the installed signature verifier."""

import base64
from contextlib import redirect_stdout
from copy import deepcopy
from datetime import datetime, timezone, timedelta
import hashlib
import io
import os
from pathlib import Path
import re
import plistlib
import tarfile
import tempfile
import sys
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path("scripts/release").resolve()))
import candidate as c
import control
import github as gh
import publish
import run

# Public, precomputed Minisign fixtures for the four literal platform names.
# The fixture seed is all zeroes. These signatures cannot authorize any desktop release.
KEY = b"untrusted comment: public test vector\nRWR0ZXN0b25seTtqJ7zOtqQtYqOo0CpvDXNlMhV3HeJDpjrASKGLWdop\n"
SIGNED = {
    "darwin-aarch64": base64.b64encode(
        b"untrusted comment: fixture only\n"
        b"RUR0ZXN0b25seRePXsguykOFoKLcH7D+7LIFmlWpZUsHyk9R52Wuf92qGdV0B99uEiVq4SNqLHjqK2kumMJ/soFLGmxTPp8dbgg=\n"
        b"trusted comment: fixture darwin-aarch64\n"
        b"8fIFWMMadV20ccog3X4Yd/fh5XEdOmPiURbl3OU3oM2sy+Zz5iJ5MU2LPHYDcaqORslkLNDb9hxfd4GeC+5ZBA==\n"),
    "darwin-x86_64": base64.b64encode(
        b"untrusted comment: fixture only\n"
        b"RUR0ZXN0b25seVvSpX8NAdMDjgJsjXOR3Xyejjhfuswgjb0uwqfT+fpRNV2s4Tce4288Ii2JPyC+gtSvRqtnUJiij437ZamDrg8=\n"
        b"trusted comment: fixture darwin-x86_64\n"
        b"1ZMEkRdYZpJYmWXzX6EWjHur5yyRmL40rizdVfykiQAutZy/9tx8j58KWzE8pOWHQey6hfushRRXreyzcDIpBQ==\n"),
    "windows-aarch64": base64.b64encode(
        b"untrusted comment: fixture only\n"
        b"RUR0ZXN0b25seQIUptYDnedGus3nmdh8hVDL9ytJgwQ3TLTiiWC50X9Wd0wzrWM62GsM51RFDoZhiK8M0IrlJA+8QXb10ekzfAE=\n"
        b"trusted comment: fixture windows-aarch64\n"
        b"4m+YyGHzAlh3YlBsXCDnzZXBTHxRRxmeIwRBIX42ULa/2q9wMdGCEYRU0Nm4yuoRwI0bWdpFuI83UKkLOgQDBw==\n"),
    "windows-x86_64": base64.b64encode(
        b"untrusted comment: fixture only\n"
        b"RUR0ZXN0b25secXymfNducd/AarnudvowDAnJsN3cK57R7JMNY9J6QiwVpaZ3Qb5Adm4obkPIqKDZgJJLpc8aXAtstntl+NpRA4=\n"
        b"trusted comment: fixture windows-x86_64\n"
        b"wX6eh9WKXrABR7HizR4SsS9u9c3mf6EC2/R0VrJVmfq6AAs8Yufi9tDfZG31KOQTtJXMAiEnj1CqKyTgjIcSDQ==\n"),
}
TAG = "v9.8.7"
SHA = "a" * 40
MAIN = "b" * 40
BOT = {"login": "github-actions[bot]", "id": 41898282}
PLANNED = "c" * 40
SOURCE = dict(tag=TAG, sha=SHA, main=MAIN, run=100, attempt=2)
OWNER = {"id": c.OWNER_ID}
SCOPE = dict(policy="v0.4.4-mac-arm64-v2", applicableUnverified=0, decision="8"*64, risk="9"*64, plan="a"*64)


def utc(hours=0):
    return (datetime.now(timezone.utc) + timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")


def archive(files):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, data in files.items():
            z.writestr(name, data)
    return buf.getvalue()


def b64(data):
    return dict(type="file", encoding="base64", content=base64.b64encode(data).decode())


def package(name, job_id, attempt):
    platform, runtime, suffix, _ = c.TARGETS[name]
    mac = platform.startswith("darwin")
    base = "Weibo-IM-" + suffix
    update = base + (".app.tar.gz" if mac else ".exe")
    files = {update: platform.encode(), "signing-mode.txt": b"unsigned-publisher\r\n"}
    if mac:
        files[base + ".dmg"] = name.encode()
        files.update({"signing-mode.txt": b"release-adhoc\n", "notes.md": b"notes\n",
                      "body.md": b"downloads\nnotes\n"})
    prefix, end = ("./", "\n") if mac else ("", "\r\n")
    files["SHA256SUMS"] = "".join(c.digest(v) + "  " + prefix + k + end for k, v in files.items()).encode()
    files["identity.json"] = gh.encode(dict(job=job_id, revision=SHA, platform=runtime, run=100, tag=TAG,
                                            main=MAIN, buildId=name, runtime=c.digest(runtime.encode()), attempt=attempt))
    return files


def fixture_payloads(assets, records):
    # Only the public Minisign vectors stand in for actual platform bundles in transport tests.
    for target, (platform, runtime, suffix, _) in c.TARGETS.items():
        gh.require(assets[c.update_name(suffix)] == platform.encode()
                   and records[target]["identity"]["runtime"] == c.digest(runtime.encode()), "wrong fixture")


class Memory:
    def __init__(self, scope=None):
        self.approved = PLANNED
        self.context = dict(action="publish", run=200, main=MAIN, expires=utc(1))
        self.run = dict(id=100, run_attempt=SOURCE["attempt"], repository=dict(id=gh.REPO_ID, full_name=gh.REPO, owner=OWNER),
                        head_repository=dict(id=gh.REPO_ID), actor=OWNER, triggering_actor=OWNER,
                        head_branch="main", head_sha=MAIN, event="workflow_dispatch", path=c.WORKFLOW,
                        workflow_id=c.WORKFLOW_ID, status="in_progress", conclusion=None, created_at=utc(-3),
                        referenced_workflows=[dict(path=f"{gh.REPO}/{c.WINDOWS}@{MAIN}", sha=MAIN,
                                                   ref="refs/heads/main")])
        self.workflows = {}
        for folder in (".github/workflows", "scripts/release"):
            self.workflows[folder] = []
            for path in Path(folder).iterdir():
                if path.is_file():
                    data = path.read_bytes()
                    sha = hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()
                    self.workflows[folder].append(dict(name=path.name, type="file", sha=sha))
        self.tag = dict(ref="refs/tags/" + TAG, object=dict(type="commit", sha=SHA))
        self.items, self.zips, self.jobs, self.writes, self.public_reads = [], {}, [], [], []
        self.release, self.assets, self.data = None, [], {}
        self.latest = dict(id=7, draft=False, prerelease=False, tag_name="v0.4.3" if scope else "v9.8.6")
        self.config = gh.encode({"plugins":{"updater":dict(pubkey=base64.b64encode(KEY).decode(),
                                                         endpoints=[gh.DOWNLOAD + "/latest/download/latest.json"])}})
        for n, (name, target) in enumerate(c.TARGETS.items()):
            attempt = 1 if n else SOURCE["attempt"]
            self.add(name, target[-1], attempt, package(name, 10 + n, attempt))
        self.signing_job()
        with patch.object(c, "check_payloads", fixture_payloads):
            self.final = c.freeze(self, SOURCE, KEY, self.signed())
        self.add(c.BUNDLE, "Freeze", SOURCE["attempt"], self.final)
        self.run.update(status="completed", conclusion="success")
        ticket = dict(SOURCE, bundle=5, job=14, zip=c.digest(self.zips[5]), bytes=len(self.zips[5]),
                      manifest=c.digest(self.final["manifest.json"]))
        audit = dict(kind="integration", result="pass", unverified=0, actor="1"*64, proof="2"*64, candidate=SHA)
        qa = dict(audit, kind="real", actor="3"*64, proof="4"*64)
        if scope is not None:
            qa.update(result="scoped", unverified=3, scope=deepcopy(scope))
        review = dict(round="5"*64, audit=audit, regression=qa, decision="6"*64,
                      candidate=SHA, manifest=ticket["manifest"])
        self.payload = dict(ticket=ticket, acceptance=review, resume=None,
                            window=dict(latest=self.latest["id"], tag=self.latest["tag_name"], proof="7"*64))
        self.record = control.approval(self.context, self.payload)

    def signing_job(self):
        if SOURCE["attempt"] > 1:
            for name in ("Inspect payloads", "Sign updates", "Freeze", "Mac arm64"):
                self.jobs.append(dict(name=name, run_attempt=1, run_id=100, head_sha=MAIN, status="completed",
                                  conclusion="cancelled" if name=="Mac arm64" else "skipped", runner_id=0, steps=[]))
        self.jobs.append(dict(name="Inspect payloads", labels=["ubuntu-24.04"], runner_id=64, id=79,
                              run_id=100, head_sha=MAIN, run_attempt=SOURCE["attempt"], created_at=utc(-0.99),
                              started_at=utc(-0.98), completed_at=utc(-0.91), status="completed", conclusion="success",
                              steps=[dict(name="Check embedded identities", started_at=utc(-0.97),
                                          completed_at=utc(-0.95), conclusion="success"),
                                     dict(name="Inspected " + self.signed()["inputs"], started_at=utc(-0.94),
                                          completed_at=utc(-0.93), conclusion="success")]))
        step = dict(name="Sign validated payloads", started_at=utc(-0.8), completed_at=utc(-0.7), conclusion="success")
        self.jobs.append(dict(name="Sign updates", labels=["ubuntu-24.04"], runner_id=65, id=80, run_id=100, head_sha=MAIN, run_attempt=SOURCE["attempt"],
                              created_at=utc(-0.9), started_at=utc(-0.85), completed_at=utc(-0.65),
                              status="completed", conclusion="success", steps=[step]))

    def signed(self):
        items = c.inventory(self, SOURCE, False)
        records = c.collect(self, SOURCE, items)[1]
        return dict(job=80, inputs=c.digest(gh.encode(records)),
                    signatures={v[0]:SIGNED[v[0]].decode() for v in c.TARGETS.values()})

    def add(self, name, job, attempt, files):
        index = len(self.items)
        raw = archive(files)
        self.zips[index+1] = raw
        self.items.append(dict(name=name, id=index+1, created_at=utc(-0.5 if name==c.BUNDLE else -1), expires_at=utc(24),
                               size_in_bytes=len(raw), digest="sha256:" + c.digest(raw), expired=False,
                               workflow_run=dict(id=100, head_sha=MAIN, head_branch="main", repository_id=gh.REPO_ID,
                                                 head_repository_id=gh.REPO_ID)))
        step = dict(name="Upload sealed artifact", started_at=utc(-2), completed_at=utc(), conclusion="success")
        prior = dict(name="Verify signed batch" if name == c.BUNDLE else "Record producer identity",
                     conclusion="success", started_at=utc(-2.15), completed_at=utc(-2.1))
        if name == c.BUNDLE:
            prior.update(started_at=utc(-0.60), completed_at=utc(-0.56))
            step.update(started_at=utc(-0.55))
        steps = [prior,step]
        if name != c.BUNDLE:
            steps.insert(1,dict(name="Recheck native upload",conclusion="success",
                                started_at=prior["completed_at"],completed_at=step["started_at"]))
            steps.append(dict(name=f"Sealed {index+1} {c.digest(raw)}", conclusion="success",
                              started_at=step["completed_at"], completed_at=step["completed_at"]))
        self.jobs.append(dict(name=job, runner_id=index+10, labels=[c.RUNNERS[job]], run_id=100, head_sha=MAIN, run_attempt=attempt, status="completed",
                              id=index+10, conclusion="success", steps=steps, created_at=utc(-2.5),
                              started_at=utc(-2.2), completed_at=utc()))

    def get(self, path):
        if path.startswith(f"/actions/workflows/{c.WORKFLOW_ID}/runs?status="):
            return dict(total_count=0, workflow_runs=[])
        if path == control.APPROVAL:
            return dict(ref="refs/heads/desktop-authorizations", object=dict(type="commit", sha=self.approved))
        if path == "/commits/" + self.approved:
            return dict(sha=self.approved, author=dict(id=5562124), parents=[], commit=dict(tree=dict(sha="6"*40)))
        if path == "/git/trees/" + "6"*40:
            return dict(sha="6"*40, truncated=False,
                        tree=[dict(path="approval.json", type="blob", mode="100644", sha="5"*40)])
        if path == "/git/blobs/" + "5"*40:
            return dict(b64(gh.encode(self.record)), sha="5"*40)
        if path == "/git/ref/heads/main":
            return dict(ref="refs/heads/main",object=dict(type="commit",sha=MAIN))
        if path == "/git/ref/heads/release/" + TAG:
            return dict(ref="refs/heads/release/"+TAG,object=dict(type="commit",sha=SHA))
        if path == "/git/ref/tags/" + TAG:
            return self.tag
        if path == "/contents/package.json?ref=" + SHA:
            return b64(gh.encode(dict(version=TAG[1:])))
        if path == "/contents/src-tauri/tauri.conf.json?ref=" + SHA:
            return b64(self.config)
        if path.startswith("/contents/scripts/") and path.split("?")[0].endswith((".sh",".mjs")):
            return b64(Path(path[10:].split("?")[0]).read_bytes())
        if path.startswith("/contents/") and path.endswith(("?ref=" + SHA,"?ref=" + MAIN)):
            return self.workflows[path[10:].split("?")[0]]
        if path in ("/actions/runs/100/attempts/1", "/actions/runs/100/attempts/2"):
            return dict(id=100, run_attempt=int(path[-1]), head_sha=MAIN, run_started_at=utc(-3),
                        status="completed", conclusion="failure" if int(path[-1]) < SOURCE["attempt"] else "success")
        if path == "/actions/artifacts/5":
            return self.items[4]
        if path == "/actions/runs/100":
            return self.run
        if path == "/actions/runs/100/artifacts?per_page=100":
            return dict(total_count=len(self.items), artifacts=self.items)
        match = re.fullmatch(r"/actions/runs/100/attempts/(\d+)/jobs\?per_page=100", path)
        if match:
            jobs = [j for j in self.jobs if j["run_attempt"] == int(match[1])]
            return dict(jobs=jobs, total_count=len(jobs))
        if path == "/releases?per_page=100":
            return [self.release] if self.release else []
        if path == "/releases/99":
            return self.release
        if path == "/releases/99/assets?per_page=100":
            return self.assets
        if path == "/releases/latest":
            return self.latest
        raise AssertionError(path)

    def archive(self, artifact):
        return self.zips[artifact]

    def create(self, data):
        if self.release:
            raise AssertionError("duplicate draft")
        self.writes.append("draft")
        self.release = dict(data, id=99, author=BOT)
        return self.release

    def upload(self, release, name, data):
        if release != 99 or not self.release["draft"] or name in self.writes:
            raise AssertionError("overwrite or public upload")
        self.writes.append(name)
        item = dict(id=len(self.assets)+20, name=name, size=len(data), digest="sha256:" + c.digest(data),
                    state="uploaded", uploader=BOT, browser_download_url=f"{gh.DOWNLOAD}/download/{TAG}/{name}")
        self.data[item["id"]] = data
        self.assets.append(item)
        return item

    def asset(self, asset, size):
        return self.data[asset]

    def publish(self, release, prerelease, name):
        self.writes.append("publish")
        self.release.update(name=name, draft=False, prerelease=prerelease)
        self.latest = self.release
        return self.release

    def public(self, tag, name, size, latest=False):
        self.public_reads.append((name, latest))
        item, = [a for a in self.assets if a["name"] == name]
        return self.data[item["id"]]

    def promote(self, attempt=2, adhoc=TAG):
        with redirect_stdout(io.StringIO()):
            publish.promote(self, self.context, self.payload, attempt, adhoc, PLANNED)

    def recover(self):
        self.context["run"] += 1
        self.payload["window"].update(latest=self.latest["id"], tag=self.latest["tag_name"])
        self.payload["resume"] = dict(release=99, assets={a["name"]:a["id"] for a in self.assets})
        self.record = control.approval(self.context, self.payload)


class EmbeddedIdentity(unittest.TestCase):
    @staticmethod
    def fixture(platform):
        arm = platform.endswith("arm64")
        mac = platform.startswith("darwin")
        if mac:
            cpu = (0x0100000c if arm else 0x01000007).to_bytes(4, "little")
            binary = b"\xcf\xfa\xed\xfe" + cpu + bytes(4) + b"\x02" + bytes(19)
            root, node = "Resources/runtime/", "node"
            files = {"MacOS/weibo-im":binary, "Info.plist":plistlib.dumps(dict(
                CFBundleIdentifier="com.someblue.weibo-im", CFBundleExecutable="weibo-im",
                CFBundleShortVersionString=TAG[1:], CFBundleVersion=TAG[1:]))}
        else:
            machine = b"\x64\xaa" if arm else b"\x64\x86"
            binary = b"MZ" + bytes(58) + b"@\0\0\0PE\0\0" + machine + bytes(18) + b"\x0b\x02"
            root, node = "runtime/", "node.exe"
            files = {"weibo-im.exe":binary}
        runtime = {node:binary, "server/.next/BUILD_ID":b"build-id", "server/package.json":gh.encode(dict(version=TAG[1:]))}
        meta = dict(platform=platform, revision=SHA, buildId="build-id")
        raw = gh.encode(dict(meta, dirty=False, files={k:c.digest(v) for k,v in runtime.items()}))
        files[root+"manifest.json"] = raw
        files.update({root+k:v for k,v in runtime.items()})
        return files,dict(meta,tag=TAG,runtime=c.digest(raw))

    @staticmethod
    def mac_archive(files):
        out = io.BytesIO()
        with tarfile.open(fileobj=out,mode="w:gz") as bundle:
            for name,data in files.items():
                entry = tarfile.TarInfo("Weibo IM.app/Contents/"+name)
                if data is None:
                    entry.type,entry.linkname = tarfile.SYMTYPE,"other"
                else:
                    entry.size = len(data)
                bundle.addfile(entry,io.BytesIO(data))
        return out.getvalue()

    def test_both_embedded_binaries_and_real_build_identity(self):
        for _,platform,_,_ in c.TARGETS.values():
            mac = platform.startswith("darwin")
            other = platform.split("-")[0] + ("-x64" if platform.endswith("arm64") else "-arm64")
            opposite = self.fixture(other)[0]
            root = "Resources/runtime/" if mac else "runtime/"
            files,identity = self.fixture(platform)

            def check():
                if mac:
                    c.check_payload(self.mac_archive(files),platform,identity)
                else:
                    # Simulate the external archive reader only. Parse the actual PE and runtime vectors.
                    def read(args, **opts):
                        self.assertEqual(set(opts["env"]),{"PATH","LC_ALL"})
                        self.assertIn("-tNSIS",args)
                        self.assertIn("-mmt=1",args)
                        listing = "".join("Path = " + k + "\n" for k in files).encode()
                        opts["stdout"].write(listing if args[1]=="l" else files[args[4]])
                    with patch("shutil.which",return_value="/usr/bin/7zz"), patch("subprocess.run",read):
                        c.check_payload(b"fixture",platform,identity)

            check()
            for malformed in (b"{", b"null", b"[]"):
                with self.subTest(platform=platform, malformed=malformed), patch.dict(files,{root+"manifest.json":malformed}), \
                        patch.dict(identity,runtime=c.digest(malformed)), self.assertRaises(ValueError):
                    check()
            # Rebind the digest so only the presence of a QA field distinguishes these packages.
            for markers in ({"qaSlot":"slot", "qaPort":51000}, {"qaSlot":"slot"}, {"qaPort":51000},
                            {"qaSlot":""}, {"qaPort":0}, {"qaSlot":None}, {"qaPort":False}):
                altered = gh.encode({**gh.parse(files[root+"manifest.json"]), **markers})
                with self.subTest(platform=platform, markers=markers), patch.dict(files,{root+"manifest.json":altered}), \
                        patch.dict(identity,runtime=c.digest(altered)), self.assertRaisesRegex(ValueError,"QA runtime"):
                    check()
            for key in ("MacOS/weibo-im" if mac else "weibo-im.exe", root+("node" if mac else "node.exe")):
                with self.subTest(platform=platform,file=key), patch.dict(files,{key:opposite[key]}), \
                        self.assertRaisesRegex(ValueError,"architecture"):
                    check()
            for key in ("revision","platform","tag","runtime","buildId"):
                with self.subTest(platform=platform,field=key), patch.dict(identity,{key:"wrong"}), self.assertRaises(ValueError):
                    check()
            for key in ("dirty","revision","buildId","platform","files"):
                meta = gh.parse(files[root+"manifest.json"])
                meta[key] = {"server/package.json":"x","server/.next/BUILD_ID":"x","node":"x","node.exe":"x"} if key=="files" else "wrong"
                altered = gh.encode(meta)
                with patch.dict(files,{root+"manifest.json":altered}), patch.dict(identity,runtime=c.digest(altered)), \
                        self.assertRaises(ValueError):
                    check()
            with patch.dict(files,{root+"server/.next/BUILD_ID":b"other-build"}), self.assertRaises(ValueError):
                check()
            with patch.dict(files,{root+"server/package.json":gh.encode(dict(version="wrong"))}), self.assertRaises(ValueError):
                check()
            with patch.dict(files,{next(iter(files)).upper():b"alias"}), self.assertRaises(ValueError):
                check()

    def test_mac_member_limits_and_unsafe_paths(self):
        files,identity = self.fixture("darwin-x64")
        for extra in ({"MacOS":None},{"../outside":b"x"},{"MacOS/weibo-im":None},
                      {"Info.plist":b"x"*(512*1024+1)},{"Resources/runtime/server/.next/BUILD_ID":b""}):
            with patch.dict(files,extra), self.assertRaises(ValueError):
                c.check_payload(self.mac_archive(files),"darwin-x64",identity)
        with patch.object(c,"LIMIT",100), self.assertRaisesRegex(ValueError,"oversized Mac archive"):
            c.check_payload(self.mac_archive(files),"darwin-x64",identity)

    def test_no_inspection_with_signing_credentials_or_missing_reader(self):
        with patch.dict(os.environ,TAURI_SIGNING_PRIVATE_KEY="dummy"), self.assertRaisesRegex(ValueError,"without signing"):
            c.check_payloads({}, {})
        with patch("shutil.which",return_value=None), self.assertRaisesRegex(ValueError,"7-Zip"):
            c.nsis_members(b"fixture", {})


class Rehearsal(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.enterClassContext(patch.object(c, "KEY_HASH", c.digest(KEY)))
        cls.enterClassContext(patch("socket.create_connection", side_effect=AssertionError("network denied")))
        isolated = {k: os.environ[k] for k in ("PATH", "TMPDIR", "TEMP", "TMP") if k in os.environ}
        cls.enterClassContext(patch.dict(os.environ, isolated, clear=True))
        cls.original = Memory()

    def setUp(self):
        self.api = deepcopy(self.original)

    def test_real_signatures_no_build_and_round_trip(self):
        api = self.api
        with patch("subprocess.run", wraps=c.subprocess.run) as commands:
            api.promote()
            self.assertEqual([args.args[0][0] for args in commands.call_args_list], ["minisign"] * 4)
        self.assertEqual(len(api.writes), 10)
        self.assertEqual(api.writes[0], "draft")
        self.assertEqual(api.writes[-1], "publish")
        self.assertEqual(len(api.public_reads), 9)
        self.assertEqual(api.public_reads[-1], ("latest.json", True))
        self.assertEqual({a["name"]:api.data[a["id"]] for a in api.assets},
                         {k:v for k,v in api.final.items() if k not in {"notes.md","manifest.json"}})
        self.assertEqual([r["producer"]["attempt"] for r in gh.parse(api.final["manifest.json"])["packages"].values()],
                         [2, 1, 1, 1])

    def test_scoped_version_and_policy(self):
        req = self.api.payload
        review = req["acceptance"]
        plain = review["regression"]
        legacy = dict(plain, result="scoped", unverified=3, scope=SCOPE)
        local = dict(legacy, scope=dict(SCOPE, policy="local-mac-arm64-scoped"))
        for tag, allowed in (
            ("v0.4.3", (plain,)), ("v0.3.99-rc.1", (plain,)),
            ("v0.4.4", (legacy, local)), ("v0.4.4-rc.1", (plain, local)),
            ("v0.4.5", (plain, local)), ("v0.4.10-beta.2", (plain, local)),
            ("v0.10.0", (plain, local)), ("v1.0.0-rc.1", (plain, local)),
        ):
            req["ticket"]["tag"] = tag
            for regression in (plain, legacy, local):
                with self.subTest(tag=tag, scope=regression.get("scope")):
                    review["regression"] = regression
                    if regression in allowed:
                        control.evidence(req)
                    else:
                        with self.assertRaises(ValueError):
                            control.approval(self.api.context, req)

    def test_scoped_review_rejects_incomplete_or_dependent_evidence(self):
        req = self.api.payload
        req["ticket"]["tag"] = "v0.4.5"
        plain = req["acceptance"]["regression"]
        scope = dict(SCOPE, policy="local-mac-arm64-scoped")
        scoped = dict(plain, result="scoped", unverified=3, scope=scope)
        for invalid in (dict(plain, unverified=1), dict(plain, result="scoped", unverified=1)):
            req["acceptance"]["regression"] = invalid
            with self.assertRaises(ValueError):
                control.evidence(req)
        for diff in (dict(result="pass"), dict(kind="integration"), dict(unverified=0),
                     dict(unverified=True), dict(unverified=1.5), dict(extra=True), dict(scope=None),
                     dict(actor=req["acceptance"]["audit"]["actor"]),
                     dict(proof=req["window"]["proof"]), dict(unverified=-1),
                     *(dict(scope=dict(scope, **changes)) for changes in (
                         dict(policy="v0.4.4-win-local-v1"), dict(applicableUnverified=False),
                         dict(applicableUnverified=1), dict(extra=0), dict(risk=scope["plan"]), dict(plan=req["window"]["proof"]),
                         dict(decision="0"*64), dict(plan=plain["proof"]), dict(risk="F"*64), dict(plan=None))),
                     *(dict(scope={k:v for k,v in scope.items() if k != missing}) for missing in scope)):
            req["acceptance"]["regression"] = dict(scoped, **diff)
            with self.subTest(diff=diff), self.assertRaises(ValueError):
                control.evidence(req)

    def test_scoped_authorization_binds_batch_review_and_recovery(self):
        with patch.multiple(sys.modules[__name__], TAG="v0.4.4", SOURCE=dict(SOURCE, tag="v0.4.4")):
            api = Memory(scope=SCOPE)
            with redirect_stdout(io.StringIO()):
                self.assertFalse(run.plan(api, api.context, api.payload, 1, TAG))
                self.assertTrue(run.plan(api, api.context, api.payload, 2, TAG))
            for change in (
                lambda a: a.payload["ticket"].update(bundle=99),
                lambda a: a.payload["acceptance"].update(round="e"*64),
                lambda a: a.payload["acceptance"]["regression"].update(unverified=4),
                lambda a: a.payload["acceptance"]["regression"]["scope"].update(decision="f"*64),
                lambda a: a.payload["acceptance"]["regression"].update(proof="f"*64),
                lambda a: a.record.clear(),
                lambda a: setattr(a, "approved", "f"*40),
            ):
                stale = deepcopy(api)
                change(stale)
                with self.assertRaises(ValueError):
                    stale.promote(adhoc=TAG)
                self.assertFalse(stale.writes)
            api.promote(adhoc=TAG)
            self.assertEqual(len(api.assets), 8)
            api.recover()
            api.promote(adhoc=TAG)
            self.assertEqual(len(api.writes), 10)

    def test_scoped_handoff_needs_both_fresh_private_checks(self):
        for tag, policy in (("v0.4.4", SCOPE["policy"]), ("v0.4.5-rc.1", "local-mac-arm64-scoped")):
            with self.subTest(tag=tag):
                self.check_scoped_handoff(tag, policy)

    def check_scoped_handoff(self, tag, policy):
        req = deepcopy(self.api.payload)
        ticket, review = req["ticket"], req["acceptance"]
        ticket["tag"] = tag
        qa = review["regression"]
        env = dict(PATH=os.environ["PATH"], CANDIDATE=SHA, ROUND=review["round"], ACTOR=qa["actor"],
                   EXPIRES=utc(1), NODE_OPTIONS="never-forward")
        with tempfile.TemporaryDirectory() as directory:
            env["IM_QA_REVIEW_DIR"] = directory

            def save(key, data):
                path = Path(directory, key)
                env[key] = str(path)
                path.write_bytes(gh.encode(data))
                return c.digest(path.read_bytes())

            source = dict(SOURCE, tag=ticket["tag"])
            env["MANIFEST_SHA256"] = ticket["manifest"] = review["manifest"] = save("IM_QA_MANIFEST", dict(source=source))
            save("IM_QA_TICKET", ticket)
            scope = dict(SCOPE, policy=policy, decision=save("IM_QA_DECISION_044", "decision"), risk=save("IM_QA_RISK_044", "risk"))
            plan = dict(policy=scope["policy"], decision=scope["decision"], risk=scope["risk"],
                        candidate=SHA, tag=ticket["tag"], actor=qa["actor"], round=review["round"],
                        manifest=ticket["manifest"], until=utc(2), scope=dict(full=True),
                        actions=[["win-x64.a","defer-windows","a"], ["mac-x64.b","skip-intel","b"],
                                 ["mac-arm64.c","arm-only","c"], ["mac-arm64.d","required","d"]])
            scope["plan"] = env["IM_QA_SCOPE_044_SHA256"] = save("IM_QA_SCOPE_044", plan)
            env["IM_QA_CHECKS_044_SHA256"] = save("IM_QA_CHECKS_044", dict(plan=scope["plan"]))
            qa.update(result="scoped", scope=scope, unverified=3)
            fragment = {k:review[k] for k in ("candidate","round","manifest","regression")}
            env["EXPECTED_REVIEW_SHA256"] = save("EXPECTED_REVIEW", fragment)
            expected = gh.encode(fragment)
            result = control.subprocess.CompletedProcess
            fresh, sources = result([], 5, expected), result([], 0, b"verified")
            with patch.object(control.subprocess, "run", side_effect=[fresh, sources]) as commands:
                match = control.scoped_handoff(req, env)
                self.assertEqual(match["acceptance"], c.digest(gh.encode(review)))
                self.assertEqual(commands.call_args.kwargs["input"], expected)
                self.assertNotIn("NODE_OPTIONS", commands.call_args.kwargs["env"])
            for responses in ([result([], 0, expected)], [result([], 1, expected)],
                              [result([], 5, gh.encode(dict(fragment, round="e"*64)))],
                              [fresh, result([], 0, b"")], [fresh, result([], 1, b"verified")]):
                with patch.object(control.subprocess, "run", side_effect=responses), self.assertRaises(ValueError):
                    control.scoped_handoff(req, env)
            with patch.object(control.subprocess, "run", side_effect=AssertionError("unexpected verifier")):
                for bad in (dict(EXPIRES=utc(-1)), dict(EXPIRES=utc(3)), dict(IM_QA_REVIEW_DIR="."),
                            dict(IM_QA_REVIEW_DIR=directory+"/missing"),
                            dict(IM_QA_CHECKS_044_SHA256="f"*64), dict(ACTOR="f"*64),
                            dict(EXPECTED_REVIEW_SHA256="f"*64), dict(IM_QA_TICKET=env["IM_QA_MANIFEST"])):
                    with self.assertRaises(ValueError):
                        control.scoped_handoff(req, dict(env, **bad))
                qa["unverified"] += 1
                env["EXPECTED_REVIEW_SHA256"] = save("EXPECTED_REVIEW", fragment)
                with self.assertRaisesRegex(ValueError, "card count"):
                    control.scoped_handoff(req, env)

                qa["unverified"] -= 1
                plan["tag"] = "v0.4.6"
                scope["plan"] = env["IM_QA_SCOPE_044_SHA256"] = save("IM_QA_SCOPE_044", plan)
                env["IM_QA_CHECKS_044_SHA256"] = save("IM_QA_CHECKS_044", dict(plan=scope["plan"]))
                env["EXPECTED_REVIEW_SHA256"] = save("EXPECTED_REVIEW", fragment)
                with self.assertRaisesRegex(ValueError, "scope plan"):
                    control.scoped_handoff(req, env)

    def test_first_dispatch_ticket_to_scoped_promotion(self):
        tag = "v0.4.6"
        with patch.multiple(sys.modules[__name__], TAG=tag, SOURCE=dict(SOURCE, tag=tag, attempt=1)):
            api = Memory(scope=dict(SCOPE, policy=control.SCOPED_POLICY))
            ticket = api.payload["ticket"]
            env = dict(GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_REPOSITORY=gh.REPO,
                       GITHUB_REPOSITORY_ID=str(gh.REPO_ID), GITHUB_ACTOR="someblue", GITHUB_TRIGGERING_ACTOR="someblue",
                       GITHUB_SHA=MAIN, GITHUB_WORKFLOW_SHA=MAIN, GITHUB_REF="refs/heads/main",
                       GITHUB_WORKFLOW_REF=f"{gh.REPO}/{c.WORKFLOW}@refs/heads/main", OPERATION="build",
                       GITHUB_RUN_ID="100", GITHUB_RUN_ATTEMPT="1", EXPIRES=utc(1), APPLE_CONFIGURED="false",
                       SOURCE_SHA=SHA, RELEASE_TAG=tag, BUNDLE_ID="5", BUNDLE_DIGEST=ticket["zip"])
            with tempfile.TemporaryDirectory() as tmp, patch.object(run, "GitHub", return_value=api), \
                    patch.dict(os.environ, env, GITHUB_OUTPUT=tmp+"/out"), patch.object(api, "get", wraps=api.get) as get, \
                    patch.object(control, "checkout_head", return_value=MAIN), redirect_stdout(io.StringIO()) as log:
                run.main("plan")
                self.assertEqual(Path(tmp+"/out").read_text(), "ready=yes\n")
                self.assertNotIn("approval", log.getvalue())
                for key in ("GITHUB_ACTOR", "GITHUB_TRIGGERING_ACTOR", "GITHUB_REPOSITORY"):
                    with patch.dict(os.environ, {key: "other"}), self.assertRaises(ValueError):
                        run.main("plan")
                with patch.dict(os.environ, GITHUB_RUN_ATTEMPT="2"), self.assertRaises(ValueError):
                    run.main("plan")
                folder = Path(tmp)/"candidate"
                with patch.object(run, "Path", return_value=folder), patch.object(c, "check_payloads", fixture_payloads):
                    with patch.dict(api.run, status="in_progress", conclusion=None), patch.object(api, "items", api.items[:-1]):
                        with patch.dict(os.environ, SIGNED=gh.encode(api.signed()).decode()):
                            run.main("freeze")
                    run.main("receipt")
                    received = gh.parse(log.getvalue().splitlines()[1])
                    self.assertEqual(received, ticket)
                    self.assertNotIn("approval", received)
                    self.assertEqual(gh.parse((folder/"manifest.json").read_bytes())["schema"], 3)
                    run.inspect(api, received)
                self.assertNotIn(control.APPROVAL, [call.args[0] for call in get.call_args_list])
            api.payload["ticket"] = received
            for change in (dict(approval=PLANNED), dict(attempt=4), dict(manifest="f"*64)):
                with patch.dict(received, change), self.assertRaises(ValueError):
                    api.promote(adhoc=tag)
            with patch.object(api, "record", {}), self.assertRaisesRegex(ValueError, "independent authorization"):
                api.promote(adhoc=tag)
            self.assertFalse(api.writes)
            api.promote(adhoc=tag)
            self.assertEqual(len(api.assets), 8)

    def test_plan_read_only_and_exact_run(self):
        api = self.api
        with redirect_stdout(io.StringIO()):
            self.assertFalse(run.plan(api, api.context, api.payload, 1, TAG))
            self.assertTrue(run.plan(api, api.context, api.payload, 2, TAG))
            build = dict(api.context, action="build", run=100)
            payload = dict(ticket=dict(tag=TAG, sha=SHA))
            with patch.object(control, "authorize", side_effect=AssertionError):
                run.plan(api, build, payload, 1, TAG)
                with self.assertRaises(ValueError):
                    run.plan(api, build, payload, 2, TAG)
        self.assertFalse(api.writes)

    def test_refuse_before_mutation(self):
        for label, change in {
            "wrong repo": lambda a:a.run["head_repository"].update(id=3),
            "wrong owner": lambda a:a.run.update(actor={"id":33}),
            "wrong branch": lambda a:a.items[0]["workflow_run"].update(head_branch="other"),
            "wrong runner": lambda a:a.jobs[0].update(labels=["other"]),
            "no runner": lambda a:a.jobs[1].update(runner_id=0),
            "wrong job date": lambda a:a.jobs[0].update(created_at=utc(-4)),
            "old freeze": lambda a:a.jobs[-1]["steps"][0].update(started_at=utc(-2)),
            "unexpected policy": lambda a:setattr(a,"config",a.config.replace(b'"pubkey":', b'"more":true,"pubkey":')),
            "wrong event": lambda a:a.run.update(event="push"),
            "wrong workflow": lambda a:a.run.update(workflow_id=3),
            "legacy launcher": lambda a:a.workflows[".github/workflows"].pop(),
            "job failed": lambda a:a.jobs[1].update(conclusion="failure"),
            "job replaced": lambda a:a.jobs[1].update(id=345),
            "later attempt": lambda a:a.run.update(run_attempt=3),
            "extra artifact": lambda a:a.items.append(a.items[1]),
            "missing artifact": lambda a:a.items.pop(),
            "expired": lambda a:a.items[1].update(expired=True),
            "expires soon": lambda a:a.items[0].update(expires_at=utc()),
            "outer digest": lambda a:a.zips.update({1:b"changed"}),
            "wrong ID": lambda a:a.items[0].update(id=3),
            "wrong key": lambda a:setattr(a, "config", a.config.replace(b"latest",b"other")),
            "tag moved": lambda a:a.tag["object"].update(sha=MAIN),
            "annotated tag": lambda a:a.tag["object"].update(type="tag"),
            "unapproved run": lambda a:a.context.update(run=900),
            "foreign run": lambda a:a.items[1]["workflow_run"].update(id=800),
            "late approval": lambda a:a.context.update(expires=utc(-1)),
            "manifest": lambda a:a.payload["ticket"].update(manifest="a"*64),
            "incomplete": lambda a:a.payload["acceptance"]["regression"].update(unverified=1),
            "self approval": lambda a:a.payload["acceptance"]["audit"].update(actor="3"*64),
            "changed evidence": lambda a:a.payload["acceptance"]["regression"].update(proof="9"*64),
            "rollback": lambda a:a.latest.update(tag_name="v10.0.0"),
        }.items():
            with self.subTest(label=label):
                api = deepcopy(self.original)
                change(api)
                with self.assertRaises(ValueError):
                    api.promote()
                self.assertFalse(api.writes)
        for args in ({"adhoc":""},{"attempt":1},{"attempt":3}):
            with self.assertRaises(ValueError):
                self.api.promote(**args)
        self.assertFalse(self.api.writes)

    def test_interrupted_upload_recovery_and_replay(self):
        api = self.api
        def fail(*args):
            result = Memory.upload(api, *args)
            if len(api.assets) == 3:
                raise TimeoutError()
            return result
        with patch.object(api, "upload", fail), self.assertRaises(TimeoutError):
            api.promote()
        self.assertTrue(api.release["draft"])
        with self.assertRaises(ValueError):
            api.promote()
        api.recover()
        api.promote()
        self.assertEqual(len(api.writes), 10)
        api.recover()
        api.promote()
        self.assertEqual(len(api.writes), 10)

    def test_reject_private_corruption_and_id_replacement(self):
        api = self.api
        with patch.object(api, "asset", return_value=b"corrupt"), self.assertRaises(ValueError):
            api.promote()
        self.assertTrue(api.release["draft"])
        api.recover()
        api.assets[0]["id"] += 100
        with self.assertRaises(ValueError):
            api.promote()
        self.assertEqual(len(api.writes), 9)

    def test_public_fault_is_terminal(self):
        api = self.api
        def stale(*args, **kwargs):
            return b"stale" if kwargs.get("latest") else Memory.public(api,*args, **kwargs)
        with patch.object(api, "public", stale), self.assertRaises(ValueError):
            api.promote()
        self.assertFalse(api.release["draft"])
        with self.assertRaises(ValueError):
            api.promote()
        self.assertEqual(len(api.writes), 10)

    def test_latest_change_during_public_readback_is_reported(self):
        api = self.api
        def change(*args, **kwargs):
            result = Memory.public(api, *args, **kwargs)
            if kwargs.get("latest"):
                api.latest = dict(api.latest, id=777)
            return result
        with patch.object(api, "public", change), self.assertRaisesRegex(ValueError, "wrong latest"):
            api.promote()
        self.assertFalse(api.release["draft"])
        self.assertEqual(len(api.writes), 10)

    def test_published_version_and_prior_signer_failure_stop_production(self):
        api = self.api
        context = dict(api.context, action="build", run=100)
        payload = dict(ticket=dict(tag=TAG, sha=SHA))
        with patch.object(api, "release", dict(tag_name=TAG)), self.assertRaisesRegex(ValueError, "already released"):
            run.plan(api, context, payload, 1, "")
        with patch.object(run, "GitHub", return_value=api), patch.object(control, "checkout_head", return_value=MAIN), \
                patch.object(run, "current", return_value=(context, payload, 2)), redirect_stdout(io.StringIO()), \
                patch.dict(os.environ, APPLE_CONFIGURED="false",
                           SIGNED="{}", RUNNER_TEMP="unused"):
            for name in ("Inspect payloads", "Sign updates", "Freeze"):
                old, = [j for j in api.jobs if j["name"] == name and j["run_attempt"] == 1]
                for command in ("inspect-inputs", "before-signing", "sign", "freeze"):
                    with patch.dict(old, conclusion="failure"), self.assertRaisesRegex(ValueError, "already attempted"):
                        run.main(command)

    def test_producer_retry_requires_missing_artifact_and_no_prior_success(self):
        api = self.api
        target = "macos-release-arm64"
        context = dict(api.context, action="build", run=100)
        payload = dict(ticket=dict(tag=TAG, sha=SHA))
        api.run.update(status="in_progress", conclusion=None)
        api.jobs[0].update(status="in_progress")
        api.jobs = [j for j in api.jobs if j["name"] != "Mac arm64" or j["run_attempt"] != 1]
        api.items.pop()
        with tempfile.TemporaryDirectory() as folder, redirect_stdout(io.StringIO()), \
                patch.object(run, "GitHub", return_value=api), \
                patch.object(run, "current", return_value=(context, payload, 2)), \
                patch.object(control, "checkout_head", return_value=SHA), \
                patch.dict(os.environ, TARGET=target, GITHUB_ENV=folder + "/out"):
            with self.assertRaises(ValueError):
                run.main("producer")
            api.items.pop(0)
            with self.assertRaises(ValueError):
                run.main("producer")
            api.jobs.append(dict(api.jobs[0], run_attempt=1, id=1, conclusion="success"))
            with self.assertRaises(ValueError):
                run.main("producer")
            api.jobs[-1].update(status="completed", conclusion="failure")
            with self.assertRaises(ValueError):
                run.main("producer")
            api.jobs[-1].update(conclusion="cancelled", runner_id=0, steps=[])
            run.main("producer")
            self.assertEqual(Path(folder + "/out").read_text(), "PRODUCER_JOB=10\n")

    def test_duplicate_payloads_rejected_before_signing_freeze_and_inspection(self):
        import sign
        mac1 = "Weibo-IM-macOS-arm64"
        mac2 = "Weibo-IM-macOS-x86_64"
        win1 = "Weibo-IM-Windows-arm64.exe"
        win2 = "Weibo-IM-Windows-x64.exe"
        for dst, src in [(mac1+".app.tar.gz",mac2+".app.tar.gz"), (mac1+".dmg",mac2+".dmg"),
                         (mac1+".dmg",mac1+".app.tar.gz"), (mac1+".dmg",win2), (win1,win2)]:
            with self.subTest(dst=dst,src=src):
                api = deepcopy(self.original)
                i = 2 if dst == win1 else 0
                item = api.items[i]
                with zipfile.ZipFile(io.BytesIO(api.zips[item["id"]])) as z:
                    files = {k:z.read(k) for k in z.namelist()}
                files[dst] = api.final[dst] = api.final[src]
                files["SHA256SUMS"] = "".join(f"{c.digest(v)}  {k}\n" for k,v in files.items()
                                               if k not in {"identity.json","SHA256SUMS"}).encode()
                raw = api.zips[item["id"]] = archive(files)
                item.update(size_in_bytes=len(raw),digest="sha256:"+c.digest(raw))
                api.jobs[i]["steps"][-1]["name"] = f"Sealed {item['id']} {c.digest(raw)}"
                bundle = api.items.pop()
                api.run.update(status="in_progress",conclusion=None)
                with tempfile.TemporaryDirectory() as tmp:
                    folder = Path(tmp)/"validated"
                    with self.assertRaisesRegex(ValueError,"duplicate desktop payload"):
                        sign.prepare(api,SOURCE,folder)
                    self.assertFalse(folder.exists())
                with self.assertRaisesRegex(ValueError,"duplicate desktop payload"):
                    c.freeze(api,SOURCE,KEY,{})
                # Bind the changed ZIP and outer seal too. A freshly approved digest alone is insufficient.
                manifest = gh.parse(api.final["manifest.json"])
                record = manifest["packages"][item["name"]]
                record.update(files=c.summary(files),artifact=c.inventory(api,SOURCE,False)[item["name"]])
                manifest["assets"][dst] = manifest["assets"][src]
                api.final["manifest.json"] = gh.encode(manifest)
                api.zips[5] = raw = archive(api.final)
                bundle.update(size_in_bytes=len(raw),digest="sha256:"+c.digest(raw))
                api.items.append(bundle)
                api.run.update(status="completed",conclusion="success")
                api.payload["ticket"].update(zip=c.digest(raw),bytes=len(raw),manifest=c.digest(api.final["manifest.json"]))
                with self.assertRaisesRegex(ValueError,"duplicate desktop payload"):
                    run.inspect(api,api.payload["ticket"])
                self.assertFalse(api.writes)

    def test_artifact_creation_lag_after_upload(self):
        api = self.api
        job, item = api.jobs[0], api.items[0]
        upload = next(s for s in job["steps"] if s["name"] == "Upload sealed artifact")
        created = datetime.fromisoformat(item["created_at"])
        for seconds in (1, 5, 6, 60):
            with self.subTest(seconds=seconds):
                upload["completed_at"] = (created - timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%SZ")
                if seconds <= 5:
                    _, record = c.native_package(api, SOURCE, item["name"], item)
                    self.assertEqual(record["producer"]["job"], job["id"])
                else:
                    with self.assertRaisesRegex(ValueError, "artifact outside successful upload"):
                        c.native_package(api, SOURCE, item["name"], item)

    def test_queued_run_requires_active_producer_and_exact_source(self):
        import sign
        api = self.api
        api.run.update(status="queued", conclusion=None)
        with self.assertRaisesRegex(ValueError, "wrong source run"):
            c.inventory(api, SOURCE, True)
        api.items.pop()
        with self.assertRaisesRegex(ValueError, "wrong source run"):
            c.inventory(api, SOURCE, False)
        api.items.pop(0)
        api.jobs[0].update(status="in_progress", conclusion=None)
        target = "macos-release-arm64"
        self.assertEqual(sign.start_producer(api, SOURCE, target), 10)
        for change in (dict(status="completed", conclusion="success"), dict(status="waiting"),
                       dict(conclusion="failure"), dict(id=101), dict(run_attempt=1),
                       dict(head_sha=SHA), dict(workflow_id=1), dict(path=control.PROMOTE)):
            with self.subTest(change=change), patch.dict(api.run, change):
                with self.assertRaisesRegex(ValueError, "wrong source run"):
                    sign.start_producer(api, SOURCE, target)
        api.jobs[0].update(status="queued")
        with self.assertRaisesRegex(ValueError, "wrong production job"):
            sign.start_producer(api, SOURCE, target)

    def test_retry_checks_original_peer_receipts_and_live_bytes(self):
        import sign
        api = self.api
        api.run.update(status="in_progress",conclusion=None)
        api.items.pop()
        api.items.pop(0)
        api.jobs[0].update(status="in_progress")
        target = "macos-release-arm64"
        self.assertEqual(sign.start_producer(api,SOURCE,target),10)
        for label, change in {
            "missing":lambda a:a.items.pop(),
            "all missing":lambda a:a.items.clear(),
            "expired":lambda a:a.items[0].update(expired=True),
            "short retention":lambda a:a.items[0].update(expires_at=utc()),
            "wrong run":lambda a:a.items[0]["workflow_run"].update(id=4),
            "wrong attempt":lambda a:a.jobs[1].update(run_attempt=2),
            "lost old job":lambda a:a.jobs.pop(1),
            "lost receipt":lambda a:a.jobs[1]["steps"].pop(),
            "lost upload check":lambda a:a.jobs[1]["steps"].pop(1),
            "missing bytes":lambda a:a.zips.update({2:b"bad"}),
            "upload after failure":lambda a:a.jobs[1].update(conclusion="failure"),
            "wrong runner":lambda a:a.jobs[1].update(labels=["other"]),
            "wrong time":lambda a:a.items[0].update(created_at=utc(-2.3)),
            "same bytes new ID":lambda a:(a.zips.update({91:a.zips[2]}),a.items[0].update(id=91)),
        }.items():
            with self.subTest(reason=label):
                damaged = deepcopy(api)
                change(damaged)
                with self.assertRaises(ValueError):
                    sign.start_producer(damaged,SOURCE,target)
        # A different producer that never got a runner has no original ZIP to require.
        api.jobs[1].update(steps=[],runner_id=0,conclusion="cancelled")
        api.items.pop(0)
        api.jobs.append(dict(api.jobs[1],run_attempt=2,status="in_progress",conclusion=None))
        self.assertEqual(sign.start_producer(api,SOURCE,target),10)

    def test_inventory_changes_during_last_download(self):
        import sign
        for command in ("producer","before-upload","inspect-inputs","before-signing"):
            native = command in ("producer","before-upload")
            for change in ("lost","replaced","wrong job","expired","target arrived") if native else ("lost","replaced","wrong job","expired"):
                api = deepcopy(self.original)
                api.run.update(status="in_progress",conclusion=None)
                api.items.pop()
                inputs = api.signed()["inputs"]
                if native:
                    current = api.items.pop(0)
                    api.jobs[0].update(status="in_progress")
                else:
                    job, = [j for j in api.jobs if j["name"]=="Sign updates" and j["run_attempt"]==2]
                    job.update(status="in_progress",conclusion=None)
                context = dict(api.context,action="build",run=100)
                payload = dict(ticket=dict(tag=TAG,sha=SHA))
                changed = []

                def during_read(item):
                    if item == 4:
                        changed.append(change)
                        if change == "lost":
                            api.items.pop(0)
                        elif change == "replaced":
                            api.items[0]["id"] = 900
                        elif change == "wrong job":
                            api.jobs[1 if native else 0]["id"] = 901
                        elif change == "expired":
                            api.items[0]["expired"] = True
                        else:
                            api.items.append(current)
                    return Memory.archive(api,item)

                with self.subTest(command=command,change=change), tempfile.TemporaryDirectory() as tmp, \
                        patch.object(run,"GitHub",return_value=api), patch.object(run,"current",return_value=(context,payload,2)), \
                        patch.object(control,"checkout_head",return_value=SHA if native else MAIN), \
                        patch.object(sign,"check_payloads",fixture_payloads), patch.object(api,"archive",during_read), \
                        patch.dict(os.environ,APPLE_CONFIGURED="false",TARGET="macos-release-arm64",
                                   PRODUCER_JOB="10",GITHUB_ENV=tmp+"/out",RUNNER_TEMP=tmp,GITHUB_OUTPUT=tmp+"/out",
                                   INSPECTED_INPUTS=inputs), redirect_stdout(io.StringIO()):
                    with self.assertRaisesRegex(ValueError,"changed during download|expired|expiring|wrong artifact set"):
                        run.main(command)
                    self.assertEqual(changed,[change])
                    self.assertFalse((Path(tmp)/"out").exists())

    def test_concurrent_new_peer_may_finish_during_retry(self):
        import sign
        api = self.api
        api.items.pop()
        api.items.pop(0)
        peer = api.items.pop(0)
        api.run.update(status="in_progress",conclusion=None)
        api.jobs[0].update(status="in_progress")
        api.jobs[1].update(steps=[],runner_id=0,conclusion="cancelled")
        api.jobs.append(dict(api.jobs[1],run_attempt=2,status="in_progress",conclusion=None))

        def during_read(item):
            if item == 4:
                api.items.append(dict(peer,id=99))
            return Memory.archive(api,item)

        with patch.object(api,"archive",during_read):
            self.assertEqual(sign.start_producer(api,SOURCE,"macos-release-arm64"),10)
        self.assertEqual(api.items[-1]["id"],99)

    def test_inspection_receipt_must_match_and_precede_signing(self):
        import sign
        api = self.api
        check, = [j for j in api.jobs if j["name"]=="Inspect payloads" and j["run_attempt"]==2]
        signer, = [j for j in api.jobs if j["name"]=="Sign updates" and j["run_attempt"]==2]
        inputs = c.digest(gh.encode(gh.parse(api.final["manifest.json"])["packages"]))
        for mutation in (dict(steps=[]),dict(id=80),dict(completed_at=utc(-0.5)),dict(run_attempt=1),
                         dict(steps=[check["steps"][0],dict(check["steps"][1],name="Inspected "+"f"*64)])):
            with patch.dict(check,mutation):
                with self.assertRaises(ValueError):
                    api.promote()
                self.assertFalse(api.writes)
                with patch.dict(api.run,status="in_progress",conclusion=None), patch.object(api,"items",api.items[:-1]), \
                        patch.dict(signer,status="in_progress",conclusion=None), tempfile.TemporaryDirectory() as tmp, \
                        patch.dict(os.environ,INSPECTED_INPUTS=inputs):
                    with self.assertRaises(ValueError):
                        sign.prepare(api,SOURCE,Path(tmp)/"inputs")
                    self.assertFalse((Path(tmp)/"inputs").exists())

    def test_second_retry_uses_first_success_not_inherited_ids(self):
        import sign
        api = self.api
        api.run.update(status="in_progress",conclusion=None,run_attempt=3)
        api.items.pop()
        api.items.pop(0)
        target = "macos-release-arm64"
        current = dict(api.jobs[0],status="in_progress",run_attempt=3,id=500)
        jobs = [j for j in api.jobs if j["run_attempt"] == 1]
        copied = [dict(j, run_attempt=2,id=idx+50) for idx,j in enumerate(jobs)]
        api.jobs = jobs + copied + [current]
        def attempts(path):
            if path == "/actions/runs/100/attempts/3":
                return dict(id=100,run_attempt=3,head_sha=MAIN,run_started_at=utc(-3))
            data = Memory.get(api,path)
            if path == "/actions/runs/100/attempts/2":
                data.update(conclusion="failure")
            return data
        source = dict(SOURCE,attempt=3)
        with patch.object(api,"get",attempts):
            self.assertEqual(sign.start_producer(api,source,target),500)
            # The copied row cannot replace lost evidence in the original attempt.
            jobs[0]["steps"] = []
            with self.assertRaises(ValueError):
                sign.start_producer(api,source,target)

    def test_released_during_native_work_or_freeze_cannot_upload(self):
        api = self.api
        api.run.update(status="in_progress",conclusion=None)
        api.items.pop()
        context = dict(api.context, action="build", run=100)
        payload = dict(ticket=dict(tag=TAG,sha=SHA))
        signed = gh.encode(api.signed()).decode()
        def revoke(item):
            api.release = dict(tag_name=TAG)
            return Memory.archive(api,item)
        with patch.object(run,"GitHub",return_value=api), patch.object(run,"current",return_value=(context,payload,2)), \
                patch.dict(os.environ,SIGNED=signed,
                           TARGET="macos-release-arm64",PRODUCER_JOB="10"), redirect_stdout(io.StringIO()):
            with patch.object(control,"checkout_head",return_value=MAIN), tempfile.TemporaryDirectory() as tmp, \
                    patch.object(run,"Path",return_value=Path(tmp)/"candidate"), patch.object(api,"archive",revoke), \
                    self.assertRaisesRegex(ValueError,"already released"):
                with patch.object(c, "check_payloads", fixture_payloads):
                    run.main("freeze")
            api.jobs[0].update(status="in_progress")
            api.items.pop(0)
            with patch.object(control,"checkout_head",return_value=SHA):
                with self.assertRaisesRegex(ValueError,"already released"):
                    run.main("before-upload")
                api.release = None
                run.main("before-upload")
                with patch.object(api,"archive",revoke), self.assertRaisesRegex(ValueError,"already released"):
                    run.main("before-upload")

    def test_read_only_candidate_before_tag(self):
        api = self.api
        api.tag = None
        api.record = None
        with redirect_stdout(io.StringIO()) as log, patch.object(c, "check_payloads", fixture_payloads):
            run.inspect(api, api.payload["ticket"])
        self.assertIn(api.payload["ticket"]["manifest"], log.getvalue())
        self.assertFalse(api.writes)

    def test_inner_mismatch_even_with_fresh_zip_hash(self):
        for label in ("extra", "notes", "sum", "identity", "mode", "duplicate key", "main", "runtime", "short build"):
            with self.subTest(label=label):
                api = deepcopy(self.original)
                files = package("macos-release-arm64", 10, 2)
                if label == "extra":
                    files["../launch"] = b"not executable"
                elif label == "notes":
                    files["notes.md"] = b"wrong"
                elif label == "main":
                    files["identity.json"] = files["identity.json"].replace(MAIN.encode(), SHA.encode())
                elif label == "identity":
                    files["identity.json"] = files["identity.json"].replace(SHA.encode(), MAIN.encode())
                elif label in ("runtime","short build"):
                    identity = gh.parse(files["identity.json"])
                    if label == "runtime":
                        identity["runtime"] = c.digest(b"darwin-x64")
                    else:
                        identity["buildId"] = "short"
                    files["identity.json"] = gh.encode(identity)
                elif label == "mode":
                    files["signing-mode.txt"] = b"release\n"
                elif label == "duplicate key":
                    files["identity.json"] = b'{"job":10,' + files["identity.json"][1:]
                files["SHA256SUMS"] = "".join(c.digest(v) + "  " + k + "\n" for k,v in files.items()
                        if k not in {"SHA256SUMS","identity.json"}).encode()
                if label == "sum":
                    files["SHA256SUMS"] += files["SHA256SUMS"]
                api.zips[1] = raw = archive(files)
                api.items[0].update(size_in_bytes=len(raw), digest="sha256:" + c.digest(raw))
                api.jobs[0]["steps"][-1]["name"] = f"Sealed 1 {c.digest(raw)}"
                items = c.inventory(api, SOURCE, True)
                with self.assertRaises(ValueError):
                    c.collect(api, SOURCE, items)
                with self.assertRaisesRegex(ValueError, "artifact set changed"):
                    api.promote()
                self.assertFalse(api.writes)

    def test_reseal_cannot_smuggle_a_different_feed_or_unsigned_installer(self):
        for key in ("latest.json", "SHA256SUMS", "Weibo-IM-macOS-arm64.dmg", "notes.md", "manifest.json"):
            with self.subTest(key=key):
                api = deepcopy(self.original)
                api.final[key] += b"x"
                api.zips[5] = raw = archive(api.final)
                api.items[4].update(size_in_bytes=len(raw), digest="sha256:" + c.digest(raw))
                api.payload["ticket"].update(zip=c.digest(raw), bytes=len(raw))
                api.record = control.approval(api.context, api.payload)
                with self.assertRaises(ValueError):
                    api.promote()
                self.assertFalse(api.writes)

    def test_revoked_while_checking_private_draft(self):
        api = self.api
        def revoke(*args):
            api.record = {}
            return Memory.asset(api, *args)
        with patch.object(api, "asset", revoke), self.assertRaises(ValueError):
            api.promote()
        self.assertTrue(api.release["draft"])
        self.assertNotIn("publish", api.writes)

    def test_reject_untrusted_context_and_duplicate_input(self):
        env = dict(GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_REPOSITORY=gh.REPO,
                   GITHUB_REPOSITORY_ID=str(gh.REPO_ID), GITHUB_ACTOR="someblue", GITHUB_TRIGGERING_ACTOR="someblue",
                   GITHUB_SHA=MAIN, GITHUB_WORKFLOW_SHA=MAIN, GITHUB_REF="refs/heads/main",
                   GITHUB_WORKFLOW_REF=f"{gh.REPO}/{control.PROMOTE}@refs/heads/main", OPERATION="publish",
                   GITHUB_RUN_ID="200", GITHUB_RUN_ATTEMPT="2", EXPIRES=utc(1),
                   REQUEST=gh.encode(self.api.payload).decode())
        with patch.dict(os.environ, env):
            self.assertEqual(control.current()[1], self.api.payload)
            for key,value in (("GITHUB_REPOSITORY_ID","1"), ("GITHUB_EVENT_NAME","pull_request"),
                              ("GITHUB_REF","refs/tags/" + TAG), ("GITHUB_TRIGGERING_ACTOR","stranger"),
                              ("GITHUB_WORKFLOW_SHA",SHA), ("GITHUB_WORKFLOW_REF",c.WORKFLOW),
                              ("REQUEST",'{"ticket":1,"ticket":2}')):
                with patch.dict(os.environ,{key:value}), self.assertRaises(ValueError):
                    control.current()

    def test_transport_redirects_strip_authorization(self):
        from unittest.mock import MagicMock
        import http.client
        calls = []
        def connection(host, **kwargs):
            conn = MagicMock()
            def request(method, path, body, headers):
                calls.append((host, method, path, headers.get("Authorization")))
            conn.request = request
            response = conn.getresponse.return_value
            cdn = "release-assets.githubusercontent.com"
            response.status = 200 if host == cdn else 302
            response.read.return_value = b"test"
            def header(name, default):
                if name != "Location":
                    return default
                if "/latest/" in calls[-1][2]:
                    return gh.DOWNLOAD + "/download/" + TAG + "/latest.json"
                return "https://" + cdn + "/asset"
            response.getheader.side_effect = header
            return conn
        with patch.dict(os.environ, GH_TOKEN="fixture"), patch.object(http.client,"HTTPSConnection",connection):
            self.assertEqual(gh.GitHub().asset(77,4), b"test")
            self.assertEqual(gh.GitHub().public(TAG,"latest.json",4,latest=True), b"test")
            with self.assertRaises(ValueError):
                gh.GitHub().public("v1.0.0","latest.json",4,latest=True)
        self.assertEqual(calls[0][-1],"Bearer fixture")
        self.assertTrue(all(not call[-1] for call in calls[1:]))

    def test_plan_pin_and_moved_refs_block_producer_and_signer(self):
        api = self.api
        context = dict(api.context, action="build", run=100)
        payload = dict(ticket=dict(tag=TAG, sha=SHA))
        run.plan(api, context, payload, 1, "")
        for attempt in (2, 3):
            with self.assertRaises(ValueError):
                run.plan(api, context, payload, attempt, "")
        for command in ("producer", "before-upload", "inspect-inputs", "before-signing", "sign", "freeze"):
            head = SHA if command in ("producer", "before-upload") else MAIN
            with patch.object(run, "GitHub", return_value=api), patch.object(control, "checkout_head", return_value=head), \
                    patch.object(run, "current", return_value=(context, payload, 2)), \
                    patch.dict(os.environ, APPLE_CONFIGURED="false"):
                for ref in ("main", "release/" + TAG):
                    def moved(path):
                        item = Memory.get(api, path)
                        if path == "/git/ref/heads/" + ref:
                            item["object"]["sha"] = "7"*40
                        return item
                    with patch.object(api, "get", moved), self.assertRaisesRegex(ValueError, "branch moved"):
                        run.main(command)
                with patch.object(control, "checkout_head", return_value="8"*40), self.assertRaisesRegex(ValueError, "checkout"):
                    run.main(command)
                with patch.dict(context, expires=utc(-1)), self.assertRaisesRegex(ValueError, "expired"):
                    run.main(command)
                if command in ("before-signing", "sign"):
                    with patch.dict(os.environ, APPLE_CONFIGURED="true"), self.assertRaisesRegex(ValueError, "Apple"):
                        run.main(command)

    def test_signer_only_gets_validated_bytes_and_rechecks_each_file(self):
        api = self.api
        context = dict(api.context, action="build", run=100)
        payload = dict(ticket=dict(tag=TAG, sha=SHA))
        api.run.update(status="in_progress", conclusion=None)
        api.items.pop()
        signer, = [j for j in api.jobs if j["name"]=="Sign updates" and j["run_attempt"]==2]
        signer.update(status="in_progress", conclusion=None)
        calls = []
        def fake_sign(args, *, cwd, env, **options):
            self.assertEqual(set(env), {"PATH","TAURI_SIGNING_PRIVATE_KEY","TAURI_SIGNING_PRIVATE_KEY_PASSWORD"})
            self.assertEqual(args[0], "node")
            self.assertTrue(args[1].endswith("/signer/node_modules/@tauri-apps/cli/tauri.js"))
            self.assertEqual(args[2:4], ["signer","sign"])
            platform, = [p for p, _, suffix, _ in c.TARGETS.values() if c.update_name(suffix) == args[4]]
            self.assertEqual((cwd / args[4]).read_bytes(), platform.encode())
            calls.append(args[4])
            (cwd / (args[4]+".sig")).write_bytes(SIGNED[platform])
        with tempfile.TemporaryDirectory() as temp, patch.object(run, "GitHub", return_value=api), \
                patch.object(control, "checkout_head", return_value=MAIN), redirect_stdout(io.StringIO()), \
                patch.object(run, "current", return_value=(context,payload,2)), \
                patch.dict(os.environ, APPLE_CONFIGURED="false",
                           RUNNER_TEMP=temp, GITHUB_OUTPUT=temp+"/output", GH_TOKEN="dummy"):
            with self.assertRaisesRegex(ValueError,"uninspected"):
                run.main("before-signing")
            os.environ["INSPECTED_INPUTS"] = api.signed()["inputs"]
            run.main("before-signing")
            os.environ["PREPARED_INPUTS"] = (Path(temp)/"output").read_text().strip().removeprefix("inputs=")
            os.environ["GITHUB_OUTPUT"] = temp+"/signed"
            folder = Path(temp)/"payloads"
            self.assertEqual(len(list(folder.iterdir())),5)
            with self.assertRaisesRegex(ValueError,"missing updater"):
                run.main("sign")
            with patch.dict(os.environ, TAURI_SIGNING_PRIVATE_KEY="dummy", TAURI_SIGNING_PRIVATE_KEY_PASSWORD="dummy"):
                with patch.dict(os.environ, PREPARED_INPUTS=""), self.assertRaisesRegex(ValueError,"records changed"):
                    run.main("sign")
                first = folder / c.update_name(next(iter(c.TARGETS.values()))[2])
                good = first.read_bytes()
                def change_during_recheck(*args):
                    control.recheck_build(*args)
                    first.write_bytes(b"changed during network call")
                with patch("sign.recheck_build", change_during_recheck), patch("subprocess.run") as cli, \
                        self.assertRaisesRegex(ValueError,"input changed"):
                    run.main("sign")
                cli.assert_not_called()
                first.write_bytes(good)
                def change_during_cli(*args, **kwargs):
                    first.write_bytes(b"changed after signing")
                with patch("subprocess.run", change_during_cli), self.assertRaisesRegex(ValueError,"input changed"):
                    run.main("sign")
                first.write_bytes(good)
                with patch("subprocess.run", fake_sign):
                    run.main("sign")
                self.assertEqual(len(set(calls)),4)
                result = gh.parse((Path(temp)/"signed").read_text().removeprefix("signed="))
                self.assertEqual(result,api.signed())
                file = folder / calls[-1]
                original = file.read_bytes()
                file.write_bytes(b"fail")
                with patch("subprocess.run", fake_sign), self.assertRaisesRegex(ValueError,"input changed"):
                    run.main("sign")
                self.assertEqual(len(calls),4)
                file.write_bytes(original)
                def revoke(*args, **kwargs):
                    fake_sign(*args, **kwargs)
                    api.release = dict(tag_name=TAG)
                with patch("subprocess.run",revoke), self.assertRaisesRegex(ValueError,"already released"):
                    run.main("sign")
                self.assertEqual(len(calls),5)

    def test_inherited_synthetic_job_and_prior_signing_are_not_evidence(self):
        api = self.api
        job = api.jobs[0]
        job.update(created_at=utc(-0.5), started_at=utc(-2.2))
        with self.assertRaisesRegex(ValueError, "inherited"):
            c.producer(api, SOURCE, api.items[0], job["name"], 2)
        for phase in ("Inspect payloads","Sign updates","Freeze"):
            old, = [j for j in api.jobs if j["name"]==phase and j["run_attempt"]==1]
            with patch.dict(old, conclusion="failure"), self.assertRaisesRegex(ValueError,"already attempted"):
                c.history(api,SOURCE,None)
        with self.assertRaises(ValueError):
            c.history(api,SOURCE,"missing")
        with self.assertRaisesRegex(ValueError,"retry limit"):
            c.history(api,dict(SOURCE,attempt=4),None)
        old, = [j for j in api.jobs if j["name"]=="Mac arm64" and j["run_attempt"]==1]
        with patch.dict(old, conclusion="failure", steps=[dict(name="Upload sealed artifact",conclusion="success")]):
            with self.assertRaisesRegex(ValueError,"previous upload"):
                c.history(api,SOURCE,old["name"])
            with self.assertRaisesRegex(ValueError,"previous upload"):
                c.producer(api,SOURCE,api.items[0],old["name"],2)
        with patch.dict(old, conclusion="failure", steps=[dict(name="Upload sealed artifact",conclusion="skipped")]):
            c.history(api,SOURCE,old["name"])

    def test_final_metadata_read_must_precede_live_guard(self):
        for change in ("revoke", "expiry", "tag", "latest", "replace"):
            api = deepcopy(self.original)
            seen = 0
            def mutate(path):
                nonlocal seen
                result = Memory.get(api,path)
                if path == "/releases/99/assets?per_page=100" and len(api.assets)==8:
                    seen += 1
                    if seen == 3:
                        if change == "revoke":
                            api.record = {}
                        if change == "expiry":
                            api.context["expires"] = utc(-1)
                        if change == "tag":
                            api.tag["object"]["sha"] = MAIN
                        if change == "latest":
                            api.latest["id"] = 666
                        if change == "replace":
                            api.approved = "3"*40
                return result
            with patch.object(api, "get", mutate), self.assertRaises(ValueError):
                api.promote()
            self.assertEqual(seen,3)
            self.assertTrue(api.release["draft"])
            self.assertNotIn("publish",api.writes)

    def test_lost_exclusivity_or_in_flight_revoke(self):
        api = self.api
        def competing(path):
            if path.endswith("status=in_progress&per_page=1"):
                return dict(total_count=1, workflow_runs=[{}])
            return Memory.get(api,path)
        with patch.object(api,"get",competing), self.assertRaisesRegex(ValueError,"another release"):
            api.promote()
        self.assertFalse(api.writes)
        def in_flight(*args):
            result = Memory.publish(api,*args)
            api.record = {}
            return result
        with patch.object(api,"publish",in_flight), self.assertRaisesRegex(ValueError,"independent authorization"):
            api.promote()
        self.assertFalse(api.release["draft"])
        self.assertEqual(api.writes.count("publish"),1)

    def test_approval_file_cannot_be_a_link_or_foreign_commit(self):
        for mode in ("link", "author", "multiple"):
            api = self.api
            def bad(path):
                data = Memory.get(api,path)
                if path.startswith("/git/trees/") and mode=="link":
                    data["tree"][0]["mode"]="120000"
                if path.startswith("/commits/") and mode=="author":
                    data["author"]["id"]=1
                if path.startswith("/git/trees/") and mode=="multiple":
                    data["tree"].append(data["tree"][0])
                return data
            with patch.object(api,"get",bad), self.assertRaises(ValueError):
                api.promote()
            self.assertFalse(api.writes)

    def test_verify_rejects_newly_hashed_invalid_feed(self):
        for field in ("url","signature"):
            api = deepcopy(self.original)
            feed = gh.parse(api.final["latest.json"])
            entry = feed["platforms"]["windows-x86_64"]
            entry[field] = ("https://invalid.test/" if field=="url" else "eA==")
            api.final["latest.json"] = gh.encode(feed)
            meta = gh.parse(api.final["manifest.json"])
            meta["assets"]["latest.json"] = c.summary({"latest.json":api.final["latest.json"]})["latest.json"]
            api.final["manifest.json"] = gh.encode(meta)
            api.zips[5] = raw = archive(api.final)
            api.items[4].update(size_in_bytes=len(raw),digest="sha256:"+c.digest(raw))
            api.payload["ticket"].update(zip=c.digest(raw),bytes=len(raw),manifest=c.digest(api.final["manifest.json"]))
            api.payload["acceptance"]["manifest"]=api.payload["ticket"]["manifest"]
            api.record=control.approval(api.context,api.payload)
            with self.assertRaises(ValueError if field=="url" else c.subprocess.CalledProcessError):
                api.promote()
            self.assertFalse(api.writes)

    def test_workflow_boundary(self):
        new = Path(".github/workflows/promote.yml").read_text()
        old = Path(".github/workflows/release.yml").read_text()
        for workflow in (new,old):
            check = "run: python3 -IB tests/desktop_promotion.py -v"
            self.assertLess(workflow.index(check),workflow.index("run: python3 -B scripts/release/run.py plan"))
            self.assertNotIn("push:",workflow)
            self.assertIn("group: desktop-release", workflow)
            self.assertIn("cancel-in-progress: false", workflow)
            self.assertIn("github.ref == 'refs/heads/main'",workflow)
        self.assertEqual(new.count("contents: write"),1)
        self.assertIn("needs.plan.outputs.ready == 'yes' && github.run_attempt == '2'",new)
        self.assertNotIn("contents: write",old)
        self.assertNotIn("approval", old.lower())
        windows = Path(".github/workflows/windows.yml").read_text()
        build = Path("scripts/build-desktop.mjs").read_text()
        guard = build.index('"scripts/release/identity.mjs", "--check-runtime", "src-tauri/runtime/manifest.json"')
        self.assertLess(build.index('"@tauri-apps/cli/tauri.js"'), guard)
        self.assertLess(guard, build.index('"scripts/sign-desktop.mjs"'))
        mac = Path("scripts/package-macos.sh").read_text()
        self.assertLess(mac.index('--check-runtime "$runtime/manifest.json"'), mac.index("hdiutil create"))
        mounted = mac.index('--check-runtime "$mount/Weibo IM.app/Contents/Resources/runtime/manifest.json"')
        self.assertLess(mac.index("hdiutil attach"), mounted)
        self.assertLess(mounted, mac.index('"$mount/Weibo IM.app/Contents/MacOS/weibo-im" &'))
        self.assertLess(mounted, mac.index("pnpm test:desktop"))
        self.assertIn("fail-fast: true", old)
        self.assertIn("fail-fast: ${{ inputs.release == true }}", windows)
        self.assertIn("if: inputs.release\n        uses: Swatinem/rust-cache@", windows)
        self.assertNotIn("rust-cache@", old.split("  package-windows:")[1] + new)
        for producer in (old,windows):
            self.assertEqual(producer.count("rust-cache@"), 1)
            self.assertRegex(producer, r"uses: Swatinem/rust-cache@[0-9a-f]{40} ")
            cache = producer.index("uses: Swatinem/rust-cache@")
            self.assertLess(producer.index("run.py producer"), cache)
            self.assertLess(cache, producer.index("pnpm tauri:build"))
            self.assertIn("workspaces: src-tauri", producer)
            self.assertIn("prefix-key: desktop-release-v1-${{ matrix.runner }}-${{ matrix.arch }}", producer)
            for option in ("cache-bin", "cache-workspace-crates", "cache-on-failure"):
                self.assertIn(f"{option}: false", producer)
            self.assertIn("SOURCE_SHA: ${{ inputs.source }}", producer)
            self.assertIn("node scripts/release/identity.mjs", producer)
            self.assertLess(producer.index("run.py before-upload"), producer.index("name: Upload sealed artifact"))
            self.assertIn("name: Sealed ${{ steps.upload.outputs.artifact-id }} ${{ steps.upload.outputs.artifact-digest }}", producer)
            self.assertNotIn("retention-days: 3\n", producer)
        self.assertNotIn("secrets.",windows)
        self.assertNotIn("TAURI_SIGNING",old.split("  sign:")[0])
        signer=old.split("  sign:")[1].split("  freeze:")[0]
        inspect = old.split("  inspect:")[1].split("  sign:")[0]
        self.assertNotRegex(inspect, r"secrets\.|inputs.source|install-signer|upload-artifact")
        self.assertIn("run.py inspect-inputs", inspect)
        self.assertIn("Inspected ${{ steps.check.outputs.inputs }}", inspect)
        self.assertIn("INSPECTED_INPUTS: ${{ needs.inspect.outputs.inputs }}",signer)
        self.assertIn("PREPARED_INPUTS: ${{ steps.prepare.outputs.inputs }}",signer)
        self.assertIn("sparse-checkout:",signer)
        self.assertNotRegex(signer,r"pnpm|package-macos|inputs.source|test:desktop")
        installer=Path("scripts/release/install-signer.sh").read_text()
        lock=Path("pnpm-lock.yaml").read_text()
        pins = re.findall(r"install_cli_part (cli[\w-]*) '([^']+)'",installer)
        self.assertEqual(len(pins),2)
        for package, sha in pins:
            self.assertIn(f"'@tauri-apps/{package}@2.11.4':\n    resolution: {{integrity: sha512-{sha}}}",lock)
        self.assertNotRegex(new,r"secrets\.|\b(cargo|npm|pnpm|tauri|codesign|signer|upload-artifact)\b")


if __name__ == "__main__":
    unittest.main()
