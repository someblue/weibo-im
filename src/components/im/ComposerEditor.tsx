import { useState, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from "react";
import { parseMessageTextRuns } from "@/domain/im/emoticon";
import { isComposing, mentionEdit, updateQuery, type MentionQuery } from "@/domain/im/group-mention";
import { ComposerMentions, type MentionHandle } from "./ComposerMentions";
import { pastedImage } from "@/client/im/image-actions";

/** WebKit inserts block wrappers for Return and a trailing placeholder BR on empty lines. */
function editorText(parent: Node, ignoreFinalBreak = true): string {
  const children = Array.from(parent.childNodes);
  let text = "";
  let previousBlock = false;
  for (const [index, node] of children.entries()) {
    const block = node.nodeName === "DIV" || node.nodeName === "P";
    if (index > 0 && (block || previousBlock)) text += "\n";
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? "";
    else if (node instanceof HTMLImageElement) text += node.alt;
    else if (node.nodeName === "BR") {
      if (index < children.length - 1 || !ignoreFinalBreak) text += "\n";
    } else {
      text += editorText(node, ignoreFinalBreak);
    }
    previousBlock = block;
  }
  return text;
}

function draftFragment(text: string, trailingPlaceholder: boolean): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (const run of parseMessageTextRuns(text)) {
    if (run.kind === "emoticon") {
      const image = document.createElement("img");
      image.alt = run.marker;
      image.src = "/api/avatar?url=" + encodeURIComponent(run.url);
      image.draggable = false;
      fragment.append(image);
    } else {
      for (const [index, line] of run.text.split("\n").entries()) {
        if (index) fragment.append(document.createElement("br"));
        if (line) fragment.append(line);
      }
    }
  }
  if (trailingPlaceholder && text.endsWith("\n")) fragment.append(document.createElement("br"));
  return fragment;
}

function selectionWithin(editor: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  return editor.contains(range.commonAncestorContainer) ? range : null;
}

function caretText(editor: HTMLElement) {
  const range = selectionWithin(editor);
  if (!range?.collapsed) return null;
  const side = range.cloneRange();
  side.selectNodeContents(editor);
  side.setEnd(range.startContainer, range.startOffset);
  const left = editorText(side.cloneContents(), false);
  side.selectNodeContents(editor);
  side.setStart(range.endContainer, range.endOffset);
  return { left, right: editorText(side.cloneContents(), false) };
}

// Native edits (especially IME) may split the token across adjacent text nodes.
// Only extend over the verified literal, leaving images and line breaks intact.
function selectMention(editor: HTMLElement, literal: string, beforeCaret: number) {
  const range = selectionWithin(editor);
  if (!range?.collapsed) return false;
  const prefix = range.cloneRange();
  prefix.selectNodeContents(editor);
  prefix.setEnd(range.startContainer, range.startOffset);
  const start = prefix.toString().length - beforeCaret;
  const end = start + literal.length;
  if (start < 0) return false;
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = offset + (node.textContent?.length ?? 0);
    if (start >= offset && start < next) prefix.setStart(node, start - offset);
    if (end <= next) {
      prefix.setEnd(node, end - offset);
      if (editorText(prefix.cloneContents(), false) !== literal) return false;
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(prefix);
      return true;
    }
    offset = next;
  }
  return false;
}

/** Keep picker insertion, paste, and replacement in the native editing undo history. */
function insertDraftText(source: string, mode: "text" | "caption" = "text") {
  const text = source.replace(/\r\n?/g, "\n");
  const editor = document.activeElement;
  if (!(editor instanceof HTMLElement) || !editor.isContentEditable) return;
  const range = selectionWithin(editor);
  if (!range) return;
  let trailingPlaceholder = false;
  if (text.endsWith("\n")) {
    const tail = range.cloneRange();
    tail.selectNodeContents(editor);
    tail.setStart(range.endContainer, range.endOffset);
    trailingPlaceholder = !editorText(tail.cloneContents());
  }
  const content = document.createElement("div");
  content.append(draftFragment(text, trailingPlaceholder));
  if (mode === "text" && !content.querySelector("img")) {
    document.execCommand("insertText", false, text);
  } else {
    // Paste only locally-created images and escaped text, never clipboard HTML.
    document.execCommand("insertHTML", false, content.innerHTML);
  }
}

export interface ComposerEditorHandle {
  focus(atEnd?: boolean): void;
  restoreCaret(offset: number): void;
  insertEmotion(token: string): void;
}

export function ComposerEditor({ ref, onCaret, accountId, groupId, value, readOnly, shortcut, enterMode, onChange, onFiles, onWeiboImage }: {
  ref: Ref<ComposerEditorHandle>;
  onCaret: (offset:number) => void;
  accountId: string;
  groupId?: string;
  value: string;
  readOnly: boolean;
  shortcut: string;
  enterMode: "send" | "newline";
  onChange: (text: string) => void;
  onFiles: (files: FileList | File[]) => void;
  onWeiboImage: (fid: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const bookmark = useRef<Range | null>(null);
  const reported = useRef<string | null>(null);
  const composing = useRef(false);
  const picker = useRef<MentionHandle>(null);
  const [query, setQuery] = useState<MentionQuery | null>(null);
  const inserted = useRef<ReturnType<typeof mentionEdit>["backspace"] | null>(null);
  const close = useCallback(() => setQuery(null), []);

  function search(insert: string | null) {
    if (!groupId || composing.current || !host.current || (!query && !insert?.startsWith("@"))) return;
    const caret = caretText(host.current);
    setQuery(previous => caret ? updateQuery(previous, caret.left, caret.right, insert) : null);
  }

  function choose(name: string) {
    const editor = host.current;
    if (!query || !editor || readOnly || composing.current) return;
    const caret = caretText(editor);
    close();
    if (caret?.left !== query.before + "@" + query.keyword || caret.right !== query.after) return;
    const edit = mentionEdit(query, name);
    if (!selectMention(editor, edit.replace, query.keyword.length + 1)) return;
    document.execCommand("insertText", false, edit.text);
    inserted.current = edit.backspace;
  }

  useEffect(() => {
    if (!query) return;
    function checkCaret() {
      if (composing.current || !host.current || !query) return;
      const caret = caretText(host.current);
      if (caret?.left !== query.before + "@" + query.keyword || caret.right !== query.after) close();
    }
    document.addEventListener("selectionchange", checkCaret);
    return () => document.removeEventListener("selectionchange", checkCaret);
  }, [query, close]);

  // React owns the wire-format draft. During native editing, WebKit owns its DOM and selection.
  useLayoutEffect(() => {
    if (!host.current || value === reported.current) return;
    host.current.replaceChildren(draftFragment(value, true));
    reported.current = value;
    inserted.current = null;
    bookmark.current = null;
  }, [value]);

  useEffect(() => {
    const editor = host.current!;
    function rememberSelection() {
      const range = selectionWithin(editor);
      if (range) bookmark.current = range.cloneRange();
    }
    // Convert a manually typed, recognized [token] as one native edit when its closing ] arrives.
    function beforeInput(event: InputEvent) {
      if (event.inputType.startsWith("format")) event.preventDefault();
      if (!event.cancelable || event.inputType !== "insertText" || event.data !== "]" || event.isComposing || composing.current) return;
      const range = selectionWithin(editor);
      if (!range?.collapsed || range.startContainer.nodeType !== Node.TEXT_NODE) return;
      const prefix = range.startContainer.textContent?.slice(0, range.startOffset).match(/\[[^\[\]\s]+$/u)?.[0];
      if (!prefix || parseMessageTextRuns(prefix + "]")[0]?.kind !== "emoticon") return;
      event.preventDefault();
      range.setStart(range.startContainer, range.startOffset - prefix.length);
      insertDraftText(prefix + "]");
    }
    document.addEventListener("selectionchange", rememberSelection);
    editor.addEventListener("beforeinput", beforeInput);
    return () => {
      document.removeEventListener("selectionchange", rememberSelection);
      editor.removeEventListener("beforeinput", beforeInput);
    };
  }, []);

  useImperativeHandle(ref, () => ({
    restoreCaret(offset) {
      const editor = host.current;
      if (!editor) return;
      editor.focus({ preventScroll: true });
      const selection = window.getSelection();
      // draftFragment recreates flat text, emoticon images and line breaks.
      for (const [index, node] of Array.from(editor.childNodes).entries()) {
        const text = node.nodeType === Node.TEXT_NODE;
        const length = text ? node.textContent!.length : node instanceof HTMLImageElement ? node.alt.length : 1;
        if (offset <= length) {
          if (text) selection?.collapse(node, offset);
          else selection?.collapse(editor, index + Number(offset > 0));
          return;
        }
        offset -= length;
      }
      selection?.selectAllChildren(editor);
      selection?.collapseToEnd();
    },
    focus(atEnd) {
      const editor = host.current;
      if (!editor) return;
      editor.focus({ preventScroll: true });
      if (atEnd) {
        const selection = window.getSelection();
        selection?.selectAllChildren(editor);
        selection?.collapseToEnd();
      }
    },
    insertEmotion(token) {
      const editor = host.current;
      const selection = window.getSelection();
      if (!editor || !selection || readOnly) return;
      const range = selectionWithin(editor) ?? bookmark.current;
      editor.focus({ preventScroll: true });
      if (range && editor.contains(range.commonAncestorContainer)) {
        selection.removeAllRanges();
        selection.addRange(range);
      } else {
        selection.selectAllChildren(editor);
        selection.collapseToEnd();
      }
      insertDraftText(token);
    },
  }), [readOnly]);

  return (
    <div className="relative">
      {!value && <span aria-hidden="true" className="pointer-events-none absolute left-3 top-2 text-base leading-6 text-muted-foreground">输入消息</span>}
      <div ref={host} role="textbox" aria-label="消息内容" aria-placeholder="输入消息" aria-multiline="true"
        aria-readonly={readOnly} title={shortcut} tabIndex={0} contentEditable={!readOnly} suppressContentEditableWarning
        className="min-h-10 max-h-[min(32vh,14rem)] w-full min-w-0 select-text overflow-y-auto rounded-t-xl px-3 py-2 text-base leading-6 wrap-break-word whitespace-pre-wrap outline-none [&_img]:inline-block [&_img]:size-5 [&_img]:align-[-3px] [&_img]:object-contain"
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={event => { composing.current = false; search(event.data); }}
        onInput={event => {
          const text = editorText(event.currentTarget);
          inserted.current = null;
          const input = event.nativeEvent as InputEvent;
          if (!input.isComposing) search(input.inputType === "insertText" ? input.data : null);
          reported.current = text;
          onChange(text);
        }}
        onBlur={event => {
          close();
          const caret = caretText(event.currentTarget);
          if (caret) onCaret(caret.left.length);
          const range = selectionWithin(event.currentTarget);
          if (range) bookmark.current = range.cloneRange();
        }}
        onKeyDown={event => {
          if (isComposing(composing.current, event.nativeEvent)) return;
          if (query && ["ArrowDown", "ArrowUp", "Escape", "Enter"].includes(event.key)) {
            event.preventDefault();
            if (event.key !== "Enter" || !event.repeat) picker.current?.keyDown(event.key);
            return;
          }
          const last = inserted.current;
          if (!readOnly && event.key === "Backspace" && last && caretText(event.currentTarget)?.left === last.left
            && selectMention(event.currentTarget, last.remove, last.beforeCaret)) {
            event.preventDefault();
            document.execCommand("delete");
            return;
          }
          if (event.key !== "Enter") return;
          if (!event.metaKey && !event.ctrlKey && (enterMode === "newline" || event.shiftKey || event.altKey)) return;
          event.preventDefault();
          if (!readOnly && !event.repeat) event.currentTarget.closest("form")?.requestSubmit();
        }}
        onPaste={event => {
          event.preventDefault();
          if (readOnly) return;
          const image = pastedImage(event.clipboardData);
          if (image) {
            // Insert the whole caption as one edit before any asynchronous image work.
            if (image.caption) insertDraftText(image.caption, "caption");
            if (image.attachment instanceof File) onFiles([image.attachment]);
            else onWeiboImage(image.attachment.fid);
          } else if (event.clipboardData.files.length) onFiles(event.clipboardData.files);
          else {
            // Native insertText with an empty string deletes the current selection.
            const text = event.clipboardData.getData("text/plain");
            if (text) insertDraftText(text);
          }
        }}
        onCopy={event => {
          const range = selectionWithin(event.currentTarget);
          if (!range || range.collapsed) return;
          event.preventDefault();
          event.clipboardData.setData("text/plain", editorText(range.cloneContents(), false));
        }}
        onCut={event => {
          const range = selectionWithin(event.currentTarget);
          if (!range || range.collapsed) return;
          event.preventDefault();
          event.clipboardData.setData("text/plain", editorText(range.cloneContents(), false));
          if (!readOnly) document.execCommand("delete");
        }}
        onDrop={event => {
          if (event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          if (readOnly) return;
          const editor = event.currentTarget;
          const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
          editor.focus();
          if (range && editor.contains(range.commonAncestorContainer)) {
            const selection = window.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
          }
          insertDraftText(event.dataTransfer.getData("text/plain"));
        }}
      />
      {query && groupId && !readOnly && <ComposerMentions ref={picker} accountId={accountId} groupId={groupId}
        keyword={query.keyword} choose={choose} close={close} />}
    </div>
  );
}
