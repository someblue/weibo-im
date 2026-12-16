/**
 * Client-side persistence for the group "影分身" feature.
 *
 * Both the clone registry and each clone's reading position live in localStorage, keyed by the
 * Weibo account so switching accounts never leaks another account's clones (same pattern as
 * `desktop-group-reminder`). The store is per-device and survives app restarts.
 */

export interface CloneReadingPosition {
  /** Message id parked at the top of the viewport when the position was captured. */
  topId: string;
  /** Pixel offset of that message's top edge relative to the scroll container's top (≤ 0). */
  offset: number;
}

function groupsKey(accountId: string) {
  return "weibo-im:group-shadow:" + JSON.stringify([accountId]);
}

function positionKey(accountId: string, groupId: string) {
  return "weibo-im:group-shadow-position:" + JSON.stringify([accountId, groupId]);
}

export function readShadowGroups(accountId: string): string[] {
  try {
    const raw = localStorage.getItem(groupsKey(accountId));
    if (!raw) return [];
    const value = JSON.parse(raw);
    if (Array.isArray(value) && value.every((item: unknown) => typeof item === "string")) {
      return value as string[];
    }
  } catch { /* Storage can be unavailable in a non-desktop session. */ }
  return [];
}

export function writeShadowGroups(accountId: string, groupIds: string[]) {
  try {
    localStorage.setItem(groupsKey(accountId), JSON.stringify(groupIds));
  } catch { /* Storage can be unavailable in a non-desktop session. */ }
}

export function readShadowPosition(accountId: string, groupId: string): CloneReadingPosition | null {
  try {
    const raw = localStorage.getItem(positionKey(accountId, groupId));
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (value && typeof value.topId === "string" && typeof value.offset === "number") {
      return value as CloneReadingPosition;
    }
  } catch { /* Storage can be unavailable in a non-desktop session. */ }
  return null;
}

export function writeShadowPosition(accountId: string, groupId: string, position: CloneReadingPosition) {
  try {
    localStorage.setItem(positionKey(accountId, groupId), JSON.stringify(position));
  } catch { /* Storage can be unavailable in a non-desktop session. */ }
}

export function clearShadowPosition(accountId: string, groupId: string) {
  try {
    localStorage.removeItem(positionKey(accountId, groupId));
  } catch { /* Storage can be unavailable in a non-desktop session. */ }
}
