import type { Favorite } from "@/server/backup/favorites";

// A single literal phrase, including any spaces between words. Keep the
// expression stateless so filtering and highlighting can reuse it across rows.
export function favoritePattern(query: string) {
  const phrase = query.trim();
  return phrase ? new RegExp("(" + phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "iu") : null;
}

export function matchesFavorite(item: Favorite, pattern: RegExp | null) {
  return (
    !pattern ||
    [item.sender, item.name, ...("kind" in item ? [item.text, item.filename, item.summary] : [])].some(
      (value) => value && pattern.test(value),
    )
  );
}
