"""Entrypoints for the trusted workflow. Only publication requires a proposal."""

import os
import sys
from pathlib import Path

from candidate import BUNDLE, check_key, digest, freeze, inventory, number, verify
from control import approval, authorize, check_ticket, checkout_policy, content, current, deadline, recheck_build, trusted
from github import GitHub, Publisher, encode, parse, require
from publish import preflight_window, promote
from sign import inspect_inputs, prepare, sign, start_producer


def plan(api, context, payload, attempt, adhoc):
    require(attempt in (1, 2), "cannot replace the original plan on retry")
    ticket = payload["ticket"]
    key = trusted(api, ticket, context)
    if context["action"] == "build":
        require(attempt == 1, "cannot rerun build plan")
        deadline(context)
        return None
    preflight_window(api, payload)
    verify(api, ticket, key, adhoc)
    if attempt == 1:
        print("Proposed approval.json (not authorization):")
        print(encode(approval(context, payload)).decode())
        return None
    approved = authorize(api, context, payload, attempt)
    print("Approval commit", approved)
    return approved


def inspect(api, ticket):
    check_ticket(ticket)
    for sha in {ticket["main"], ticket["sha"]}:
        checkout_policy(api, sha)
    key = check_key(content(api, f"/contents/src-tauri/tauri.conf.json?ref={ticket['sha']}"))
    body, assets, items = verify(api, ticket, key, None)
    print("Candidate only. No tag or authorization check.")
    print(encode({"ticket": ticket, "artifacts": items,
                  "assets": {k: digest(v) for k, v in assets.items()}, "notes": digest(body.encode())}).decode())


def main(command):
    api = GitHub()
    if command == "inspect":
        return inspect(api, parse(sys.stdin.read()))
    context, payload, attempt = current()
    ticket = payload["ticket"]
    adhoc = os.environ.get("ADHOC_RELEASE_TAG", "")
    if context["action"] == "build" and command in ("plan", "before-signing", "sign"):
        require(os.environ.get("APPLE_CONFIGURED") == "false", "unexpected Apple signing credentials")
    if command == "plan":
        approved = plan(api, context, payload, attempt, adhoc)
        if context["action"] == "build" or approved:
            with open(os.environ["GITHUB_OUTPUT"], "a") as output:
                if approved:
                    print("approval=" + approved, file=output)
                print("ready=yes", file=output)
        return
    if command == "publish":
        require(context["action"] == "publish", "not the publishing workflow")
        try:
            promote(Publisher(), context, payload, attempt, adhoc, os.environ.get("PLANNED_APPROVAL"))
        except Exception:
            print("::error::Promotion incomplete. Stop writes and inspect tag, draft, public assets and latest.")
            raise
        return
    require(context["action"] == "build", "not the production workflow")
    native = command in ("producer", "before-upload")
    recheck_build(api, context, payload, attempt, native=native)
    run = context["run"]
    source = dict(ticket, main=context["main"], run=run, attempt=attempt)
    if native:
        job_id = start_producer(api, source, os.environ["TARGET"])
        if command == "before-upload":
            require(str(job_id) == os.environ["PRODUCER_JOB"], "producer changed before upload")
        recheck_build(api, context, payload, attempt, native=True)
        if command == "before-upload":
            return
        with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as output:
            print("PRODUCER_JOB=" + str(job_id), file=output)
        return
    if command in ("inspect-inputs", "before-signing", "sign"):
        folder = Path(os.environ["RUNNER_TEMP"]) / "payloads"
        if command != "sign":
            prepared = inspect_inputs(api, source) if command == "inspect-inputs" else prepare(api, source, folder)
            recheck_build(api, context, payload, attempt)
            with open(os.environ["GITHUB_OUTPUT"], "a") as output:
                print("inputs=" + prepared, file=output)
        else:
            result = sign(api, context, payload, source, folder)
            with open(os.environ["GITHUB_OUTPUT"], "a") as output:
                print("signed=" + encode(result).decode().strip(), file=output)
        return
    folder = Path("dist/candidate")
    if command == "freeze":
        key = trusted(api, ticket, context)
        raw = freeze(api, source, key, parse(os.environ["SIGNED"]))
        folder.mkdir(parents=True)
        for name, data in raw.items():
            (folder / name).write_bytes(data)
        frozen = parse(raw["manifest.json"])["packages"]
        require(inventory(api, source, False) == {k: v["artifact"] for k, v in frozen.items()},
                "inventory changed during freeze")
        recheck_build(api, context, payload, attempt)
        return
    require(command == "receipt", "unknown command")
    jobs = api.get(f"/actions/runs/{run}/attempts/{attempt}/jobs?per_page=100")
    job, = [j for j in jobs["jobs"] if j["name"] == "Freeze"]
    item = api.get("/actions/artifacts/" + str(number(int(os.environ["BUNDLE_ID"]))))
    require(item["name"] == BUNDLE and item["workflow_run"]["id"] == run and
            item["digest"] == "sha256:" + os.environ["BUNDLE_DIGEST"], "bad upload receipt")
    ticket = dict(source, job=number(job["id"]), bundle=item["id"], zip=item["digest"][7:],
                  bytes=item["size_in_bytes"], manifest=digest((folder / "manifest.json").read_bytes()))
    check_ticket(ticket)
    print("Candidate ticket.json (require completed successful run):")
    print(encode(ticket).decode())


if __name__ == "__main__":
    main(sys.argv[1])
