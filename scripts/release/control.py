"""Only the repository owner's exact preflight run can consume an independent approval."""

import base64
import hashlib
import os
import re
import subprocess
import time
from pathlib import Path

from candidate import HEX, OWNER_ID, TAG, WORKFLOW, check_key, digest, number, timestamp
from github import REPO, REPO_ID, encode, parse, require

PROMOTE = ".github/workflows/promote.yml"
APPROVAL = "/git/ref/heads/desktop-authorizations"
SHA = r"[a-f0-9]{40}"


def checkout_policy(api, sha):
    # Compare exact Git blobs. Refuse old tag workflows and unexpected extra launchers.
    for directory in (".github/workflows", "scripts/release"):
        expected = {}
        for path in Path(directory).iterdir():
            if path.is_file():
                data = path.read_bytes()
                expected[path.name] = hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()
        entries = api.get(f"/contents/{directory}?ref={sha}")
        require(len(entries) == len(expected) and
                {e["name"]: e["sha"] for e in entries if e["type"] == "file"} == expected,
                "release logic differs or legacy launcher present")


def content(api, path):
    item = api.get(path)
    require(item["type"] == "file" and item["encoding"] == "base64", "expected GitHub file")
    return base64.b64decode(item["content"])


def check_branch(api, name, sha):
    branch = api.get("/git/ref/heads/" + name)
    require(branch["ref"] == "refs/heads/" + name and branch["object"]["type"] == "commit" and
            branch["object"]["sha"] == sha, "branch moved: " + name)


def check_source(api, ticket, main):
    check_branch(api, "main", main)
    if ticket["sha"] != main:
        check_branch(api, "release/" + ticket["tag"], ticket["sha"])


def checkout_head():
    return subprocess.check_output(["git", "rev-parse", "--verify", "HEAD"], text=True, timeout=10,
                                   env={k: os.environ[k] for k in ("PATH", "SystemRoot") if k in os.environ}).strip()


def available(api, tag):
    releases = api.get("/releases?per_page=100")
    require(not any(r["tag_name"].casefold() == tag.casefold() for r in releases), "version already released")


def trusted(api, request, context):
    action, main, run = context["action"], context["main"], context["run"]
    require(action in ("build", "publish") and re.fullmatch(SHA, main) and number(run), "bad context")
    sha, tag = request["sha"], request["tag"]
    require(re.fullmatch(SHA, sha) and re.fullmatch(TAG, tag, re.ASCII), "bad commit or tag")
    checkout_policy(api, sha)
    if action == "build":
        require(set(request) == {"sha", "tag"}, "invalid production inputs")
        available(api, tag)
        check_source(api, request, main)
        for path in ("scripts/package-macos.sh", "scripts/sign-desktop.mjs", "scripts/build-desktop.mjs",
                     "scripts/release-notes.mjs"):
            require(content(api, f"/contents/{path}?ref={sha}") == Path(path).read_bytes(),
                    "native packaging logic differs from main")
    else:
        check_source(api, request, main)
        require(re.fullmatch(SHA, request["main"]), "bad production main")
        if request["main"] != main:
            checkout_policy(api, request["main"])
        check_tag(api, request)
    package = parse(content(api, f"/contents/package.json?ref={sha}"))
    require("v" + package["version"] == tag, "wrong package version")
    return check_key(content(api, f"/contents/src-tauri/tauri.conf.json?ref={sha}"))


def check_tag(api, ticket):
    ref = api.get("/git/ref/tags/" + ticket["tag"])
    require(ref["ref"] == "refs/tags/" + ticket["tag"] and ref["object"]["type"] == "commit"
            and ref["object"]["sha"] == ticket["sha"], "expected exact lightweight tag")


def approval(context, payload):
    ticket = payload["ticket"]
    record = {**context, "tag": ticket["tag"], "sha": ticket["sha"], "request": digest(encode(payload))}
    record["signing"] = {"macOS": "release-adhoc", "Windows": "unsigned-publisher"}
    if context["action"] == "publish":
        record["signing"]["exception"] = ticket["tag"] if "-" not in ticket["tag"] else None
        record.update(manifest=ticket["manifest"], acceptance=digest(encode(payload["acceptance"])))
    return record


def deadline(context):
    require(120 < timestamp(context["expires"]) - time.time() <= 86400, "authorization expired or too close")


def authorize(api, context, payload, attempt):
    require(2 <= attempt <= 4 and (context["action"] == "build" or attempt == 2), "wrong authorization attempt")
    record = approval(context, payload)
    deadline(context)
    branch = api.get(APPROVAL)
    commit = branch["object"]["sha"]
    require(branch["ref"] == "refs/heads/desktop-authorizations" and branch["object"]["type"] == "commit"
            and re.fullmatch(SHA, commit), "invalid approval ref")
    head = api.get("/commits/" + commit)
    require(head["sha"] == commit and head["author"]["id"] == OWNER_ID and len(head["parents"]) <= 1,
            "unexpected approval author or merge")
    tree = head["commit"]["tree"]["sha"]
    require(re.fullmatch(SHA, tree), "bad approval tree ID")
    entries = api.get("/git/trees/" + tree)
    require(entries["sha"] == tree and entries["truncated"] is False, "incomplete approval tree")
    entry, = entries["tree"]
    require(entry["path"] == "approval.json" and entry["type"] == "blob" and
            entry["mode"] == "100644" and re.fullmatch(SHA, entry["sha"]), "invalid approval file")
    blob = api.get("/git/blobs/" + entry["sha"])
    require(blob["sha"] == entry["sha"] and blob["encoding"] == "base64", "wrong approval object")
    approved = base64.b64decode(blob["content"])
    require(encode(parse(approved)) == encode(record), "no matching independent authorization")
    check_branch(api, "desktop-authorizations", commit)
    deadline(context)
    return commit


def recheck(api, context, payload, attempt, planned, native=False):
    require(isinstance(planned, str) and re.fullmatch(SHA, planned), "missing planned approval")
    if context["action"] == "build":
        ticket = payload["ticket"]
        require(checkout_head() == (ticket["sha"] if native else context["main"]), "unexpected local source checkout")
        available(api, ticket["tag"])
    require(authorize(api, context, payload, attempt) == planned, "planned approval replaced")
    check_source(api, payload["ticket"], context["main"])
    check_branch(api, "desktop-authorizations", planned)
    deadline(context)
    return planned


def check_ticket(ticket):
    require(re.fullmatch(SHA, ticket["sha"]) and re.fullmatch(SHA, ticket["main"]) and
            re.fullmatch(SHA, ticket["approval"]) and
            re.fullmatch(TAG, ticket["tag"], re.ASCII), "invalid source or tag")
    require(set(ticket) == {"sha", "main", "tag", "run", "attempt", "approval", "bundle", "job",
                            "zip", "bytes", "manifest"}, "wrong ticket")
    for key in ("run", "attempt", "bundle", "job", "bytes"):
        number(ticket[key])
    require(2 <= ticket["attempt"] <= 4 and re.fullmatch(HEX, ticket["zip"]) and
            re.fullmatch(HEX, ticket["manifest"]), "bad ticket digest or attempt")


def evidence(payload):
    require(set(payload) == {"ticket", "acceptance", "resume", "window"}, "unknown release inputs")
    window = payload["window"]
    require(set(window) == {"latest", "tag", "proof"} and number(window["latest"]) and
            re.fullmatch(TAG, window["tag"], re.ASCII) and "-" not in window["tag"] and
            re.fullmatch(HEX, window["proof"]), "missing exclusive release window")
    ticket = payload["ticket"]
    check_ticket(ticket)
    review = payload["acceptance"]
    require(set(review) == {"round", "candidate", "manifest", "audit", "regression", "decision"} and
            review["candidate"] == ticket["sha"] and review["manifest"] == ticket["manifest"] and
            re.fullmatch(HEX, review["round"]) and re.fullmatch(HEX, review["decision"]), "wrong acceptance")
    for name, kind in (("audit", "integration"), ("regression", "real")):
        item = review[name]
        require(set(item) == {"candidate", "kind", "result", "actor", "proof", "unverified"} and
                item["candidate"] == ticket["sha"] and item["kind"] == kind and
                item["result"] == "pass" and type(item["unverified"]) is int and item["unverified"] == 0 and
                re.fullmatch(HEX, item["actor"]) and re.fullmatch(HEX, item["proof"]), "incomplete review")
    require(review["audit"]["actor"] != review["regression"]["actor"] and
            len({review["audit"]["proof"], review["regression"]["proof"], review["decision"], window["proof"]}) == 4,
            "non-independent review")
    resume = payload["resume"]
    if resume is not None:
        require(set(resume) == {"release", "assets"} and number(resume["release"]) and
                type(resume["assets"]) is dict and
                len(set(map(number, resume["assets"].values()))) == len(resume["assets"]), "bad recovery IDs")


def current():
    env = os.environ
    path = {"build": WORKFLOW, "publish": PROMOTE}[env["OPERATION"]]
    require(env["GITHUB_REPOSITORY"] == REPO and int(env["GITHUB_REPOSITORY_ID"]) == REPO_ID and
            env["GITHUB_EVENT_NAME"] == "workflow_dispatch" and env["GITHUB_REF"] == "refs/heads/main" and
            env["GITHUB_ACTOR"] == env["GITHUB_TRIGGERING_ACTOR"] == "someblue" and
            env["GITHUB_WORKFLOW_REF"] == f"{REPO}/{path}@refs/heads/main" and
            env["GITHUB_WORKFLOW_SHA"] == env["GITHUB_SHA"], "untrusted workflow")
    context = {"action": env["OPERATION"], "main": env["GITHUB_SHA"], "run": int(env["GITHUB_RUN_ID"]),
               "expires": env["EXPIRES"]}
    require(0 < timestamp(context["expires"]) - time.time() <= 86400, "invalid UTC expiry")
    if context["action"] == "build":
        payload = {"ticket": {"sha": env["SOURCE_SHA"], "tag": env["RELEASE_TAG"]}}
    else:
        payload = parse(env["REQUEST"])
        evidence(payload)
    return context, payload, int(env["GITHUB_RUN_ATTEMPT"])
