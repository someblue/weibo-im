export interface GroupMember {
  id: string;
  name: string;
  avatar?: string;
  qp?: string;
  jp?: string;
}

interface Hit {
  rank: number;
  positions: number[];
  field: "name" | "qp" | "jp";
}

function match(value: string, query: string, field: Hit["field"]): Hit | undefined {
  const lower = value.toLowerCase();
  const start = lower.indexOf(query);
  const positions: number[] = [];
  let cursor = Math.max(0, start);
  for (const letter of query) {
    const index = lower.indexOf(letter, cursor);
    if (index < 0) return;
    positions.push(index);
    cursor = index + letter.length;
  }
  // Within a tier prefer direct nickname hits, otherwise retain roster order.
  const tier = start === 0 ? 0 : start > 0 ? 1 : 2;
  return { rank: tier * 2 + Number(field !== "name"), positions, field };
}

export function searchMembers(members: GroupMember[], keyword: string) {
  const query = keyword.toLowerCase();
  const results = new Map<string, { member: GroupMember; hit: Hit }>();
  for (const member of members) {
    for (const field of ["name", "qp", "jp"] as const) {
      const value = member[field];
      if (!value) continue;
      const hit = match(value, query, field);
      if (hit && hit.rank < (results.get(member.id)?.hit.rank ?? Infinity)) {
        results.set(member.id, { member, hit });
      }
      if (hit?.rank === 0) break;
    }
  }
  return Array.from(results.values()).sort((a, b) => a.hit.rank - b.hit.rank);
}

/** Show initials in the full spelling when available, without changing the winning rank. */
export function pinyinLabel(member: GroupMember, hit: Hit) {
  if (hit.field === "jp" && member.qp && member.jp) {
    const initials = match(member.qp, member.jp.toLowerCase(), "qp");
    if (initials) return { value: member.qp, positions: hit.positions.map(i => initials.positions[i]) };
  }
  return { value: member[hit.field] ?? "", positions: hit.positions };
}

export interface MentionQuery { before: string; keyword: string; after: string }

// Anchor both sides so a pre-existing sentence never becomes part of the search.
export function updateQuery(previous: MentionQuery | null, left: string, right: string, inserted: string | null) {
  if (inserted?.startsWith("@") && left.endsWith(inserted)) {
    const before = left.slice(0, -inserted.length);
    if (/[a-z0-9._%+-]$/i.test(before) || /(?:\w+:\/\/|www\.)\S*$/i.test(before)) return null;
    previous = { before, keyword: "", after: right };
  }
  if (!previous || !left.startsWith(previous.before + "@") || right !== previous.after) return null;
  const keyword = left.slice(previous.before.length + 1);
  return /[\s@]/.test(keyword) ? null : { ...previous, keyword };
}

export function mentionEdit(query: MentionQuery, name: string) {
  const reuse = query.after.startsWith(" ");
  const text = "@" + name + " ";
  return {
    text,
    replace: "@" + query.keyword + (reuse ? " " : ""),
    backspace: { left: query.before + text, beforeCaret: text.length, remove: reuse ? text.slice(0, -1) : text },
  };
}

export function isComposing(active: boolean, event: { isComposing: boolean; keyCode: number }) {
  return active || event.isComposing || event.keyCode === 229;
}
