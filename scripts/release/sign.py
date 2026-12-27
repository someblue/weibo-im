"""The isolated signer checks four native inputs before the secret-bearing step starts."""

import os
import subprocess
from pathlib import Path

from candidate import BUNDLE, TARGETS, collect, digest, history, inventory, job_window, number, update_name
from control import recheck
from github import encode, parse, require


def start_producer(api, source, target):
    name = TARGETS[target][3]
    history(api, source, name)
    data = api.get(f"/actions/runs/{source['run']}/artifacts?per_page=100")
    require(data["total_count"] == len(data["artifacts"]) and
            not any(a["name"] in (BUNDLE, target) for a in data["artifacts"]), "production already uploaded")
    job = job_window(api, source, name, source["attempt"])
    require(job["status"] == "in_progress", "wrong production job")
    return number(job["id"])


def prepare(api, source, folder):
    history(api, source, None)
    items = inventory(api, source, False)
    assets, records, _, _ = collect(api, source, items)
    folder.mkdir(mode=0o700)
    for _, _, suffix, _ in TARGETS.values():
        name = update_name(suffix)
        (folder / name).write_bytes(assets[name])
    (folder / "records.json").write_bytes(encode(records))


def sign(api, context, payload, source, folder):
    history(api, source, None)
    require(os.environ.get("TAURI_SIGNING_PRIVATE_KEY"), "missing updater signing key")
    job = job_window(api, source, "Sign updates", source["attempt"])
    require(job["status"] == "in_progress", "signer not active")
    records = parse((folder / "records.json").read_bytes())
    items = {name: record["artifact"] for name, record in records.items()}
    cli = folder.parent / "signer/node_modules/@tauri-apps/cli/tauri.js"
    env = {k: os.environ[k] for k in ("PATH", "TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD")}
    signatures = {}
    for target, (platform, _, suffix, _) in TARGETS.items():
        name = update_name(suffix)
        data = (folder / name).read_bytes()
        require(records[target]["files"][name] == {"bytes": len(data), "sha256": digest(data)} and
                inventory(api, source, False) == items, "signing input changed")
        recheck(api, context, payload, source["attempt"], source["approval"])
        subprocess.run(["node", str(cli), "signer", "sign", name], env=env, cwd=folder, check=True,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
        signatures[platform] = (folder / (name + ".sig")).read_text("ascii").strip()
    recheck(api, context, payload, source["attempt"], source["approval"])
    return {"job": number(job["id"]), "inputs": digest(encode(records)), "signatures": signatures}
