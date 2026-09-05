export function desktopOrigin(): string | null {
  return process.env.WEIBO_DESKTOP_TOKEN ? `http://127.0.0.1:${process.env.PORT || "43183"}` : null;
}
