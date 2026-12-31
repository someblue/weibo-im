"use client";
import { useEffect, useState, useRef } from "react";
import { Button } from "@/components/ui/button";
import type { Account, Target } from "@/domain/accounts";
import { startWeiboLogin, weiboLogout } from "@/client/desktop/login";

type Entry = Account & Target;
type Operation = {
  id: string;
  change: { action: string; target?: Target; fromUid?: string; name?: string; newName?: string };
};
type Snapshot = { accounts: Entry[]; operation: Operation | null };
const path = "/api/desktop/accounts";
const status = { signed_in: "已登录", expired: "登录过期", signed_out: "已退出", blocked: "账号已停用" };
const labels: Record<string, string> = {
  add: "添加账号",
  login: "重新登录",
  logout: "退出登录",
  remove: "移除账号",
  bind: "绑定别名",
  rename: "修改别名",
  rebind: "改绑别名",
  unbind: "解除别名",
};
const targetOf = (entry?: Entry) => (entry ? { uid: entry.uid, revision: entry.revision } : undefined);
async function update(action: string, target?: Partial<Target>, id?: string) {
  const result = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, target, id }),
  });
  if (!result.ok) throw new Error("账号状态有变化，请再试一次。");
}
function useSnapshot() {
  const [data, setData] = useState<Snapshot>();
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const response = await fetch(path, { cache: "no-store", signal: controller.signal });
        if (!response.ok) return;
        const value = await response.json();
        if (!controller.signal.aborted && Array.isArray(value.accounts)) setData(value);
      } catch {
        /* Next successful poll restores the snapshot. */
      }
      if (!controller.signal.aborted) timer = setTimeout(read, 2000);
    }
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);
  return data;
}
async function native(action: string, target?: Partial<Target>, id?: string) {
  const result = action === "logout" ? await weiboLogout(target, id) : await startWeiboLogin(target, id);
  if (result.status !== "ok")
    throw new Error(
      result.status === "failed"
        ? result.message
        : result.status === "unsupported"
          ? "请在桌面应用中操作。"
          : "已取消",
    );
}
export function AccountList({ fallback }: { fallback: React.ReactNode }) {
  const data = useSnapshot();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  if (!data?.accounts.length) return fallback;
  async function act(action: string, row?: Entry) {
    if (action === "logout" && !window.confirm("退出 " + row?.uid + " 的登录？本地历史会保留。")) return;
    setBusy(true);
    setNotice("");
    try {
      if (action === "switch") await update(action, targetOf(row));
      else await native(action, targetOf(row));
      window.location.reload();
    } catch (e) {
      setNotice((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <div className="divide-y rounded-xl border bg-card" data-testid="settings-account">
      {data.accounts.map((row) => (
        <div className="flex items-center gap-3 p-3.5" key={row.uid}>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 font-semibold">
              <span className="truncate">{row.name || "微博账号"}</span>
              {row.desktopCurrent && (
                <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs text-primary">当前</span>
              )}
            </div>
            <div className="mt-1 text-xs text-muted-foreground">
              UID {row.uid} · {status[row.login]}
              {row.profile && " · " + row.profile}
            </div>
          </div>
          {!row.desktopCurrent && row.login === "signed_in" && (
            <Button size="sm" disabled={busy} onClick={() => act("switch", row)}>
              切换
            </Button>
          )}
          {row.login !== "blocked" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act("login", row)}>
              重新登录
            </Button>
          )}
          {row.login !== "signed_out" && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => act("logout", row)}>
              退出登录
            </Button>
          )}
        </div>
      ))}
      <div className="flex items-center gap-3 p-3.5">
        <Button size="sm" disabled={busy} onClick={() => act("add")}>
          添加账号
        </Button>
        <span className="text-xs text-muted-foreground">切换只改变当前窗口。退出后仍保留本地聊天记录。</span>
      </div>
      {notice && (
        <p className="p-3.5 text-sm" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}

export function AccountConfirmation({ paused }: { paused: boolean }) {
  const snapshot = useSnapshot();
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const op = snapshot?.operation;
  const opId = op?.id;
  useEffect(() => {
    if (opId && !paused) dialog.current?.showModal();
    else dialog.current?.close();
  }, [opId, paused]);
  async function decide(accept: boolean) {
    if (!op || busy) return;
    const { action, target } = op.change;
    setBusy(true);
    try {
      if (accept && ["login", "add", "logout"].includes(action)) {
        await native(action, target, op.id);
        if (
          snapshot?.accounts.some((a) => a.desktopCurrent && a.uid === target?.uid) ||
          !snapshot?.accounts.length
        )
          window.location.reload();
      } else await update(accept ? "confirm" : "cancel", undefined, op.id);
    } catch {
      await update("cancel", undefined, op.id).catch(() => {});
    } finally {
      dialog.current?.close();
      setBusy(false);
    }
  }
  const change = op?.change;
  const describe = (uid?: string) => {
    const row = snapshot?.accounts.find((a) => a.uid === uid);
    return row ? [row.name ?? "微博账号", "UID " + row.uid, row.profile].filter(Boolean).join(" · ") : "";
  };
  return (
    <dialog
      ref={dialog}
      className="m-auto w-96 rounded-xl border bg-card p-5 text-foreground shadow-lg backdrop:bg-black/30"
      onCancel={(e) => {
        e.preventDefault();
        void decide(false);
      }}
    >
      {change && (
        <>
          <h2 className="font-semibold">终端请求{labels[change.action]}</h2>
          <p className="mt-3 break-words text-sm">
            {[describe(change.fromUid), describe(change.target?.uid)].filter(Boolean).join(" → ")}
          </p>
          {change.name && (
            <p className="mt-1 text-sm">
              别名 {change.name}
              {change.newName && " → " + change.newName}
            </p>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            只确认你刚刚发起的操作。登录后本机程序可读取和发送消息。
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={() => decide(false)}>
              取消
            </Button>
            <Button disabled={busy} onClick={() => decide(true)}>
              确认{labels[change.action]}
            </Button>
          </div>
        </>
      )}
    </dialog>
  );
}
