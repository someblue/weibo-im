"""Upload-only promotion. No path here accepts an asset replacement or changes a tag."""

import re

from candidate import TAG, WORKFLOW_ID, digest, inventory, number, verify
from control import check_tag, deadline, evidence, recheck, trusted
from github import DOWNLOAD, encode, require


def bot(user):
    require(user["id"] == 41898282 and user["login"] == "github-actions[bot]", "foreign release or asset")


def lookup(api, tag):
    releases = api.get("/releases?per_page=100")
    matches = [r for r in releases if r["tag_name"].casefold() == tag.casefold()]
    require(len(matches) <= 1, "duplicate release")
    return matches[0] if matches else None


def metadata(release, expected, release_id, draft):
    bot(release["author"])
    require(release["id"] == release_id and release["draft"] is draft and
            all(release[k] == v for k, v in expected.items()), "unexpected release metadata")


def asset_ids(api, release_id, tag, assets, draft):
    result = {}
    for item in api.get(f"/releases/{release_id}/assets?per_page=100"):
        name = item["name"]
        bot(item["uploader"])
        require(name in assets and name not in result and item["state"] == "uploaded" and
                item["size"] == len(assets[name]) and item["digest"] == "sha256:" + digest(assets[name]),
                "unexpected, duplicate or altered asset")
        if not draft:
            require(item["browser_download_url"] == f"{DOWNLOAD}/download/{tag}/{name}", "wrong asset URL")
        result[name] = number(item["id"])
    require(len(set(result.values())) == len(result), "duplicate asset ID")
    return result


def readback(api, release_id, expected, assets, ids, draft):
    tag = expected["tag_name"]
    require(set(ids) == set(assets) and len(ids) == 8, "not exactly eight assets")
    metadata(api.get(f"/releases/{release_id}"), expected, release_id, draft)
    require(asset_ids(api, release_id, tag, assets, draft) == ids, "asset IDs changed")
    for name, data in assets.items():
        raw = api.asset(ids[name], len(data)) if draft else api.public(tag, name, len(data))
        require(raw == data, "read-back bytes differ")
    metadata(lookup(api, tag), expected, release_id, draft)
    require(asset_ids(api, release_id, tag, assets, draft) == ids, "asset set changed during download")


def stable_version(tag):
    require(re.fullmatch(TAG, tag, re.ASCII) and "-" not in tag, "unexpected stable version")
    return tuple(map(int, tag[1:].split(".")))


def check_latest(api, tag, current=None):
    latest = api.get("/releases/latest")
    require(latest["draft"] is False and latest["prerelease"] is False, "invalid latest release")
    if current:
        require(latest["id"] == current and latest["tag_name"] == tag, "wrong latest release")
    elif "-" not in tag:
        require(stable_version(latest["tag_name"]) < stable_version(tag), "refuse latest rollback")
    return latest["id"]


def no_legacy_runs(api):
    # The old tag workflow shares this ID but did not participate in our concurrency group.
    for state in ("queued", "in_progress", "waiting", "pending", "requested"):
        runs = api.get(f"/actions/workflows/{WORKFLOW_ID}/runs?status={state}&per_page=1")
        require(runs["total_count"] == 0 and runs["workflow_runs"] == [], "another release run exists")


def preflight_window(api, payload):
    no_legacy_runs(api)
    latest = api.get("/releases/latest")
    window = payload["window"]
    require(latest["draft"] is False and latest["prerelease"] is False and
            latest["id"] == window["latest"] and latest["tag_name"] == window["tag"], "latest changed")


def promote(api, context, payload, attempt, adhoc, planned):
    require(context["action"] == "publish" and isinstance(adhoc, str), "missing publishing policy")
    evidence(payload)
    ticket, resume = payload["ticket"], payload["resume"]
    tag = ticket["tag"]
    preflight_window(api, payload)
    key = trusted(api, ticket, context)
    authorization = recheck(api, context, payload, attempt, planned)
    print("Approval commit", authorization)
    body, assets, items = verify(api, ticket, key, adhoc)
    expected = {"tag_name": tag, "name": "Weibo IM " + tag[1:], "body": body, "prerelease": "-" in tag}

    draft = dict(expected, name=expected["name"] + " / " + ticket["manifest"])

    def live_policy():
        require("-" in tag or adhoc == tag, "stable ad-hoc exception missing")
        recheck(api, context, payload, attempt, authorization)
        check_tag(api, ticket)
        deadline(context)

    def guard():
        require(inventory(api, ticket, True) == items, "candidate inventory changed")
        preflight_window(api, payload)
        live_policy()

    found = lookup(api, tag)
    if resume is None:
        require(found is None, "existing release needs explicit recovery")
        previous = check_latest(api, tag)
        guard()
        found = api.create(dict(draft, draft=True, target_commitish=ticket["sha"]))
        ids = {}
        release_id = number(found["id"])
        metadata(found, draft, release_id, True)
        live_policy()
    else:
        ids, release_id = resume["assets"].copy(), resume["release"]
        require(found is not None, "missing recovery release")
        metadata(found, draft if found["draft"] else expected, release_id, found["draft"])
        require(asset_ids(api, release_id, tag, assets, found["draft"]) == ids, "wrong recovery snapshot")
        if found["draft"]:
            previous = check_latest(api, tag)
            for name, asset_id in ids.items():
                require(api.asset(asset_id, len(assets[name])) == assets[name], "wrong partial draft bytes")

    def receipt():
        print(encode({"release": release_id, "assets": ids}).decode().strip(), flush=True)

    receipt()
    if found["draft"]:
        for name, data in assets.items():
            if name in ids:
                continue
            metadata(api.get(f"/releases/{release_id}"), draft, release_id, True)
            require(asset_ids(api, release_id, tag, assets, True) == ids, "draft changed")
            guard()
            item = api.upload(release_id, name, data)
            require(item["name"] == name, "upload name changed")
            ids[name] = number(item["id"])
            receipt()
            live_policy()
        readback(api, release_id, draft, assets, ids, True)
        require(check_latest(api, tag) == previous, "latest changed during upload")
        metadata(api.get(f"/releases/{release_id}"), draft, release_id, True)
        require(asset_ids(api, release_id, tag, assets, True) == ids, "last-minute draft change")
        print("Preparing verified draft", release_id, "check actual state on any interruption", flush=True)
        guard()
        metadata(api.publish(release_id, expected["prerelease"], expected["name"]), expected, release_id, False)
        live_policy()
        if expected["prerelease"]:
            require(check_latest(api, tag) == previous, "prerelease changed latest")
    readback(api, release_id, expected, assets, ids, False)
    check_tag(api, ticket)
    if not expected["prerelease"]:
        check_latest(api, tag, release_id)
        feed = assets["latest.json"]
        require(api.public(tag, "latest.json", len(feed), latest=True) == feed, "stale public update feed")
    if expected["prerelease"]:
        preflight_window(api, payload)
    else:
        no_legacy_runs(api)
        check_latest(api, tag, release_id)
    live_policy()
    print("Verified public release", release_id, "manifest", ticket["manifest"])
