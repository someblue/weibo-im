"use client";

import React from "react";
import { ExternalLink, FileArchive } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { MessageSegment, TextSegment } from "@/domain/im/message-body";
import type { MessageTextRun } from "@/domain/im/emoticon";
import { highlightRanges, type HighlightRange } from "@/domain/im/search";
import { splitTextByRanges } from "./message-presentation";

/**
 * The body of a message, drawn segment by segment (ADR-0004 §II).
 *
 * The render layer used to ask "is this body the string `分享图片`?" to decide whether to print the
 * text, and separately whether `resolveImageUrl` happened to hit — so a mixed text+image message
 * lost one half or the other. Here text, image and link card are three parallel segments produced
 * upstream by `buildMessageBody`; this file only paints whatever it is handed, in order, and can
 * neither drop a segment nor let one suppress another.
 */

interface HighlightedTextProps {
  text: string;
  ranges: HighlightRange[];
}

/** Wraps every matched run in a `<mark>`; renders plain text when there is nothing to mark. */
export function HighlightedText({ text, ranges }: HighlightedTextProps) {
  if (ranges.length === 0) {
    return <>{text}</>;
  }
  return (
    <>
      {splitTextByRanges(text, ranges).map((run, runIndex) =>
        run.highlighted ? (
          <mark
            key={runIndex}
            className="rounded-xs bg-highlight px-0.5 text-highlight-foreground"
          >
            {run.text}
          </mark>
        ) : (
          <React.Fragment key={runIndex}>{run.text}</React.Fragment>
        )
      )}
    </>
  );
}

/** Weibo image hosts reject cross-origin reads, so every remote image goes through the proxy. */
function toProxiedUrl(rawUrl: string): string {
  return "/api/avatar?url=" + encodeURIComponent(rawUrl);
}

interface MessageEmoticonProps {
  run: Extract<MessageTextRun, { kind: "emoticon" }>;
}

/** A missing/retired CDN asset falls back to the source token instead of a broken image. */
function MessageEmoticon({ run }: MessageEmoticonProps) {
  const [failed, setFailed] = React.useState(false);

  if (failed) {
    return <>{run.marker}</>;
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element -- proxied upstream emoticon.
    <img
      src={toProxiedUrl(run.url)}
      alt=""
      data-slot="message-emoticon"
      loading="lazy"
      decoding="async"
      className="inline-block h-[18px] w-[18px] object-contain align-[-3px]"
      onError={() => {
        setFailed(true);
      }}
    />
  );
}

function TextSegmentContent({ segment, query }: { segment: TextSegment; query: string }) {
  if (!segment.runs) {
    return (
      <HighlightedText
        text={segment.text}
        ranges={query.length > 0 ? highlightRanges(segment.text, query) : []}
      />
    );
  }

  return (
    <>
      {segment.runs.map((run, runIndex) =>
        run.kind === "emoticon" ? (
          <MessageEmoticon key={`${run.marker}-${runIndex}`} run={run} />
        ) : (
          <HighlightedText
            key={runIndex}
            text={run.text}
            ranges={query.length > 0 ? highlightRanges(run.text, query) : []}
          />
        )
      )}
    </>
  );
}

interface MessageSegmentsProps {
  segments: MessageSegment[];
  /**
   * The live search query, if any. Ranges are recomputed per text segment rather than reusing the
   * `SearchMatch.ranges` from the pane: those index into the whole joined body, and a segment is
   * only a slice of it.
   */
  highlightQuery?: string;
  onOpenImage: (url: string) => void;
  /**
   * Rendered as the last thing inside the last text segment — the bubble's timestamp.
   *
   * It has to be *inside* that paragraph, not after it: a floated span at the end of the flow
   * shares the final line when that line has room and drops to its own line only when it does
   * not, which is the whole point of putting the clock in the corner instead of on a row of its
   * own. The caller passes it only when the last segment is text; see `MessageBubble`.
   */
  trailing?: React.ReactNode;
}

export function MessageSegments({
  segments,
  highlightQuery,
  onOpenImage,
  trailing,
}: MessageSegmentsProps) {
  const query = highlightQuery?.trim() ?? "";
  const lastIndex = segments.length - 1;

  return (
    <>
      {segments.map((segment, segmentIndex) => {
        if (segment.kind === "text") {
          return (
            <p
              key={segmentIndex}
              data-slot="message-text"
              // `whitespace-pre-wrap` is the whole fix for the swallowed line breaks: the body is
              // authored with newlines and HTML collapses them by default.
              className="break-words whitespace-pre-wrap"
            >
              <TextSegmentContent segment={segment} query={query} />
              {segmentIndex === lastIndex && trailing}
            </p>
          );
        }

        if (segment.kind === "image") {
          return (
            <Button
              key={segmentIndex}
              type="button"
              variant="ghost"
              data-slot="message-image"
              onClick={() => {
                onOpenImage(segment.url);
              }}
              title="点击放大预览"
              /*
               * A fixed edge, not `w-full max-w-48`.
               *
               * The bubble is shrink-to-fit, so a percentage width on its only child has nothing
               * to resolve against and the card collapsed to whatever the image contributed —
               * roughly 33px while the lazy image was still undecoded, snapping to full size only
               * once something (opening the viewer) forced the decode. A fixed width is the same
               * box in both states. `max-w-full` keeps it from overflowing a narrow pane.
               *
               * Half the previous edge, and no caption strip: the strip repeated on every
               * attachment what the cursor and the viewer already say, and cost a row of chrome
               * per image in a stream that is being compacted.
               */
              className="mt-1.5 h-auto w-48 max-w-full flex-col items-stretch gap-0 overflow-hidden rounded-xl border border-border bg-secondary p-0 shadow-2xs hover:bg-secondary"
            >
              <span
                className="relative block aspect-4/3 w-full overflow-hidden bg-muted"
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- proxied remote image of unknown intrinsic size. */}
                <img
                  src={toProxiedUrl(segment.url)}
                  alt="消息图片"
                  loading="lazy"
                  decoding="async"
                  fetchPriority="low"
                  className="h-full w-full cursor-zoom-in object-contain transition-transform hover:scale-101"
                />
              </span>
            </Button>
          );
        }

        if (segment.kind === "file") {
          return (
            <span
              key={segmentIndex}
              data-slot="message-file"
              className="mt-1.5 flex w-full max-w-sm items-center gap-2 rounded-lg border border-border bg-secondary px-2.5 py-2"
            >
              <FileArchive className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium text-foreground">
                  {segment.label}
                </span>
                <span className="block text-2xs text-muted-foreground">
                  文件附件 · 暂不支持在客户端下载
                </span>
              </span>
            </span>
          );
        }

        return (
          <a
            key={segmentIndex}
            href={segment.url}
            target="_blank"
            rel="noreferrer"
            data-slot="message-link-card"
            className="group/card mt-2 flex items-center gap-2.5 rounded-lg border border-border bg-background p-2 text-left transition-colors hover:border-primary/50"
          >
            {segment.imageUrl && (
              // eslint-disable-next-line @next/next/no-img-element -- proxied remote thumbnail.
              <img
                src={toProxiedUrl(segment.imageUrl)}
                alt="缩略图"
                width={segment.imageWidth ?? 40}
                height={segment.imageHeight ?? 40}
                loading="lazy"
                decoding="async"
                fetchPriority="low"
                className="h-10 w-10 flex-shrink-0 rounded object-cover"
              />
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-medium text-foreground transition-colors group-hover/card:text-primary">
                {segment.title || "网页卡片分享"}
              </span>
              {segment.summary && (
                <span className="line-clamp-1 block text-2xs text-muted-foreground">
                  {segment.summary}
                </span>
              )}
            </span>
            <ExternalLink className="h-3 w-3 flex-shrink-0 text-muted-foreground group-hover/card:text-primary" />
          </a>
        );
      })}
    </>
  );
}
