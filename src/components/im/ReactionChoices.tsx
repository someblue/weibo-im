"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { reactionChoices } from "@/client/im/transport";
import { configuredReactions } from "@/domain/im/group-reactions";

type Choices = { names: string[]; failed: boolean };
const loading: Choices = { names: [], failed: false };
const Context = createContext({ ...loading, retry: () => {} });

export function useReactionChoices() {
  return useContext(Context);
}

// The account-keyed workspace outlives individual conversations and parked history panes.
export function ReactionChoices({ account, children }: { account?: string; children: ReactNode }) {
  const [choices, setChoices] = useState(loading);
  const retry = useRef(() => {});
  useEffect(() => {
    if (!account) return;
    const controller = new AbortController();
    const accountId = account;
    let timer: number | undefined;
    let pending = false;
    let failures = 0;
    async function load() {
      if (pending || controller.signal.aborted) return;
      pending = true;
      window.clearTimeout(timer);
      setChoices(current => current.failed ? loading : current);
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
        const names = configuredReactions(await reactionChoices(accountId, signal));
        if (controller.signal.aborted) return;
        if (!names.length) throw new Error("没有可用表情");
        setChoices({ names, failed: false });
        failures = 0;
        timer = window.setTimeout(load, 300_000);
      } catch {
        if (controller.signal.aborted) return;
        setChoices({ names: [], failed: true });
        const delay = [2_000, 10_000, 30_000][failures++];
        if (delay) timer = window.setTimeout(load, delay);
      } finally {
        pending = false;
      }
    }
    retry.current = load;
    const online = () => { if (failures) void load(); };
    window.addEventListener("online", online);
    timer = window.setTimeout(load, 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener("online", online);
    };
  }, [account]);
  const value = useMemo(() => ({ ...choices, retry: () => retry.current() }), [choices]);
  return <Context value={value}>{children}</Context>;
}
