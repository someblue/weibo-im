import type { SearchProgress } from "@/types/api";

export type Goal = number | "batch" | "all";

export function startSearchLoad(
  accountId: string,
  conversationKey: string,
  goal: Goal,
  update: (progress: SearchProgress) => void,
) {
  const job = crypto.randomUUID();
  const abort = new AbortController();
  const post = (cancel: boolean) =>
    fetch("/api/weibo/search/load", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId, conversationKey, job, goal, cancel }),
      signal: cancel ? undefined : abort.signal,
    });
  const done = (async () => {
    const response = await post(false);
    if (!response.ok || !response.body) throw new Error("加载失败");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error("连接中断");
      const lines = (pending + value).split("\n");
      pending = lines.pop()!;
      for (const line of lines) {
        const p: SearchProgress = JSON.parse(line);
        update(p);
        if (p.stopped) return p;
      }
    }
  })();
  return {
    done,
    cancel(dispose = false) {
      void post(true).then(
        (response) => {
          if (!response.ok) abort.abort();
        },
        () => abort.abort(),
      );
      if (dispose) abort.abort();
    },
  };
}
