"""Only the repository owner's exact preflight run can consume an independent approval."""

import base64
import hashlib
import os
import re
import subprocess
import sys
import time
from pathlib import Path

from candidate import HEX, OWNER_ID, TAG, WORKFLOW, check_key, digest, number, timestamp
from github import REPO, REPO_ID, encode, parse, require

PROMOTE = ".github/workflows/promote.yml"
APPROVAL = "/git/ref/heads/desktop-authorizations"
SHA = r"[a-f0-9]{40}"
LEGACY_TAG = "v0.4.4"
LEGACY_POLICY = "v0.4.4-mac-arm64-v2"
SCOPED_POLICY = "local-mac-arm64-scoped"


def scoped_policy(tag, policy):
    # check_ticket validated the tag. Candidates use their target release version.
    version = tuple(map(int, tag[1:].partition("-")[0].split(".")))
    return (version >= (0, 4, 4) and policy == SCOPED_POLICY or
            tag == LEGACY_TAG and policy == LEGACY_POLICY)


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
    require(context["action"] == "publish", "only publication requires approval")
    evidence(payload)
    ticket = payload["ticket"]
    record = {**context, "tag": ticket["tag"], "sha": ticket["sha"], "request": digest(encode(payload))}
    record["signing"] = {"macOS": "release-adhoc", "Windows": "unsigned-publisher"}
    record["signing"]["exception"] = ticket["tag"] if "-" not in ticket["tag"] else None
    record.update(manifest=ticket["manifest"], acceptance=digest(encode(payload["acceptance"])))
    return record


def deadline(context):
    require(120 < timestamp(context["expires"]) - time.time() <= 86400, "deadline expired or too close")


def authorize(api, context, payload, attempt):
    require(attempt == 2, "wrong authorization attempt")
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


def recheck_build(api, context, payload, attempt, native=False):
    require(context["action"] == "build" and 1 <= attempt <= 3, "invalid production attempt")
    ticket = payload["ticket"]
    require(checkout_head() == (ticket["sha"] if native else context["main"]), "unexpected local source checkout")
    available(api, ticket["tag"])
    check_source(api, ticket, context["main"])
    deadline(context)


def recheck(api, context, payload, attempt, planned):
    require(isinstance(planned, str) and re.fullmatch(SHA, planned), "missing planned approval")
    require(authorize(api, context, payload, attempt) == planned, "planned approval replaced")
    check_source(api, payload["ticket"], context["main"])
    check_branch(api, "desktop-authorizations", planned)
    deadline(context)
    return planned


def check_ticket(ticket):
    require(re.fullmatch(SHA, ticket["sha"]) and re.fullmatch(SHA, ticket["main"]) and
            re.fullmatch(TAG, ticket["tag"], re.ASCII), "invalid source or tag")
    require(set(ticket) == {"sha", "main", "tag", "run", "attempt", "bundle", "job",
                            "zip", "bytes", "manifest"}, "wrong ticket")
    for key in ("run", "attempt", "bundle", "job", "bytes"):
        number(ticket[key])
    require(1 <= ticket["attempt"] <= 3 and re.fullmatch(HEX, ticket["zip"]) and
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
    fields = {"candidate", "kind", "result", "actor", "proof", "unverified"}
    for name, kind in (("audit", "integration"), ("regression", "real")):
        item = review[name]
        scoped = name == "regression" and (ticket["tag"] == LEGACY_TAG or item.get("result") == "scoped")
        require(set(item) == (fields | {"scope"} if scoped else fields) and
                item["candidate"] == ticket["sha"] and item["kind"] == kind and
                re.fullmatch(HEX, item["actor"]) and re.fullmatch(HEX, item["proof"]), "incomplete review")
        if scoped:
            scope = item["scope"]
            require(item["result"] == "scoped" and number(item["unverified"]) and isinstance(scope, dict) and
                    set(scope) == {"policy", "applicableUnverified", "decision", "risk", "plan"} and
                    scoped_policy(ticket["tag"], scope["policy"]) and
                    type(scope["applicableUnverified"]) is int and
                    scope["applicableUnverified"] == 0, "wrong regression scope")
            pins = [scope[k] for k in ("decision", "risk", "plan")]
            used = {review["round"], ticket["manifest"], ticket["zip"], review["decision"], window["proof"],
                    review["audit"]["proof"], item["proof"], review["audit"]["actor"], item["actor"]}
            require(all(isinstance(p, str) and re.fullmatch(HEX, p) for p in pins) and len(set(pins)) == 3 and
                    not used.intersection(pins) and "0"*64 not in used.union(pins), "invalid scope digests")
        else:
            require(item["result"] == "pass" and type(item["unverified"]) is int and item["unverified"] == 0,
                    "incomplete review")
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


def scoped_handoff(payload, env):
    """Local read-only check in an independently reviewed checkout, never called by Actions."""
    evidence(payload)
    ticket, review = payload["ticket"], payload["acceptance"]
    directory = Path(env["IM_QA_REVIEW_DIR"])
    require(review["regression"]["result"] == "scoped" and directory.is_absolute() and directory.is_dir(),
            "missing scoped QA round")
    deadline({"expires": env["EXPIRES"]})
    qa = review["regression"]
    scope = qa["scope"]

    def original(key, pin=None):
        path = Path(env[key])
        require(path.is_absolute() and not path.is_symlink() and path.is_file() and path.stat().st_nlink == 1 and
                0 < path.stat().st_size <= 512 * 1024, "missing original")
        raw = path.read_bytes()
        require(pin is None or digest(raw) == pin, "original digest mismatch")
        return raw

    expected = original("EXPECTED_REVIEW", env["EXPECTED_REVIEW_SHA256"])
    fragment = {k: review[k] for k in ("candidate", "round", "manifest", "regression")}
    require(encode(parse(expected)) == encode(fragment) and review["candidate"] == env["CANDIDATE"] and
            review["round"] == env["ROUND"] and qa["actor"] == env["ACTOR"] and
            review["manifest"] == env["MANIFEST_SHA256"], "wrong independent review")
    require(encode(parse(original("IM_QA_TICKET"))) == encode(ticket), "wrong original ticket")
    manifest = parse(original("IM_QA_MANIFEST", ticket["manifest"]))
    require(encode(manifest["source"]) == encode({k: ticket[k] for k in
            ("sha", "tag", "run", "attempt", "main")}), "wrong frozen source")
    plan = parse(original("IM_QA_SCOPE_044", env["IM_QA_SCOPE_044_SHA256"]))
    checks = parse(original("IM_QA_CHECKS_044", env["IM_QA_CHECKS_044_SHA256"]))
    require(scope["plan"] == env["IM_QA_SCOPE_044_SHA256"] == checks["plan"] and
            all(plan[k] == scope[k] for k in ("policy", "decision", "risk")) and
            all(plan[k] == review[k] for k in ("candidate", "round", "manifest")) and
            plan["tag"] == ticket["tag"] and plan["actor"] == qa["actor"] and
            plan["scope"]["full"] is True and timestamp(env["EXPIRES"]) <= timestamp(plan["until"]),
            "wrong or expiring scope plan")
    for key in ("decision", "risk"):
        original("IM_QA_" + key.upper() + "_044", scope[key])
    # The QA verifier regenerates the complete action list, dispositions and independent checks.
    affected = {card for card, disposition, _ in plan["actions"] if disposition != "required"}
    require(len(affected) == qa["unverified"], "wrong affected card count")

    # Pass only the read-only inputs. Require both a fresh scoped review and its original sources.
    inputs = {key: env[key] for key in ("PATH", "IM_QA_REVIEW_DIR", "IM_QA_TICKET", "IM_QA_MANIFEST",
              "IM_QA_SCOPE_044", "IM_QA_SCOPE_044_SHA256", "IM_QA_DECISION_044", "IM_QA_RISK_044",
              "IM_QA_CHECKS_044", "IM_QA_CHECKS_044_SHA256")}
    inputs.update(GIT_NO_LAZY_FETCH="1", GIT_NO_REPLACE_OBJECTS="1", GIT_TERMINAL_PROMPT="0",
                  GIT_OPTIONAL_LOCKS="0")
    options = dict(cwd=Path(__file__).resolve().parents[2], env=inputs, timeout=120,
                   stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    result = subprocess.run(["node", "scripts/qa/run.mjs", "review", env["IM_QA_REVIEW_DIR"],
                             env["ROUND"], env["ACTOR"], "--verified"], **options)
    require(result.returncode == 5 and encode(parse(result.stdout)) == encode(fragment),
            "missing, failed or changed scoped review")
    verify = """
        import { readFileSync } from 'node:fs';
        import { verifiedSources } from './scripts/qa/evidence.mjs';
        const raw = readFileSync(0), expected = JSON.parse(raw);
        if (![undefined, 2].some(n => raw.equals(Buffer.from(JSON.stringify(expected, null, n) + '\\n'))))
          process.exit(1);
        const {candidate, round, manifest, regression: r} = expected;
        const sources = verifiedSources(candidate, round, r.actor, r.proof, r.result, r.unverified, manifest, expected);
        if (!Array.isArray(sources) || !sources.length) process.exit(1);
        process.stdout.write("verified");
    """
    result = subprocess.run(["node", "--input-type=module", "-e", verify], input=expected, **options)
    require(result.returncode == 0 and result.stdout == b"verified", "missing original QA sources")
    deadline({"expires": env["EXPIRES"]})
    return {"request": digest(encode(payload)), "acceptance": digest(encode(review))}


if __name__ == "__main__":
    try:
        require(sys.argv[1:] == ["check-scope"] and "GITHUB_ACTIONS" not in os.environ, "local scope check only")
        comparison = scoped_handoff(parse(sys.stdin.buffer.read()), os.environ)
    except (ValueError, TypeError, KeyError, OSError, subprocess.SubprocessError):
        raise SystemExit("scoped review unavailable or inconsistent") from None
    print(encode(comparison).decode().strip())
