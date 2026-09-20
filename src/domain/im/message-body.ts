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
import { parseWeiboEmoticons, type MessageTextRun } from "./emoticon";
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
      summary?: string;
      imageUrl?: string;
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

function toTextSegment(text: string): TextSegment {
  const runs = parseWeiboEmoticons(text);
  return runs.some((run) => run.kind === "emoticon")
    ? { kind: "text", text, runs }
    : { kind: "text", text };
}

function toLinkCard(urlObject: WeiboUrlObject): MessageSegment | null {
  const article = urlObject.object?.object;
  const image = article?.image;
  const url = article?.target_url || urlObject.url_ori;
  if (!url) {
    return null;
  }
  return {
    kind: "link-card",
    url,
    // Empty when upstream sends no name; the label for an unnamed card is display copy and
    // belongs to the render layer, not to the domain.
    title: article?.display_name || urlObject.object?.display_name || "",
    summary: article?.summary,
    imageUrl: image?.url,
    imageWidth: image?.width,
    imageHeight: image?.height,
  };
}

/**
 * Translates one upstream record into its body segments, in render order: text, image, then any
 * link cards. Returns an empty array for a message with no body at all.
 */
export function buildMessageBody(message: MessageBodySource): MessageSegment[] {
  const segments: MessageSegment[] = [];
  const body = bodyOf(message);
  const attachmentUrl = resolveImageUrl(message);
  const isImage = isImageAttachment(message);
  // Only an image placeholder is redundant with the segment that replaces it. "文件消息" is the
  // only label a file attachment carries, so it is kept and shown on the chip instead.
  const bodyIsPlaceholder = IMAGE_PLACEHOLDER_BODIES.has(body);

  if (body.length > 0 && !(bodyIsPlaceholder && attachmentUrl && isImage)) {
    segments.push(toTextSegment(body));
  }
  if (attachmentUrl) {
    segments.push(
      isImage
        ? { kind: "image", url: attachmentUrl }
        : { kind: "file", url: attachmentUrl, label: body.length > 0 ? body : "文件" }
    );
  }
  for (const urlObject of message.url_objects ?? []) {
    const card = toLinkCard(urlObject);
    if (card) {
      segments.push(card);
    }
  }
  return segments;
}

/** The readable body of a message: what search indexes and notification previews show. */
export function messageBodyPlainText(segments: MessageSegment[]): string {
  return segments
    .filter((segment): segment is TextSegment => segment.kind === "text")
    .map((segment) => segment.text)
    .join("\n");
}
