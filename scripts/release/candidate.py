"""Freeze once. Later compare the sealed files to their producers without extracting ZIP paths."""

import base64
import hashlib
import io
import os
import re
import stat
import subprocess
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from github import DOWNLOAD, LIMIT, REPO, REPO_ID, encode, parse, require

WORKFLOW = ".github/workflows/release.yml"
WINDOWS = ".github/workflows/windows.yml"
WORKFLOW_ID = 437099190
OWNER_ID = 5562124
BUNDLE = "desktop-candidate"
KEY_HASH = "d2408c5cba30b5797f8abf32fa64ab57f04a5771ff855c31d697e206c42ade4f"
TARGETS = {
    "macos-release-arm64": ("darwin-aarch64", "darwin-arm64", "macOS-arm64", "Mac arm64"),
    "macos-release-x86_64": ("darwin-x86_64", "darwin-x64", "macOS-x86_64", "Mac x86_64"),
    "windows-release-arm64": ("windows-aarch64", "win32-arm64", "Windows-arm64", "package-windows / Windows arm64"),
    "windows-release-x64": ("windows-x86_64", "win32-x64", "Windows-x64", "package-windows / Windows x64"),
}
RUNNERS = {
    "Mac arm64": "macos-15", "Mac x86_64": "macos-15-intel",
    "package-windows / Windows arm64": "windows-11-arm", "package-windows / Windows x64": "windows-2022",
    "Sign updates": "ubuntu-24.04", "Freeze": "ubuntu-24.04",
}
HEX = r"[0-9a-f]{64}"
TAG = r"v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def number(value):
    require(type(value) is int and 0 < value < 2**53, "invalid ID")
    return value


def summary(files):
    return {name: {"bytes": len(data), "sha256": digest(data)} for name, data in files.items()}


def timestamp(value):
    require(value.endswith("Z"), "expected UTC")
    return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def check_key(config):
    updater = parse(config)["plugins"]["updater"]
    key = base64.b64decode(updater["pubkey"], validate=True)
    require(set(updater) == {"pubkey", "endpoints"} and digest(key) == KEY_HASH
            and updater["endpoints"] == [DOWNLOAD + "/latest/download/latest.json"],
            "updater key or endpoint changed")
    return key


def signature(key, payload, signed):
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder)
        (path / "public").write_bytes(key)
        (path / "payload").write_bytes(payload)
        (path / "payload.minisig").write_bytes(base64.b64decode(signed, validate=True))
        subprocess.run(["minisign", "-Vm", "payload", "-p", "public"], cwd=folder,
                       env={"PATH": os.environ["PATH"]}, check=True, timeout=120,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def unpack(api, item, names):
    raw = api.archive(item["id"])
    require(len(raw) == item["size_in_bytes"] and "sha256:" + digest(raw) == item["digest"],
            "artifact ZIP differs")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        entries = archive.infolist()
        require(len(entries) == len(names) and set(archive.namelist()) == names, "unexpected ZIP entries")
        require(sum(entry.file_size for entry in entries) <= LIMIT, "expanded artifact too large")
        for entry in entries:
            require(entry.orig_filename == entry.filename and 0 < entry.file_size and
                    stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG), "unsafe ZIP member")
            if not entry.filename.endswith((".exe", ".dmg", ".tar.gz")):
                require(entry.file_size <= 512 * 1024, "metadata too large")
        return {entry.filename: archive.read(entry) for entry in entries}


def check_sums(files, expected):
    lines = files["SHA256SUMS"].decode("ascii").splitlines()
    require(len(lines) == len(expected), "incomplete checksums")
    found = set()
    for line in lines:
        match = re.fullmatch(r"([0-9a-f]{64})  (?:\./)?([a-zA-Z0-9._-]+)", line)
        require(match and match[2] in expected and match[1] == digest(files[match[2]]), "bad checksum")
        found.add(match[2])
    require(found == expected, "wrong checksum set")


def inventory(api, source, sealed, *, building=False):
    run_id, sha, attempt = source["run"], source["main"], source["attempt"]
    path = f"/actions/runs/{run_id}"
    run = api.get(path)
    require(run["id"] == run_id and run["run_attempt"] == attempt and
            run["repository"]["id"] == run["head_repository"]["id"] == REPO_ID and
            run["repository"]["full_name"] == REPO and
            run["actor"]["id"] == run["triggering_actor"]["id"] == run["repository"]["owner"]["id"] == OWNER_ID and
            run["head_branch"] == "main" and
            run["head_sha"] == sha and run["event"] == "workflow_dispatch" and
            run["path"] == WORKFLOW and run["workflow_id"] == WORKFLOW_ID and
            (run["status"], run["conclusion"]) == (("completed", "success") if sealed else ("in_progress", None)),
            "wrong source run")
    refs = run["referenced_workflows"]
    require(len(refs) == 1 and refs[0]["sha"] == sha and refs[0]["ref"] == "refs/heads/main"
            and refs[0]["path"] == f"{REPO}/{WINDOWS}@{sha}", "wrong Windows workflow")
    data = api.get(path + "/artifacts?per_page=100")
    expected = set(TARGETS) | ({BUNDLE} if sealed else set())
    items = {a["name"]: a for a in data["artifacts"]}
    if building:
        require(not sealed and set(items) <= set(TARGETS), "unexpected production artifacts")
        expected = set(items)
    require(set(items) == expected and len(expected) == data["total_count"] == len(data["artifacts"])
            == len({number(a["id"]) for a in items.values()}), "wrong artifact set")
    now = datetime.now(timezone.utc).timestamp()
    for item in items.values():
        origin = item["workflow_run"]
        require(origin["id"] == run_id and origin["head_sha"] == sha and origin["head_branch"] == "main" and
                origin["repository_id"] == origin["head_repository_id"] == REPO_ID and
                item["expired"] is False and timestamp(run["created_at"]) <= timestamp(item["created_at"]) <= now
                and now + 1800 < timestamp(item["expires_at"]) and 0 < item["size_in_bytes"] <= LIMIT and
                re.fullmatch("sha256:" + HEX, item["digest"]), "foreign, oversized or expiring artifact")
    return {name: {k: item[k] for k in ("id", "name", "size_in_bytes", "digest", "created_at", "expires_at")}
            for name, item in items.items()}


def history(api, source, job_name):
    run, attempt = source["run"], source["attempt"]
    require(2 <= number(attempt) <= 4, "production retry limit exceeded")
    if job_name:
        require(job_name in {v[-1] for v in TARGETS.values()}, "unknown producer")
    originals = {}
    for prior in range(2, attempt):
        path = f"/actions/runs/{run}/attempts/{prior}"
        previous = api.get(path)
        require(previous["id"] == run and previous["run_attempt"] == prior and
                previous["head_sha"] == source["main"] and previous["status"] == "completed" and
                previous["conclusion"] in ("failure", "cancelled", "timed_out"), "not a failed attempt")
        old = api.get(path + "/jobs?per_page=100")
        require(old["total_count"] == len(old["jobs"]), "missing production jobs")
        for phase in ("Sign updates", "Freeze"):
            row, = [j for j in old["jobs"] if j["name"] == phase]
            require(row["run_id"] == run and row["run_attempt"] == prior and row["head_sha"] == source["main"]
                    and row["status"] == "completed" and row["conclusion"] == "skipped" and row["steps"] == [],
                    "signing or freeze already attempted")
        for target, (_, _, _, name) in TARGETS.items():
            row, = [j for j in old["jobs"] if j["name"] == name]
            require(row["run_id"] == run and row["run_attempt"] == prior and row["head_sha"] == source["main"]
                    and row["status"] == "completed", "wrong prior producer")
            if row["conclusion"] == "success":
                require(name != job_name, "producer already succeeded")
                # Later attempts may give a copied success a fresh ID. Keep the first actual upload.
                originals.setdefault(target, prior)
                continue
            require(target not in originals and row["conclusion"] in ("failure", "cancelled", "timed_out"),
                    "missing failed producer")
            if row["steps"] == [] and row["conclusion"] == "cancelled" and row["runner_id"] == 0:
                continue
            upload, = [step for step in row["steps"] if step["name"] == "Upload sealed artifact"]
            require(upload["conclusion"] == "skipped", "previous upload possible")
    return originals


def job_window(api, source, name, attempt):
    # Reruns can expose inherited successes with new IDs but the old start and steps.
    require(2 <= number(attempt) <= source["attempt"], "invalid production attempt")
    path = f"/actions/runs/{source['run']}/attempts/{attempt}"
    origin = api.get(path)
    require(origin["id"] == source["run"] and origin["run_attempt"] == attempt and
            origin["head_sha"] == source["main"], "wrong producing attempt")
    jobs = api.get(path + "/jobs?per_page=100")
    require(len(jobs["jobs"]) == jobs["total_count"], "missing jobs")
    job, = [j for j in jobs["jobs"] if j["name"] == name]
    require(job["run_id"] == source["run"] and job["run_attempt"] == attempt and
            job["head_sha"] == source["main"] and job["labels"] == [RUNNERS[name]] and
            timestamp(origin["run_started_at"]) <= timestamp(job["created_at"]) <= timestamp(job["started_at"]),
            "wrong or inherited job")
    return job


def completed_step(job, step_name):
    step, = [s for s in job["steps"] if s["name"] == step_name]
    require(number(job["runner_id"]) and job["status"] == "completed" and
            job["conclusion"] == step["conclusion"] == "success" and
            timestamp(job["started_at"]) <= timestamp(step["started_at"]) <= timestamp(step["completed_at"]) <=
            timestamp(job["completed_at"]), "invalid job or step")
    return step


def producer(api, source, item, job_name, attempt):
    history(api, dict(source, attempt=attempt), job_name if job_name != "Freeze" else None)
    job = job_window(api, source, job_name, attempt)
    step = completed_step(job, "Upload sealed artifact")
    prior = completed_step(job, "Verify signed batch" if job_name == "Freeze" else "Record producer identity")
    require(timestamp(prior["completed_at"]) <= timestamp(step["started_at"]), "wrong upload order")
    if job_name == "Freeze":
        signer = job_window(api, source, "Sign updates", attempt)
        require(timestamp(signer["completed_at"]) <= timestamp(prior["started_at"]), "freeze predates signing")
    else:
        check = completed_step(job, "Recheck native upload")
        require(timestamp(prior["completed_at"]) <= timestamp(check["started_at"]) and
                timestamp(check["completed_at"]) <= timestamp(step["started_at"]), "missing upload check")
        receipt = completed_step(job, f"Sealed {item['id']} {item['digest'][7:]}")
        require(timestamp(step["completed_at"]) <= timestamp(receipt["started_at"]), "invalid upload receipt")
    require(timestamp(step["started_at"]) <= timestamp(item["created_at"]) <= timestamp(step["completed_at"]),
            "artifact outside successful upload")
    return {"job": number(job["id"]), "name": job_name, "attempt": attempt}


def update_name(suffix):
    return "Weibo-IM-" + suffix + (".app.tar.gz" if suffix.startswith("macOS") else ".exe")


def native_package(api, source, name, item):
    target, runtime, suffix, job = TARGETS[name]
    mac = target.startswith("darwin")
    update = update_name(suffix)
    files = {update, "signing-mode.txt"}
    if mac:
        dmg = "Weibo-IM-" + suffix + ".dmg"
        files.update((dmg, "notes.md", "body.md"))
    raw = unpack(api, item, files | {"SHA256SUMS", "identity.json"})
    check_sums(raw, files)
    identity = parse(raw["identity.json"])
    require(set(identity) == {"revision", "platform", "tag", "run", "attempt", "buildId", "runtime", "job", "approval"}
            and identity["approval"] == source["approval"] and identity["revision"] == source["sha"]
            and identity["platform"] == runtime and identity["tag"] == source["tag"]
            and identity["run"] == source["run"] and re.fullmatch(r"[A-Za-z0-9_-]{6,128}", identity["buildId"])
            and re.fullmatch(HEX, identity["runtime"]), "wrong producer identity")
    mode = "release-adhoc" if mac else "unsigned-publisher"
    require(raw["signing-mode.txt"].decode("ascii").splitlines() == [mode], "unexpected signing mode")
    proof = producer(api, source, item, job, identity["attempt"])
    require(proof["job"] == number(identity["job"]), "wrong producing job")
    return raw, {"artifact": item, "identity": identity, "files": summary(raw), "mode": mode,
                 "producer": proof}


def distinct_payloads(records):
    # The Windows installer is also its update. Each Mac has two different payloads.
    hashes = []
    for name, (_, _, suffix, _) in TARGETS.items():
        files = records[name]["files"]
        hashes.append(files[update_name(suffix)]["sha256"])
        if suffix.startswith("macOS"):
            hashes.append(files["Weibo-IM-" + suffix + ".dmg"]["sha256"])
    require(len(set(hashes)) == 6, "duplicate desktop payload")
    require(len({r["identity"]["runtime"] for r in records.values()}) == 4, "duplicate runtime identity")


def collect(api, source, items):
    assets, records = {}, {}
    notes = body = None
    for name, (_, _, suffix, _) in TARGETS.items():
        raw, records[name] = native_package(api, source, name, items[name])
        if suffix.startswith("macOS"):
            if notes is None:
                notes, body = raw["notes.md"], raw["body.md"]
            require(raw["notes.md"] == notes and raw["body.md"] == body and body.endswith(notes), "different notes")
            dmg = "Weibo-IM-" + suffix + ".dmg"
            assets[dmg] = raw[dmg]
        update = update_name(suffix)
        assets[update] = raw[update]
    require(len({r["producer"]["job"] for r in records.values()}) == 4, "mixed batch")
    distinct_payloads(records)
    return assets, records, notes, body


def signed_feed(api, source, key, assets, records, notes, signed):
    job = job_window(api, source, "Sign updates", source["attempt"])
    step = completed_step(job, "Sign validated payloads")
    require(set(signed) == {"job", "inputs", "signatures"} and signed["job"] == number(job["id"]) and signed["inputs"] == digest(encode(records)) and
            all(timestamp(r["artifact"]["created_at"]) <= timestamp(step["started_at"]) and
                r["producer"]["job"] != job["id"] for r in records.values()), "wrong signing job or inputs")
    tag = source["tag"]
    platforms = {}
    for target, _, suffix, _ in TARGETS.values():
        name = update_name(suffix)
        sig = signed["signatures"][target]
        signature(key, assets[name], sig)
        platforms[target] = {"signature": sig, "url": f"{DOWNLOAD}/download/{tag}/{name}"}
    require(set(signed["signatures"]) == set(platforms), "wrong signature set")
    return {"version": tag[1:], "notes": notes.decode(), "platforms": platforms, "pub_date": step["completed_at"]}


def manifest(source, records, assets, body, key, signer):
    return encode({"schema": 2, "repository": REPO, "repository_id": REPO_ID, "workflow": WORKFLOW,
                   "workflow_id": WORKFLOW_ID, "source": source, "packages": records, "signer": signer,
                   "updaterKey": digest(key), "assets": summary(assets), "body": summary({"notes.md": body})})


def freeze(api, source, key, signed):
    history(api, source, None)
    items = inventory(api, source, False)
    assets, records, notes, body = collect(api, source, items)
    assets["latest.json"] = encode(signed_feed(api, source, key, assets, records, notes, signed))
    assets["SHA256SUMS"] = "".join(f"{digest(assets[n])}  {n}\n" for n in sorted(assets)).encode()
    return {**assets, "notes.md": body, "manifest.json": manifest(source, records, assets, body, key, signed["job"])}


def verify(api, ticket, key, adhoc):
    source = {k: ticket[k] for k in ("tag", "sha", "main", "run", "attempt", "approval")}
    items = inventory(api, source, True)
    bundle = items[BUNDLE]
    require(bundle["id"] == ticket["bundle"] and bundle["digest"] == "sha256:" + ticket["zip"] and
            bundle["size_in_bytes"] == ticket["bytes"], "wrong frozen bundle")
    seal = producer(api, source, bundle, "Freeze", source["attempt"])
    require(seal["job"] == ticket["job"], "wrong freeze job")
    names = {"latest.json", "SHA256SUMS", "manifest.json", "notes.md"}
    for _, _, suffix, _ in TARGETS.values():
        for ext in ((".dmg", ".app.tar.gz") if suffix.startswith("macOS") else (".exe",)):
            names.add("Weibo-IM-" + suffix + ext)
    assets = unpack(api, bundle, names)
    body, original = assets.pop("notes.md"), assets.pop("manifest.json")
    require(digest(original) == ticket["manifest"], "unapproved manifest")
    pinned = parse(original)
    require(pinned["source"] == source and set(pinned["packages"]) == set(TARGETS) and
            all(pinned["packages"][name]["artifact"] == items[name] for name in TARGETS),
            "producer artifact set changed")
    require(pinned["assets"] == summary(assets) and pinned["body"] == summary({"notes.md": body}),
            "frozen bytes changed")
    feed = parse(assets["latest.json"])
    payloads, records, notes, original_body = collect(api, source, items)
    signed = {"job": pinned["signer"], "inputs": digest(encode(records)),
              "signatures": {k: v["signature"] for k, v in feed["platforms"].items()}}
    expected = signed_feed(api, source, key, payloads, records, notes, signed)
    require(adhoc is None or "-" in ticket["tag"] or adhoc == ticket["tag"], "stable ad-hoc exception missing")
    require(feed == expected and body == original_body and all(assets[k] == v for k, v in payloads.items()),
            "changed final assets or feed")
    check_sums(assets, set(assets) - {"SHA256SUMS"})
    require(all(r["producer"]["job"] != seal["job"] for r in records.values()) and
            signed["job"] != seal["job"] and timestamp(expected["pub_date"]) <= timestamp(bundle["created_at"]) and
            original == manifest(source, records, assets, body, key, signed["job"]), "source or final bytes changed")
    return body.decode(), assets, items
