import catalog from "./weibo-emotions.json";

// Public phrase/icon pairs from WebIM's /webim/emotions.json (2026-11-30).
// The first matching phrase wins in the official client, including for duplicated aliases.
const paths: Readonly<Record<string, string>> = catalog;
const origin = "https://face.t.sinajs.cn";
const standardDirectory = "/t4/appstyle/expression/ext/normal/";

function iconUrl(path: string): string {
  return origin + (path.startsWith("/") ? path : standardDirectory + path);
}

export function getWeiboEmotionUrl(name: string): string | undefined {
  return Object.hasOwn(paths, name) ? iconUrl(paths[name]) : undefined;
}

const iconUrls = new Set(Object.values(paths).map(iconUrl));

export function isWeiboEmotionUrl(url: string): boolean {
  return iconUrls.has(url);
}
