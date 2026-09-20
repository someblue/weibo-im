/**
 * Inline emoticons encoded by the Weibo IM API.
 *
 * With `convert_emoji=1`, the upstream body still contains tokens such as
 * `[/ee809b.png]`. The official web IM turns every token matching this shape into an image from
 * the expression CDN, keeping the surrounding text in the same paragraph.
 */

const WEIBO_EMOTICON_BASE_URL =
  "https://img.t.sinajs.cn/t4/appstyle/expression/emimage/";

const WEIBO_EMOTICON_PATTERN = /\[\/([0-9a-z]+\.png)\]/gi;

export type MessageTextRun =
  | { kind: "text"; text: string }
  | { kind: "emoticon"; marker: string; url: string };

/** Splits a body into text and official Weibo emoticon runs without discarding any source text. */
export function parseWeiboEmoticons(text: string): MessageTextRun[] {
  const runs: MessageTextRun[] = [];
  let textStart = 0;

  for (const match of text.matchAll(WEIBO_EMOTICON_PATTERN)) {
    const markerStart = match.index;
    if (markerStart > textStart) {
      runs.push({ kind: "text", text: text.slice(textStart, markerStart) });
    }

    runs.push({
      kind: "emoticon",
      marker: match[0],
      url: WEIBO_EMOTICON_BASE_URL + match[1],
    });
    textStart = markerStart + match[0].length;
  }

  if (textStart < text.length) {
    runs.push({ kind: "text", text: text.slice(textStart) });
  }

  // Keeping an unrecognised body as one text run makes the fallback exact, including brackets,
  // slashes, newlines and spacing.
  return runs.length > 0 ? runs : [{ kind: "text", text }];
}

