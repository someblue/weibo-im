"use client";

import { invoke } from "@tauri-apps/api/core";
import { CheckCircle2, Users } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { delivered, LOG_NAME, type Action, type Inquiry, type SupportCard } from "@/domain/im/support";

type Preview = { id: string; text: string };
type Target = Omit<Inquiry, "session">;
const button = "cursor-pointer rounded-lg border px-2 py-2 text-xs font-semibold disabled:cursor-default disabled:opacity-50 focus-visible:outline-ring";
const secondary = button + " border-border bg-card hover:bg-muted";
const primary = button + " border-transparent bg-[#ea580c] text-white hover:bg-[#c2410c]";
const link = "cursor-pointer text-xs font-semibold text-primary hover:underline focus-visible:outline-ring";

function request(target: Inquiry, action: Action, attempt: number, snapshot?: string, retry?: number | null) {
  return invoke<SupportCard | null>("support_request", { target, action, attempt, snapshot, retry });
}

export function SupportVersionCard({ accountId, conversationKey, askMid }: Target) {
  const [card, setCard] = useState<SupportCard | null>(null);
  const [preview, setPreview] = useState<Preview | null>();
  const [expanded, setExpanded] = useState(false);
  const [supplement, setSupplement] = useState(false);
  const [pending, setPending] = useState<Action | null>(null);
  const [error, setError] = useState("");
  const [needsCheck, setNeedsCheck] = useState(false);
  const [retry, setRetry] = useState<number | null>(null);
  const [refresh, setRefresh] = useState(0);
  const locked = useRef(false);
  const reading = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const target = { accountId, conversationKey, askMid, session: "" };
    const unavailable = () => {
      if (cancelled) return;
      setNeedsCheck(true);
    };
    async function load() {
      const state = await request(target, "inspect", 0);
      if (cancelled) return;
      setCard(state);
      setNeedsCheck(false);
      if (!state) return;
      if (state.busy) {
        timer = setTimeout(() => void load().catch(unavailable), 1500);
        return;
      }
      if (delivered(state.log) || (delivered(state.version) && !supplement)) return;
      const sequence = ++reading.current;
      const snapshot = await invoke<Preview>("read_desktop_log", { target: { ...target, session: state.session } }).catch(() => null);
      if (!cancelled && sequence === reading.current) setPreview(snapshot);
    }
    void load().catch(unavailable);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [accountId, conversationKey, askMid, refresh, supplement]);

  // A long upload should show the confirmed text receipt while the file is pending.
  useEffect(() => {
    if (pending !== "both") return;
    let timer: ReturnType<typeof setTimeout>;
    let cancelled = false;
    const check = async () => {
      const current = await request({ accountId, conversationKey, askMid, session: "" }, "inspect", 0).catch(() => null);
      if (cancelled || !locked.current || !current) return;
      if (delivered(current.version)) setCard(current);
      else if (current.busy) timer = setTimeout(check, 1500);
    };
    timer = setTimeout(check, 1000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [pending, accountId, conversationKey, askMid]);

  if (!card) return null;
  const sent = delivered(card.version);
  const complete = delivered(card.log);
  const busy = !!pending || card.busy;
  const unknown = (sent ? card.log : card.version) === "unknown";
  const failed = (sent ? card.log : card.version) === "failed";
  const time = new Date(card.updatedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  const status = sent && <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
    <CheckCircle2 className="size-4 text-emerald-600" />
    {card.version === "manual" || card.log === "manual" ? "已自行确认" : "已发送"}
    {complete ? "版本信息与脱敏日志" : "版本信息"} · {time}
    {card.quoteStored === 0 && "（引用待核对）"}
  </div>;

  const send = async (action: Action) => {
    if (locked.current || !card || busy) return;
    locked.current = true;
    reading.current++;
    setPending(action);
    setRetry(null);
    setError("");
    try {
      const result = await request({ accountId, conversationKey, askMid, session: card.session },
        action, card.attempt, action === "both" || action === "log" ? preview?.id : undefined, retry);
      setCard(result);
      setExpanded(false);
      setPreview(undefined);
      setSupplement(false);
      if (result && !delivered(result.log)) setRefresh(n => n + 1);
    } catch (cause) {
      setPreview(undefined);
      setExpanded(false);
      setNeedsCheck(cause !== "unsafe" && cause !== "expired");
      setError(cause === "unsafe" ? "日志检查未通过，未发送日志。" + (sent ? "" : "可单独发送版本信息。")
        : cause === "expired" ? "预览已过期，请重新查看后再发送。" : "");
      setRefresh(n => n + 1);
    } finally {
      locked.current = false;
      setPending(null);
    }
  };

  const compact = sent && !supplement && !unknown;
  return <section aria-label="回复版本信息" className="mt-1.5 max-w-full wrap-anywhere"
    onMouseDown={e => { if (e.target instanceof Element && e.target.closest("button")) e.preventDefault(); }}>
    {status}
    {!complete && <div className={compact ? "mt-1" : "w-[28rem] max-w-full rounded-2xl border border-border bg-card p-3.5 text-sm shadow-2xs"}>
      {!sent && <>
        <div className="mb-1.5 flex items-center justify-between gap-1"><strong>回复版本信息</strong>
          <span className="text-xs text-muted-foreground">仅你可操作</span></div>
        <div className="whitespace-pre-wrap leading-relaxed">{card.versionText}</div>
      </>}
      <div role="status" className="text-xs text-muted-foreground">
        {busy && (pending === "confirm" ? "正在核对发送结果…" : sent ? "正在发送日志…" : "正在发送版本…")}
        {failed && (sent ? "日志未发送。" : "版本信息未发送，请重试。")}
        {needsCheck ? "暂时无法核对发送结果，请先查看群消息。" : error}
      </div>
      {needsCheck ? <button type="button" className={link} onClick={() => setRefresh(n => n + 1)}>重新核对发送结果</button>
        : unknown && retry !== card.attempt && !busy ? <div className="mt-2 flex flex-wrap gap-2 text-xs" role="alert">
        <p className="w-full">{sent ? "日志" : "版本信息"}发送结果未确认。请先查看群消息，重发可能会重复。</p>
        <button type="button" disabled={busy} className={link} onClick={() => void send("confirm")}>已在群里看到</button>
        <button type="button" disabled={busy} className={link} onClick={() => {setRetry(card.attempt); setSupplement(sent);}}>仍要重试</button>
      </div> : compact ? <button type="button" disabled={busy} className={link} onClick={() => setSupplement(true)}>补发脱敏日志</button> : <>
        <div className="mt-2.5 border-t pt-2.5 text-xs">
          <div className="flex justify-between"><strong>脱敏日志</strong>
            {preview && <button type="button" aria-expanded={expanded} className={link}
              onClick={() => setExpanded(!expanded)}>{expanded ? "收起全文" : "查看全文 ›"}</button>}</div>
          {preview ? <p className="mt-1">最近 {preview.text.split("\n").length - 1} 行 · {new TextEncoder().encode(preview.text).length.toLocaleString("zh-CN")} 字节</p>
            : preview === undefined ? <p>正在读取日志…</p> : <p>本次日志暂不可用。{!sent && "可单独发送版本信息。"}<button type="button" className={link} disabled={busy} onClick={() => setRefresh(n => n + 1)}>重新读取</button></p>}
          <p className="mt-1 leading-relaxed text-muted-foreground">包含运行时间、版本和故障记录，可能涉及其他登录时段。</p>
          {expanded && preview && <><p className="mt-2">{LOG_NAME}</p>
            <pre tabIndex={0} className="mt-1 max-h-40 select-text overflow-auto rounded-lg bg-muted p-2 whitespace-pre-wrap wrap-anywhere">{preview.text}</pre></>}
        </div>
        <div className="my-2 flex items-start gap-1 text-xs font-semibold text-primary">
          <Users className="size-4 shrink-0" />只有被 @ 的人看见按钮，发出的文字和文件全群可见
        </div>
        <div className="flex flex-wrap gap-2 [&>button]:grow">
          {!sent && <button type="button" className={primary} disabled={busy} onClick={() => void send("version")}>发送版本信息</button>}
          <button type="button" className={secondary} disabled={busy || !preview} onClick={() => void send(sent ? "log" : "both")}>
            {sent ? "仅发送脱敏日志" : "发送版本信息与脱敏日志"}
          </button>
        </div>
      </>}
    </div>}
  </section>;
}
