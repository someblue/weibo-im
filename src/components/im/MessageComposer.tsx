"use client";

import { useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent } from "react";
import { ImagePlus, Paperclip, Send } from "lucide-react";
import type { SendMessageRequest } from "@/client/im/transport";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { IMAGE_ACCEPT, isSupportedImage, MAX_FILE_BYTES, MAX_IMAGE_BYTES, type UploadKind } from "@/domain/im/upload";
import { ComposerAttachments, type ComposerAttachment } from "./ComposerAttachments";
import { ComposerEmotions } from "./ComposerEmotions";

interface Draft {
  text: string;
  attachments: ComposerAttachment[];
  sending: boolean;
  error?: string;
}
interface MessageComposerProps {
  accountId: string;
  conversationKey: string;
  onSend: (message: SendMessageRequest) => Promise<void>;
}

const EMPTY_DRAFT: Draft = { text: "", attachments: [], sending: false };
const ENTER_MODE_KEY = "weibo-im.composer.enter-mode";
const TEXT_LAYOUT = "w-full min-w-0 whitespace-pre-wrap wrap-break-word px-3 py-2 text-base leading-6";

function readEnterMode() {
  try {
    return localStorage.getItem(ENTER_MODE_KEY) === "newline" ? "newline" : "send";
  } catch {
    return "send";
  }
}

/** The host keys this component by account. Drafts stay in memory across conversation changes. */
export function MessageComposer({ accountId, conversationKey, onSend }: MessageComposerProps) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [enterMode, setEnterMode] = useState(readEnterMode);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const images = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const pending = useRef(new Set<string>());
  const draft = drafts[conversationKey] ?? EMPTY_DRAFT;

  function edit(update: (previous: Draft) => Draft) {
    setDrafts(previous => ({ ...previous, [conversationKey]: update(previous[conversationKey] ?? EMPTY_DRAFT) }));
  }

  function attach(selected: FileList, requestedKind?: UploadKind) {
    if (!selected.length || pending.current.has(conversationKey)) return;
    const items: ComposerAttachment[] = [];
    const errors: string[] = [];
    for (const file of Array.from(selected)) {
      const kind = requestedKind ?? (isSupportedImage(file) ? "image" : "file");
      const limit = kind === "image" ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
      if (kind === "image" && !isSupportedImage(file)) {
        errors.push(`${file.name} 的格式不支持作为图片发送，可使用「添加附件」。`);
      } else if (file.size === 0 || file.size > limit) {
        errors.push(file.size ? `${file.name} 超过 ${limit / 1024 / 1024} MB。` : `${file.name} 是空文件。`);
      } else {
        items.push({ id: crypto.randomUUID(), kind, file });
      }
    }
    edit(previous => ({ ...previous, attachments: [...previous.attachments, ...items], error: errors.join(" ") }));
    textarea.current?.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current.has(conversationKey) || (!draft.text.trim() && !draft.attachments.length)) return;
    textarea.current?.focus({ preventScroll: true });
    pending.current.add(conversationKey);
    edit(previous => ({ ...previous, sending: true, error: undefined }));
    try {
      const recipient = { accountId, conversationKey };
      if (draft.text.trim()) {
        await onSend({ ...recipient, text: draft.text });
        edit(previous => ({ ...previous, text: "" }));
      }
      for (const { id, kind, file } of draft.attachments) {
        await onSend({ ...recipient, kind, file });
        edit(previous => ({ ...previous, attachments: previous.attachments.filter(item => item.id !== id) }));
      }
      edit(() => EMPTY_DRAFT);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "请检查网络连接";
      edit(previous => ({ ...previous, sending: false, error: `发送未确认：${reason}` }));
    } finally {
      pending.current.delete(conversationKey);
    }
  }

  function handleEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (!event.metaKey && !event.ctrlKey && (enterMode === "newline" || event.shiftKey || event.altKey)) return;
    event.preventDefault();
    if (!event.repeat) event.currentTarget.form?.requestSubmit();
  }

  function insertEmotion(token: string) {
    const input = textarea.current;
    if (!input || draft.sending) return;
    const { selectionStart, selectionEnd } = input;
    const text = draft.text.slice(0, selectionStart) + token + draft.text.slice(selectionEnd);
    edit(previous => ({ ...previous, text, error: undefined }));
    requestAnimationFrame(() => {
      if (textarea.current !== input) return;
      input.focus();
      input.setSelectionRange(selectionStart + token.length, selectionStart + token.length);
    });
  }

  function handleDragOver(event: DragEvent<HTMLFormElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = draft.sending ? "none" : "copy";
    event.currentTarget.dataset.dragging = String(!draft.sending);
  }

  const shortcut = enterMode === "send" ? "Enter 发送，Shift+Enter 换行" : "Enter 换行，⌘/Ctrl+Enter 发送";
  return (
    <form key={conversationKey} onSubmit={submit} aria-label="撰写消息"
      className="shrink-0 border-t border-border bg-background px-3 py-2 sm:px-4"
      onDragOver={handleDragOver}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
          delete event.currentTarget.dataset.dragging;
      }}
      onDrop={event => {
        delete event.currentTarget.dataset.dragging;
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        attach(event.dataTransfer.files);
      }}
    >
      <div className="rounded-xl border border-input bg-background focus-within:border-ring/65 [[data-dragging=true]_&]:border-primary [[data-dragging=true]_&]:bg-accent">
        {draft.attachments.length > 0 && <ComposerAttachments items={draft.attachments} disabled={draft.sending}
          onRemove={id => edit(previous => ({ ...previous, attachments: previous.attachments.filter(item => item.id !== id), error: undefined }))} />}
        <div className="relative">
          {/* The mirror soft-wraps at the same width, including a trailing blank line, in WKWebView. */}
          <div aria-hidden="true" className={`${TEXT_LAYOUT} invisible max-h-[min(32vh,14rem)] overflow-hidden`}>{draft.text + "\u200b"}</div>
          <textarea ref={textarea} aria-label="消息内容" placeholder="输入消息" title={shortcut} rows={1}
            className={`${TEXT_LAYOUT} absolute inset-0 h-full resize-none overflow-y-auto rounded-t-xl bg-transparent outline-none placeholder:text-muted-foreground`}
            value={draft.text} readOnly={draft.sending}
            onChange={event => {
              const text = event.target.value;
              edit(previous => ({ ...previous, text, error: undefined }));
            }}
            onKeyDown={handleEnter}
            onPaste={event => {
              if (!event.clipboardData.files.length) return;
              event.preventDefault();
              attach(event.clipboardData.files);
            }}
          />
        </div>
        <div className="flex items-center gap-1 px-1.5 pb-1.5 text-muted-foreground">
          <ComposerEmotions disabled={draft.sending} onSelect={insertEmotion} />
          <Button type="button" variant="ghost" size="icon" aria-label="添加图片" title="添加图片"
            disabled={draft.sending} onClick={() => images.current?.click()}><ImagePlus /></Button>
          <Button type="button" variant="ghost" size="icon" aria-label="添加附件" title="添加附件"
            disabled={draft.sending} onClick={() => files.current?.click()}><Paperclip /></Button>
          <input ref={images} hidden type="file" multiple accept={IMAGE_ACCEPT} onChange={event => {
            if (event.target.files) attach(event.target.files, "image");
            event.target.value = "";
          }} />
          <input ref={files} hidden type="file" multiple onChange={event => {
            if (event.target.files) attach(event.target.files, "file");
            event.target.value = "";
          }} />
          <div className="ml-auto flex items-stretch">
            <Button type="submit" title={shortcut} size="sm" className="rounded-r-none"
              disabled={draft.sending || (!draft.text.trim() && !draft.attachments.length)}>
              {draft.sending ? <Spinner /> : <Send />}
              {draft.sending ? "发送中" : "发送"}
            </Button>
            <Select size="sm" value={enterMode} onValueChange={mode => {
              if (!mode) return;
              setEnterMode(mode);
              try { localStorage.setItem(ENTER_MODE_KEY, mode); } catch { /* Keep the in-memory preference. */ }
            }}>
              <SelectTrigger type="button" aria-label="发送快捷键" title={`发送快捷键：${shortcut}`}
                className="w-6 justify-center rounded-l-none rounded-r-md border-0 border-l border-primary-foreground/30 bg-primary px-0 hover:not-data-disabled:bg-primary/80 data-[popup-open]:bg-primary/80 dark:bg-primary [&_[data-slot=select-icon]]:text-primary-foreground" />
              <SelectContent side="top" align="end">
                <SelectItem value="send">Enter 发送，Shift+Enter 换行</SelectItem>
                <SelectItem value="newline">Enter 换行，⌘/Ctrl+Enter 发送</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>
      {draft.error && <p role="alert" className="mt-1.5 max-h-16 overflow-y-auto text-sm text-destructive">{draft.error}</p>}
    </form>
  );
}
