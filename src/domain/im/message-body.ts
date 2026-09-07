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
import { MessageImageSource, resolveImageUrl } from "./message";

export type MessageSegment =
  | { kind: "text"; text: string }
  | { kind: "image"; url: string }
  | { kind: "link-card"; url: string; title: string; summary?: string; imageUrl?: string };

export type TextSegment = Extract<MessageSegment, { kind: "text" }>;

/**
 * The body fields this module reads. Structural for the same reason as `ClassifiableMessage`:
 * both the raw wire record and the normalized message satisfy it.
 */
export interface MessageBodySource extends MessageImageSource {
  text?: string;
  content?: string;
  url_objects?: WeiboUrlObject[];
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

function toLinkCard(urlObject: WeiboUrlObject): MessageSegment | null {
  const article = urlObject.object?.object;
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
    imageUrl: article?.image?.url,
  };
}

/**
 * Translates one upstream record into its body segments, in render order: text, image, then any
 * link cards. Returns an empty array for a message with no body at all.
 */
export function buildMessageBody(message: MessageBodySource): MessageSegment[] {
  const segments: MessageSegment[] = [];
  const body = bodyOf(message);
  const imageUrl = resolveImageUrl(message);
  const bodyIsPlaceholder = IMAGE_PLACEHOLDER_BODIES.has(body);

  if (body.length > 0 && !(bodyIsPlaceholder && imageUrl)) {
    segments.push({ kind: "text", text: body });
  }
  if (imageUrl) {
    segments.push({ kind: "image", url: imageUrl });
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
