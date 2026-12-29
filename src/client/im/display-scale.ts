export const displaySizes = [
  { label: "小号", percent: 90 },
  { label: "标准", percent: 100 },
  { label: "大号", percent: 115 },
  { label: "特大", percent: 140 },
] as const;
export type DisplayScale = typeof displaySizes[number]["percent"];

const key = "weibo-im.display-scale";

export function readScale(): DisplayScale {
  try {
    const saved = localStorage.getItem(key);
    return displaySizes.find(size => String(size.percent) === saved)?.percent ?? 100;
  } catch {
    return 100;
  }
}

export function saveScale(scale: DisplayScale) {
  try {
    localStorage.setItem(key, String(scale));
    return true;
  } catch {
    return false;
  }
}

// Take both snapshots before changing rem, then reposition against the new geometry.
type Capture = () => (() => void) | undefined;
const readers = new Set<Capture>();

export function watchScale(capture: Capture) {
  readers.add(capture);
  return () => { readers.delete(capture); };
}

export function applyScale(scale: DisplayScale) {
  const restore = Array.from(readers, capture => capture());
  document.documentElement.style.fontSize = scale + "%";
  for (const adjust of restore) adjust?.();
}
