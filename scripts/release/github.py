"""Small GitHub.com transport. No retries, proxy, ambient credentials or automatic redirects."""

import http.client
import json
import os
import ssl
from urllib.parse import urlsplit

REPO = "someblue/weibo-im"
REPO_ID = 1356000418
API = f"https://api.github.com/repos/{REPO}"
DOWNLOAD = f"https://github.com/{REPO}/releases"
LIMIT = 512 * 1024**2


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def unique(pairs):
    value = dict(pairs)
    require(len(value) == len(pairs), "duplicate JSON field")
    return value


def parse(raw):
    return json.loads(raw, object_pairs_hook=unique)


def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode()


def request(url, limit, method="GET", body=None, binary=False, auth=False, next_url=None):
    target = urlsplit(url)
    require(target.scheme == "https" and target.netloc == target.hostname and not target.fragment,
            "unsafe destination")
    asset = binary and method == "GET" and "/actions/artifacts/" not in target.path
    headers = {"User-Agent": "weibo-im-release",
               "Accept": "application/octet-stream" if asset else "application/vnd.github+json"}
    if auth:
        require(target.hostname in ("api.github.com", "uploads.github.com"), "credential scope")
        headers["Authorization"] = "Bearer " + os.environ["GH_TOKEN"]
        headers["X-GitHub-Api-Version"] = "2022-11-28"
    if body is not None:
        headers["Content-Type"] = "application/octet-stream" if binary else "application/json"
    conn = http.client.HTTPSConnection(target.hostname, timeout=120, context=ssl.create_default_context())
    try:
        conn.request(method, target.path + ("?" + target.query if target.query else ""), body, headers)
        response = conn.getresponse()
        if response.status == 302 and method == "GET" and binary:
            location = response.getheader("Location", "")
            if next_url:
                require(location == next_url, "wrong latest redirect")
                return request(next_url, limit, binary=True)
            host = urlsplit(location).hostname or ""
            if target.hostname == "api.github.com" and "/actions/artifacts/" in target.path:
                require(host.endswith((".blob.core.windows.net", ".actions.githubusercontent.com")),
                        "unexpected artifact host")
            else:
                require(host == "release-assets.githubusercontent.com", "unexpected asset host")
            return request(location, limit)
        require(not next_url and response.status == (201 if method == "POST" else 200),
                f"unexpected GitHub status {response.status}")
        require("rel=\"next\"" not in response.getheader("Link", ""), "truncated list")
        data = response.read(limit + 1)
        require(0 < len(data) <= limit, "invalid response size")
        return data
    finally:
        conn.close()


class GitHub:
    def get(self, path):
        return parse(request(API + path, 8 * 1024**2, auth=True))

    def archive(self, artifact):
        return request(f"{API}/actions/artifacts/{artifact}/zip", LIMIT, binary=True, auth=True)

    def asset(self, asset, size):
        return request(f"{API}/releases/assets/{asset}", size, binary=True, auth=True)

    def public(self, tag, name, size, latest=False):
        url = f"{DOWNLOAD}/download/{tag}/{name}"
        if latest:
            return request(f"{DOWNLOAD}/latest/download/{name}", size, binary=True, next_url=url)
        return request(url, size, binary=True)


class Publisher(GitHub):
    def create(self, data):
        return parse(request(API + "/releases", 1024**2, "POST", encode(data), auth=True))

    def upload(self, release, name, data):
        url = f"https://uploads.github.com/repos/{REPO}/releases/{release}/assets?name={name}"
        return parse(request(url, 1024**2, "POST", data, binary=True, auth=True))

    def publish(self, release, prerelease, name):
        data = {"name": name, "draft": False, "prerelease": prerelease, "make_latest": str(not prerelease).lower()}
        return parse(request(f"{API}/releases/{release}", 1024**2, "PATCH", encode(data), auth=True))
