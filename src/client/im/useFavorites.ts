import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { backupRequest } from "@/components/backup/api";
import type { Browse } from "@/components/im/Favorites";
import type { TimelinePage } from "./transport";

type Destination = { key: string; id: string; page: TimelinePage };
export type Visit = {
  browse: Browse;
  origin: string | null;
  archived?: boolean;
  parked?: { pane: React.ReactNode; searchOpen: boolean; generation: number; top: number };
};
export function useFavorites(account: string, merging: boolean) {
  const [owner, setOwner] = useState(account);
  const [stars, setStars] = useState(new Set<string>());
  const [revision, refresh] = useState(0);
  const [notice, setNotice] = useState<{ message: string; undo?: () => void }>();
  const [list, setList] = useState<Browse>();
  const [visit, setVisit] = useState<Visit>();
  const [destination, setDestination] = useState<Destination>();
  const [generation, setGeneration] = useState(0);
  const lifetime = useRef<AbortController | null>(null);
  if (account !== owner) {
    setOwner(account);
    setStars(new Set());
    setNotice(undefined);
    setVisit(undefined);
    setList(undefined);
    setDestination(undefined);
  }
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, [account]);
  useEffect(() => {
    if (!account || merging) return;
    const controller = new AbortController();
    void backupRequest<string[]>(account, { action: "stars" }, controller.signal)
      .then((keys) => {
        if (!controller.signal.aborted && Array.isArray(keys)) setStars(new Set(keys));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [account, revision, merging]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  const change = useCallback(
    async function change(key: string, id: string, active: boolean) {
      const signal = lifetime.current?.signal;
      try {
        await backupRequest(account, { action: "favorite", key, id, active }, signal);
        if (signal?.aborted) return;
        refresh((n) => n + 1);
        setNotice(active ? undefined : { message: "已取消收藏", undo: () => change(key, id, true) });
      } catch {
        if (!signal?.aborted) setNotice({ message: "收藏操作失败，请重试" });
      }
    },
    [account],
  );
  const end = useCallback(() => {
    setVisit(undefined);
    setList(undefined);
  }, []);
  return {
    stars,
    notice,
    revision,
    list,
    setList,
    visit,
    setVisit,
    destination,
    setDestination,
    generation,
    setGeneration,
    change,
    end,
  };
}
