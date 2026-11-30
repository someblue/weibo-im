/**
 * Message bodies as segment sequences (ADR-0004 §II).
 *
 * Upstream sends "some text plus a fid", but the body used to be modelled as one string, so the
 * render layer had to choose between the text and the image by comparing the body against a single
 * placeholder spelling. Text and image are parallel segments here: a mixed message yields both,
 * and neither can suppress the other.
 *
 * Kept separate from `message-kind.ts` because segment construction needs `resolveImageUrl` from
 * `./message`, and `./message` imports the classifier — folding the two together would close that
 * loop into an import cycle. The classifier stays a leaf module.
 */

import type { WeiboUrlObject } from "@/types/im";
import { parseMessageTextRuns, type MessageTextRun } from "./emoticon";
import { MessageImageSource, resolveImageUrl } from "./message";

export type MessageSegment =
  | { kind: "text"; text: string; runs?: MessageTextRun[] }
  | { kind: "image"; url: string }
  /** A non-image attachment. `url` is the upstream `msget` address; we do not fetch it. */
  | { kind: "file"; url: string; label: string }
  | {
      kind: "link-card";
      url: string;
      title: string;
      /** Original URL when the card replaces a link-only body; retained for history and search. */
      sourceText?: string;
      summary?: string;
      imageUrl?: string;
      fallbackImageUrl?: string;
      imageWidth?: number;
      imageHeight?: number;
    };

export type TextSegment = Extract<MessageSegment, { kind: "text" }>;

/**
 * The body fields this module reads. Structural for the same reason as `ClassifiableMessage`:
 * both the raw wire record and the normalized message satisfy it.
 */
export interface MessageBodySource extends MessageImageSource {
  text?: string;
  content?: string;
  /** Upstream attachment kind. 1 is a picture, 5 is a file; see `ATTACHMENT_MEDIA_TYPE`. */
  media_type?: number;
  url_objects?: WeiboUrlObject[];
}

/**
 * What an attachment `fid` actually points at.
 *
 * `fids` is a generic attachment id, not a picture id — this cost us the bug the user reported as
 * "分享图片没能成功展示" (S-45). The message they pointed at carries `media_type: 5` and the body
 * "文件消息", and upstream serves those bytes as `application/x-rar-compressed`. Rendering every
 * `fids` as an `<img>` therefore produced a broken image for every file anyone ever sent, and the
 * image proxy — correctly — refused to hand back a 10 MB archive as a picture.
 *
 * So the fid alone never decides; `media_type` does.
 */
const ATTACHMENT_MEDIA_TYPE = {
  image: 1,
  file: 5,
} as const;

/**
 * Whether this attachment is a picture.
 *
 * The rule is "a picture unless upstream said otherwise": an explicit `imageUrl` is trusted on its
 * own, `media_type: 1` is a picture, a *missing* `media_type` stays a picture, and any other
 * explicit value is not. That asymmetry is deliberate — every attachment in real traffic carries a
 * `media_type`, so the missing case is a fixture/legacy shape rather than something upstream
 * actually sends, and demoting it would change how existing stored history renders for no
 * evidence. Every explicitly-typed non-image (5 = file, and whatever upstream adds next) stops
 * being rendered as an `<img>`, which is the defect being fixed.
 */
export function isImageAttachment(message: MessageBodySource): boolean {
  if (message.imageUrl) {
    return true;
  }
  return message.media_type === undefined || message.media_type === ATTACHMENT_MEDIA_TYPE.image;
}

/**
 * Bodies upstream sends in place of an image caption. They are the degenerate spelling of an
 * image segment, not content: dropped when an image source exists, kept as literal text when
 * there is nothing to replace them with.
 */
const IMAGE_PLACEHOLDER_BODIES = new Set<string>(["分享图片", "「图片」", "[图片]", "图片"]);

function bodyOf(message: MessageBodySource): string {
  // Only the outer edges are trimmed. Interior newlines and blank lines are content: collapsing
  // them is what used to swallow line breaks before the render layer ever saw them.
  return (message.content || message.text || "").trim();
}

function toTextSegment(text: string, knownNames: readonly string[], expansions: ReadonlyMap<string, string>): TextSegment {
  const runs = parseMessageTextRuns(text, knownNames);
  for (const run of runs) {
    if (run.kind !== "link") continue;
    const expanded = expansions.get(run.url);
    if (expanded) {
      run.url = expanded;
      run.label = "网页链接";
    }
  }
  return runs.some((run) => run.kind !== "text")
    ? { kind: "text", text, runs }
    : { kind: "text", text };
}

type LinkCard = Extract<MessageSegment, { kind: "link-card" }>;

export const DEFAULT_POST_COVER = "https://h5.sinaimg.cn/m/pcweibochat/img/card_default.db1db0bb.gif";

const SINA_CARD_IMAGE_HOST = /^([a-z0-9-]+\.)?sinaimg\.cn$/i;

function cardImageUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  // Old shared posts still return HTTP or scheme-relative Sina CDN URLs.
  // Keep the proxy's HTTPS-only policy and all of its destination checks intact.
  const candidate = raw.startsWith("//") ? "https:" + raw : raw;
  if (!URL.canParse(candidate)) return undefined;
  const url = new URL(candidate);
  if (url.username || url.password || url.port) return undefined;
  if (url.protocol === "http:" && SINA_CARD_IMAGE_HOST.test(url.hostname)) {
    url.protocol = "https:";
  }
  return url.protocol === "https:" ? url.href : undefined;
}

function sharedPostCover(post: NonNullable<WeiboUrlObject["status"]>): Pick<LinkCard, "imageUrl" | "fallbackImageUrl"> {
  const source = cardImageUrl(post.thumbnail_pic) || cardImageUrl(post.bmiddle_pic) || cardImageUrl(post.original_pic);
  if (!source) return { imageUrl: DEFAULT_POST_COVER };
  const cover = new URL(source);
  if (SINA_CARD_IMAGE_HOST.test(cover.hostname) && /^\/(?:thumbnail|bmiddle|large)\/[^/]+$/.test(cover.pathname)) {
    cover.pathname = cover.pathname.replace(/^\/[^/]+\//, "/thumb150/");
    return { imageUrl: cover.href, fallbackImageUrl: source };
  }
  return { imageUrl: source };
}

function toLinkCard(urlObject: WeiboUrlObject, body: string): LinkCard | null {
  const article = urlObject.object?.object;
  const post = urlObject.status;
  const image = article?.image;
  const articleCover = cardImageUrl(image?.url);
  const url = [article?.target_url, urlObject.info?.url_long, urlObject.url_ori]
    .find(candidate => candidate && /^https?:\/\//i.test(candidate) && URL.canParse(candidate));
  if (!url) {
    return null;
  }
  return {
    kind: "link-card",
    url,
    // Empty when upstream sends no name; the label for an unnamed card is display copy and
    // belongs to the render layer, not to the domain.
    title: post?.user?.screen_name || article?.display_name || urlObject.object?.display_name || urlObject.info?.title || "",
    summary: post?.text || article?.summary || urlObject.info?.description,
    ...(post && !articleCover ? sharedPostCover(post) : { imageUrl: articleCover }),
    imageWidth: image?.width,
    imageHeight: image?.height,
    ...(body && [url, urlObject.url_ori, urlObject.info?.url_short].includes(body) ? { sourceText: body } : {}),
  };
}

/**
 * Translates one upstream record into its body segments, in render order: text, image, then any
 * link cards. Returns an empty array for a message with no body at all.
 */
export function buildMessageBody(message: MessageBodySource, knownNames: readonly string[] = []): MessageSegment[] {
  const segments: MessageSegment[] = [];
  const body = bodyOf(message);
  const attachmentUrl = resolveImageUrl(message);
  const isImage = isImageAttachment(message);
  // Only an image placeholder is redundant with the segment that replaces it. "文件消息" is the
  // only label a file attachment carries, so it is kept and shown on the chip instead.
  const bodyIsPlaceholder = IMAGE_PLACEHOLDER_BODIES.has(body);
  const cards: LinkCard[] = [];
  const expansions = new Map<string, string>();
  for (const urlObject of message.url_objects ?? []) {
    const expanded = urlObject.info?.url_long;
    const aliases = [urlObject.url_ori, urlObject.info?.url_short, expanded];
    if (!message.media_type && !urlObject.object && !urlObject.status &&
        aliases.some(alias => alias && body.includes(alias))) {
      if (expanded && /^https?:\/\//i.test(expanded) && URL.canParse(expanded)) {
        const redirect = "https://weibo.cn/sinaurl?u=" + encodeURIComponent(expanded);
        for (const alias of aliases) {
          if (alias) expansions.set(alias, redirect);
        }
      }
    } else {
      const card = toLinkCard(urlObject, body);
      if (card) cards.push(card);
    }
  }

  if (body.length > 0 && !(bodyIsPlaceholder && attachmentUrl && isImage) && !cards.some(card => card.sourceText)) {
    segments.push(toTextSegment(body, knownNames, expansions));
  }
  if (attachmentUrl) {
    segments.push(
      isImage
        ? { kind: "image", url: attachmentUrl }
        : { kind: "file", url: attachmentUrl, label: body.length > 0 ? body : "文件" }
    );
  }
  segments.push(...cards);
  return segments;
}

/** The readable body of a message: what search indexes and notification previews show. */
export function messageBodyPlainText(segments: MessageSegment[]): string {
  return segments.flatMap(segment => {
    if (segment.kind === "text") return [segment.text];
    if (segment.kind === "link-card" && segment.sourceText) return [segment.sourceText];
    return [];
  }).join("\n");
}
