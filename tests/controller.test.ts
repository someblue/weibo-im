import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImController } from "@/client/im/controller";
import { knownBanner } from "@/domain/im/banner-filter";
import * as transport from "@/client/im/transport";
import { WeiboContact, WeiboMessage } from "@/types/im";
import type { UpstreamStatus } from "@/types/api";

const upstreamOk: UpstreamStatus = { status: "ok", fetchedAt: 1700000000 };
const upstreamOffline: UpstreamStatus = {
  status: "unreachable",
  fetchedAt: 1700000000,
  error: { code: "UPSTREAM_TIMEOUT", message: "Upstream request timed out" },
};

function deferred<Result>() {
  let resolve!: (result: Result) => void;
  const promise = new Promise<Result>(settle => { resolve = settle; });
  return { promise, resolve };
}

const message = (id: string, time = 10): WeiboMessage => ({ id, time, content: `message-${id}` });
const contact = (id: string, unread: number): WeiboContact => ({
  user: { id, type: 2, name: `group-${id}`, profile_image_url: "", verified: false },
  message: message(id + "3"), unread_count: unread,
});
const contacts = [contact("101", 3), contact("202", 5)];
const page = (id: string, messages: WeiboMessage[] = [message(id + "3")]): transport.MessagesResponse => ({
  ok: true, accountId: "test-account", conversationKey: `group:${id}`, messages,
  hasMore: true, nextCursor: "99", upstream: upstreamOk,
});
const acknowledgement = (id: string): transport.ReadResponse => ({ ok: true, accountId: "test-account", conversationKey: `group:${id}` });
let controller: ImController;
let toasts = vi.fn<(toast: { title: string; body: string; isMention?: boolean }) => void>();
let visibilityDocument: EventTarget & { visibilityState: DocumentVisibilityState };

beforeEach(async () => {
  vi.useFakeTimers();
  visibilityDocument = new EventTarget() as EventTarget & {
    visibilityState: DocumentVisibilityState;
  };
  visibilityDocument.visibilityState = "visible";
  vi.stubGlobal("document", visibilityDocument);
  vi.spyOn(transport, "fetchContacts").mockResolvedValue({ ok: true, accountId: "test-account", contacts, upstream: upstreamOk });
  vi.spyOn(transport, "fetchMessages").mockImplementation(async request => page(String(request.id)));
  vi.spyOn(transport, "postRead").mockImplementation(async request => acknowledgement(String(request.id)));
  vi.spyOn(transport, "fetchPoll").mockImplementation(async request => ({
    ok: true, accountId: "test-account", conversationKey: `group:${request.activeId}`, newMessages: [],
    upstream: upstreamOk,
  }));
  toasts = vi.fn();
  controller = new ImController({ onToast: toasts, settings: {
    soundEnabled: false, desktopNotification: false, doNotDisturb: false, notifyOnMentionOnly: false,
  } });
  controller.start();
  await vi.advanceTimersByTimeAsync(0);
});

afterEach(() => { controller.stop(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("pending message sounds", () => {
  const settings = { soundEnabled: true, desktopNotification: false, doNotDisturb: false, notifyOnMentionOnly: false };
  const poll = (newMessages: WeiboMessage[]) => ({
    ok: true as const, accountId: "test-account", conversationKey: "group:101" as const, upstream: upstreamOk, newMessages,
  });
  const first = message("1014", 11);
  const mention = { ...message("1015", 12), group_chat_xinfo: { at: 1 } };
  const recalled = { ...first, kind: "recalled" as const };

  async function hold(...messages: WeiboMessage[]) {
    const requests: Audio[] = [];
    class Audio {
      constructor(public src: string) { requests.push(this); }
      play = () => new Promise<void>(() => {});
      pause = vi.fn();
      removeAttribute(name: string) { if (name === "src") this.src = ""; }
      load = vi.fn();
    }
    vi.stubGlobal("window", { Audio });
    controller.configure({ settings, onToast: toasts });
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce(poll(messages));
    await vi.advanceTimersByTimeAsync(4000);
    expect(requests.map(request => request.src)).toEqual(messages.map(() => "/message.wav"));
    return requests;
  }

  it.each(["reload", "reopen", "history", "extend", "backfill", "retry"])(
    "stops only the matching pending sound when %s publishes a recall", async path => {
      const [sound, other] = await hold(first, mention);
      const fetch = vi.mocked(transport.fetchMessages);
      const view = () => controller.getSnapshot().conversations["group:101"];
      if (path === "reopen") {
        fetch.mockResolvedValueOnce(page("202", [recalled]));
        await controller.selectConversation("group:202");
        expect(sound.pause).not.toHaveBeenCalled(); // The same ID in another group.
        // Any local window check on re-entry sees the same verified row as the latest page.
        vi.stubGlobal("fetch", async () => Response.json({ ...page("101", [recalled]), revision: "1" }));
      }
      if (path === "history" || path === "extend") {
        fetch.mockResolvedValueOnce({ ...page("101", [message("2000", 20)]), nextCursor: "2000" });
        await controller.loadConversation();
        expect(view().messages.map(row => row.id)).toEqual(["2000"]);
        expect(sound.pause).not.toHaveBeenCalled(); // Outside the current page.
      }
      if (path === "backfill" || path === "retry") {
        const gap = { before: "1040", head: "1059", stalled: true };
        vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ...poll([]), backfill: path === "retry"
          ? { messages: [], resumeAfter: "1013", gap } : { messages: [recalled], resumeAfter: "1015" } });
        await vi.advanceTimersByTimeAsync(4000);
      }
      if (path !== "backfill") fetch.mockResolvedValueOnce(page("101", [recalled]));
      if (path === "reload") await controller.loadConversation();
      if (path === "reopen") await controller.selectConversation("group:101");
      if (path === "history") await controller.loadHistory();
      if (path === "extend") await controller.extendHistory(1);
      if (path === "retry") await controller.retryPollGap();
      expect(view().messages.find(row => row.id === first.id)?.kind).toBe("recalled");
      expect(sound.pause).toHaveBeenCalledOnce();
      expect(sound.src).toBe("");
      expect(sound.load).toHaveBeenCalledOnce();
      expect(other.src).toBe("/message.wav");
    }
  );

  it("stops only the pending sound for a recalled quote neighbour", async () => {
    const reply = { ...message("1017", 14), quote: { id: "1016", text: "target", sender: "" } };
    const [sound, other] = await hold(first, mention, reply);
    const count = toasts.mock.calls.length;
    vi.spyOn(transport, "fetchQuoteRecord").mockResolvedValueOnce({
      messages: [{ ...recalled, hasRecallArchive: true }, message("1016", 13)],
    });
    expect(await controller.locateQuote(reply, new AbortController().signal, vi.fn())).toBe("1016");
    expect(sound.pause).toHaveBeenCalledOnce();
    expect(other.pause).not.toHaveBeenCalled();
    expect(toasts).toHaveBeenCalledTimes(count);
  });

  it("ignores a superseded recall response and a missing row in the winning window", async () => {
    const [sound] = await hold(first);
    const late = deferred<transport.MessagesResponse>();
    vi.mocked(transport.fetchMessages).mockReturnValueOnce(late.promise).mockResolvedValueOnce(page("101", []));
    const stale = controller.loadConversation();
    await controller.loadConversation();
    late.resolve(page("101", [recalled]));
    await stale;
    expect(controller.getSnapshot().conversations["group:101"].messages).toEqual([]);
    expect(sound.pause).not.toHaveBeenCalled();
    expect(sound.src).toBe("/message.wav");
  });

  it("ignores a stray flag on a notice until the contact confirms a recall", async () => {
    const [sound] = await hold(first);
    const refresh = async (row: WeiboMessage) => {
      vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ok: true, accountId: "test-account",
        contacts: [{ ...contacts[0], message: row }, contacts[1]], upstream: upstreamOk });
      await controller.refreshContacts();
    };
    await refresh({ ...first, kind: "system-notice", isRecalled: true });
    expect(sound.pause).not.toHaveBeenCalled();
    await refresh(recalled);
    expect(sound.pause).toHaveBeenCalledOnce();
  });

  it("retires only the matching contact sound and rejects a conflicting backfill before notifying", async () => {
    const [sound, other] = await hold(first, mention);
    const pending = deferred<transport.PollResponse>();
    vi.mocked(transport.fetchPoll).mockReturnValueOnce(pending.promise);
    await vi.advanceTimersByTimeAsync(4000);
    vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ok: true, accountId: "test-account",
      contacts: [{ ...contacts[0], message: recalled }, { ...contacts[1], message: { ...mention, kind: "recalled" } }],
      upstream: upstreamOk });
    await controller.refreshContacts();
    expect(sound.pause).toHaveBeenCalledOnce();
    expect(other.pause).not.toHaveBeenCalled();
    const next = message("1016", 13);
    pending.resolve({ ...poll([{ ...mention, kind: "recalled" }, next]),
      backfill: { messages: [first], resumeAfter: "1016" } });
    await vi.advanceTimersByTimeAsync(0);
    const view = controller.getSnapshot().conversations["group:101"];
    expect(view.pollAfter).toBe("1015");
    expect(view.messages.at(-2)?.kind).toBe("recalled");
    expect(view.messages.at(-1)).toEqual(mention);
    expect(other.pause).not.toHaveBeenCalled();
    expect(toasts).toHaveBeenCalledTimes(2);
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce(poll([recalled, mention, next]));
    await vi.advanceTimersByTimeAsync(4000);
    expect(toasts).toHaveBeenCalledTimes(3);
    expect(sound.pause).toHaveBeenCalledOnce();
    expect(other.pause).not.toHaveBeenCalled();
  });

  it("retires a pending group marker even before a sound has started loading", async () => {
    const requests = await hold();
    controller.toggleMute("group:101", true, "6");
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce(poll([first, mention]));
    await vi.advanceTimersByTimeAsync(4000);
    expect(requests).toHaveLength(0);
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce(page("101", [recalled, mention]));
    await controller.loadConversation();
    vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ok: true, accountId: "test-account", upstream: upstreamOk,
      contacts: [{ ...contacts[0], groupNotificationSetting: "6", groupNotices: { "1014": "特别提醒", "1015": "特别提醒" } }, contacts[1]] });
    await controller.refreshContacts();
    expect(requests).toHaveLength(1);
    expect(toasts.mock.calls.at(-1)?.[0].body).toContain("message-1015");
  });

  it.each(["401", "cached expiry", "logout", "switch", "stop", "sound off"])(
    "aborts the outstanding media load on %s", async action => {
      const [sound] = await hold(first);
      if (action === "401") {
        vi.mocked(transport.fetchPoll).mockRejectedValueOnce(new transport.ImTransportError("expired", 401, "SESSION_MISSING"));
        await vi.advanceTimersByTimeAsync(4000);
        expect(controller.getSnapshot().toastSession).toBeNull();
      } else if (action === "cached expiry") {
        vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ok: true, accountId: "test-account", contacts,
          upstream: { ...upstreamOffline, error: { code: "SESSION_EXPIRED", message: "expired" } } });
        await controller.refreshContacts();
      } else if (action === "stop") controller.stop();
      else if (action === "sound off") controller.configure({ settings: { ...settings, soundEnabled: false }, onToast: toasts });
      else controller.sessionChanged(action === "logout");
      expect(sound.pause).toHaveBeenCalledOnce();
      expect(sound.src).toBe("");
      expect(sound.load).toHaveBeenCalledOnce();
    }
  );

  it.each(["DND", "mentions only", "mute", "recall"])("rechecks only the affected sounds on %s", async action => {
    const requests = await hold(first, mention);
    if (action === "recall") {
      vi.mocked(transport.fetchPoll).mockResolvedValueOnce(poll([{ ...first, kind: "recalled" }, mention]));
      await vi.advanceTimersByTimeAsync(4000);
    } else if (action === "mute") controller.toggleMute("group:101", true);
    else controller.configure({ settings: { ...settings, doNotDisturb: action === "DND", notifyOnMentionOnly: action === "mentions only" }, onToast: toasts });
    expect(requests.map(sound => sound.src)).toEqual(["", "/message.wav"]);
    controller.configure({ settings, onToast: toasts });
    controller.toggleMute("group:101", false);
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce(poll([first, mention, message("1016", 13)]));
    await vi.advanceTimersByTimeAsync(4000);
    expect(requests).toHaveLength(3);
    expect(requests[2].src).toBe("/message.wav");
  });

  it("keeps explicit previews independent of group rules but cancels them when sound is disabled", async () => {
    const requests = await hold(mention);
    controller.previewSound();
    controller.toggleMute("group:101", true, "5"); // Custom red packets only, no mentions.
    expect(requests.map(sound => sound.src)).toEqual(["", "/message.wav"]);
    controller.configure({ settings: { ...settings, soundEnabled: false }, onToast: toasts });
    expect(requests[1].src).toBe("");
    controller.configure({ settings, onToast: toasts });
    controller.previewSound();
    expect(requests[2].src).toBe("/message.wav");
    controller.sessionChanged(true);
    expect(requests[2].src).toBe("");
  });

  it("rejects a late poll from an expired session and plays the next live arrival after recovery", async () => {
    const requests = await hold(first);
    const late = deferred<transport.PollResponse>();
    vi.mocked(transport.fetchPoll).mockReturnValueOnce(late.promise);
    await vi.advanceTimersByTimeAsync(4000);
    vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ok: true, accountId: "test-account", contacts,
      upstream: { ...upstreamOffline, error: { code: "SESSION_EXPIRED", message: "expired" } } });
    await controller.refreshContacts();
    await controller.refreshContacts();
    late.resolve(poll([mention]));
    await vi.advanceTimersByTimeAsync(0);
    expect(requests.map(sound => sound.src)).toEqual([""]);
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce(poll([mention, message("1016", 13)]));
    await vi.advanceTimersByTimeAsync(4000);
    expect(requests.map(sound => sound.src)).toEqual(["", "/message.wav"]);
  });
});

describe("Astro state-machine acceptance", () => {
  it("keeps retry results inside the gap and preserves a concurrently loaded older page", async () => {
    const gap = { before: "1040", head: "1059", stalled: true };
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account",
      conversationKey: "group:101", newMessages: [message("1059", 12)], upstream: upstreamOk,
      backfill: { messages: [], resumeAfter: "1013", gap } });
    await vi.advanceTimersByTimeAsync(4000);
    const retry = deferred<transport.MessagesResponse>();
    vi.mocked(transport.fetchMessages).mockReturnValueOnce(retry.promise)
      .mockResolvedValueOnce({ ...page("101", [message("98", 9)]), nextCursor: "98" });
    const pending = controller.retryPollGap();
    await controller.loadHistory();
    retry.resolve({ ...page("101", [message("97", 8), message("1013"), message("1039", 11)]), nextCursor: "97" });
    await pending;
    expect(controller.getSnapshot().conversations["group:101"]).toMatchObject({
      nextCursor: "98", messages: [{ id: "98" }, { id: "1013" }, { id: "1039" }, { id: "1059" }],
    });
    expect(transport.fetchPoll).toHaveBeenCalledTimes(1);
    expect(toasts).toHaveBeenCalledTimes(1);
  });

  it.each(["switch", "reopen", "logout"])("ignores a late gap retry after %s", async action => {
    const gap = { before: "1040", head: "1059", stalled: true };
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account",
      conversationKey: "group:101", newMessages: [message("1059", 11)], upstream: upstreamOk,
      backfill: { messages: [], resumeAfter: "1013", gap } });
    await vi.advanceTimersByTimeAsync(4000);
    const retry = deferred<transport.MessagesResponse>();
    vi.mocked(transport.fetchMessages).mockReturnValueOnce(retry.promise);
    const pending = controller.retryPollGap();
    expect(transport.fetchMessages).toHaveBeenLastCalledWith(expect.objectContaining({ maxMid: "1040" }));
    if (action === "logout") controller.sessionChanged(true);
    else {
      await controller.selectConversation("group:202");
      if (action === "reopen") {
        vi.spyOn(transport, "fetchTimelineWindow").mockResolvedValueOnce({ revision: "1", messages: [message("1013"), message("1059")] });
        vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("101", [message("1059")]), nextCursor: "1040" });
        await controller.selectConversation("group:101");
        expect(controller.getSnapshot().conversations["group:101"]).toMatchObject({
          pollGap: gap, retryingGap: false, messages: [{ id: "1013" }, { id: "1059" }],
        });
      }
    }
    const current = controller.getSnapshot();
    retry.resolve({ ...page("101", [message("1039")]), nextCursor: "1039" });
    await pending;
    expect(controller.getSnapshot()).toBe(current);
  });

  it("keeps a stalled history retry through a healthy poll and reuses its cursor on demand", async () => {
    vi.mocked(transport.fetchMessages).mockRejectedValueOnce(new transport.ImTransportError(
      "history stalled", 503, "HISTORY_UNAVAILABLE"));
    await controller.loadHistory();
    await vi.advanceTimersByTimeAsync(8000);
    const view = () => controller.getSnapshot().conversations["group:101"];
    expect(view()).toMatchObject({ historyError: "history stalled", error: null, nextCursor: "99", hasMoreHistory: true });
    expect(transport.fetchMessages).toHaveBeenCalledTimes(2);
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("101", [message("98")]), nextCursor: "98" });
    await controller.loadHistory();
    expect(transport.fetchMessages).toHaveBeenLastCalledWith(expect.objectContaining({ maxMid: "99" }));
    expect(view()).toMatchObject({ error: null, nextCursor: "98" });
    expect(view().historyError).toBeUndefined();
  });

  it("restores paging from a poll after opening an empty conversation", async () => {
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("202", []), hasMore: false, nextCursor: null });
    await controller.selectConversation("group:202");
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account",
      conversationKey: "group:202", newMessages: [message("2024", 9), message("2023", 10)],
      olderCursor: "2022", upstream: upstreamOk });
    await vi.advanceTimersByTimeAsync(8000);
    expect(transport.fetchPoll).toHaveBeenLastCalledWith(expect.objectContaining({ after: "2024" }));
    await controller.loadHistory();
    expect(transport.fetchMessages).toHaveBeenLastCalledWith(expect.objectContaining({ maxMid: "2022" }));
  });

  it("does not bridge a poll gap with an offline snapshot or a repeated head on re-entry", async () => {
    const head = [message("1040", 11)];
    const poll = { ok: true as const, accountId: "test-account", conversationKey: "group:101" as const };
    vi.mocked(transport.fetchPoll)
      .mockResolvedValueOnce({ ...poll, newMessages: [message("1013"), ...head], upstream: upstreamOffline })
      .mockResolvedValueOnce({ ...poll, newMessages: head, upstream: upstreamOk,
        backfill: { messages: [], resumeAfter: "1013" } });
    await vi.advanceTimersByTimeAsync(8000);
    expect(transport.fetchPoll).toHaveBeenLastCalledWith(expect.objectContaining({ after: "1013" }));
    await controller.selectConversation("group:202");
    vi.spyOn(transport, "fetchTimelineWindow").mockResolvedValueOnce({ revision: "1", messages: head });
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("101", head), nextCursor: "1040" });
    await controller.selectConversation("group:101");
    await controller.loadHistory();
    expect(transport.fetchMessages).toHaveBeenLastCalledWith(expect.objectContaining({ maxMid: "1040" }));
  });

  it("does not refetch initial messages on unrelated renders or read acknowledgement", async () => {
    await controller.acknowledge();
    await vi.advanceTimersByTimeAsync(0);
    expect(transport.fetchMessages).toHaveBeenCalledTimes(1);
    expect(transport.postRead).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(0);
  });

  it("keeps new unread while an older read confirmation is pending", async () => {
    const pending = deferred<transport.ReadResponse>();
    vi.mocked(transport.postRead).mockReturnValueOnce(pending.promise);
    const reading = controller.acknowledge();
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account", conversationKey: "group:101", newMessages: [{ ...message("1014", 11), group_chat_xinfo: { at: 1 } }], upstream: upstreamOk });
    await vi.advanceTimersByTimeAsync(4000);
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(4);
    pending.resolve(acknowledgement("101"));
    await reading;
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(1);
    expect(controller.getSnapshot().contacts[0].hasMention).toBe(true);
    await controller.acknowledge();
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(0);
    expect(controller.getSnapshot().contacts[0].hasMention).toBe(false);
    expect(transport.postRead).toHaveBeenCalledTimes(2);
  });

  it("waits for the latest foreground refresh even when the list is unchanged", async () => {
    const stale = deferred<transport.ContactsResponse>();
    const latest = deferred<transport.ContactsResponse>();
    vi.mocked(transport.fetchContacts).mockReturnValueOnce(stale.promise).mockReturnValueOnce(latest.promise);
    const list = { ok: true as const, accountId: "test-account", contacts, upstream: upstreamOk };
    visibilityDocument.dispatchEvent(new Event("visibilitychange"));
    expect(controller.getSnapshot().readVerification).toBe("checking");
    const refresh = controller.refreshContacts();
    stale.resolve(list);
    await vi.advanceTimersByTimeAsync(0);
    await controller.acknowledge();
    await controller.markCurrentConversationAsRead();
    expect(transport.postRead).not.toHaveBeenCalled();
    const waiting = controller.getSnapshot();
    latest.resolve(list);
    await refresh;
    expect(controller.getSnapshot()).not.toBe(waiting);
    expect(controller.getSnapshot().readVerification).toBeNull();
    await controller.acknowledge();
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenCalledTimes(1);
    expect(transport.postRead).toHaveBeenCalledWith(expect.objectContaining({ expectedAccountId: "test-account", id: "101" }));
  });

  it("keeps reads paused through a failed refresh and an offline list, then uses the new selection", async () => {
    vi.mocked(transport.fetchContacts).mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ ok: true, accountId: "test-account", contacts, upstream: upstreamOffline });
    visibilityDocument.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getSnapshot().readVerification).toBe("failed");
    await controller.acknowledge();
    await controller.refreshContacts();
    expect(controller.getSnapshot().readVerification).toBe("failed");
    await controller.selectConversation("group:202");
    await controller.markCurrentConversationAsRead();
    expect(transport.postRead).not.toHaveBeenCalled();
    await controller.refreshContacts();
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenCalledTimes(1);
    expect(transport.postRead).toHaveBeenCalledWith(expect.objectContaining({ id: "202" }));
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(3);
  });

  it("requires loaded messages before acknowledging an unread summary", async () => {
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce(page("101", []));
    await controller.loadConversation();
    await controller.acknowledge();
    await controller.markCurrentConversationAsRead();
    expect(transport.postRead).not.toHaveBeenCalled();
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(3);
    await controller.loadConversation();
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenCalledOnce();
  });

  it("keeps an independently notified preview unread across a switch until the body arrives", async () => {
    await controller.acknowledge();
    vi.mocked(transport.postRead).mockClear();
    const target = { ...message("1015", 12), sender_id: 202 };
    const older = message("1014", 11);
    vi.mocked(transport.fetchContacts).mockResolvedValue({ ok: true, accountId: "test-account", upstream: upstreamOk,
      contacts: [{ ...contacts[0], message: target, unread_count: 1 }, contacts[1]] });
    await controller.refreshContacts();
    const poll = { ok: true as const, accountId: "test-account", conversationKey: "group:101" as const,
      upstream: upstreamOk, readMid: "1014" };
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ...poll, newMessages: [older],
      leadingPreview: { ...target, summaryOnly: true } });
    await vi.advanceTimersByTimeAsync(4000);
    expect(toasts).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: expect.stringContaining("1015") }));
    await controller.selectConversation("group:202");
    expect(controller.getSnapshot().contacts[0]).toMatchObject({ unread_count: 1, message: { id: "1015" } });
    const counts: number[] = [];
    const unsubscribe = controller.subscribe(() => counts.push(controller.getSnapshot().contacts[0].unread_count));
    vi.spyOn(transport, "fetchTimelineWindow").mockResolvedValueOnce({ revision: "1", messages: [message("1013"), older] });
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce(page("101", [older]));
    await controller.selectConversation("group:101");
    unsubscribe();
    expect(new Set(counts)).toEqual(new Set([1]));
    await controller.acknowledge();
    expect(transport.postRead).not.toHaveBeenCalled();
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ...poll, newMessages: [older, target] });
    await vi.advanceTimersByTimeAsync(4000);
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(1);
    expect(toasts).toHaveBeenCalledOnce();
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenCalledOnce();
  });

  it.each(["rollback", "body"])("waits to acknowledge a leading active preview until %s", async outcome => {
    const latest = message("1015", 12);
    const refresh = async (preview: WeiboMessage) => {
      vi.mocked(transport.fetchContacts).mockResolvedValue({ ok: true, accountId: "test-account",
        contacts: [{ ...contacts[0], message: preview }, contacts[1]], upstream: upstreamOk });
      await controller.refreshContacts();
    };
    await refresh(latest);
    const previous = message("1014", 11);
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account",
      conversationKey: "group:101", newMessages: [previous], upstream: upstreamOk });
    await vi.advanceTimersByTimeAsync(4000);
    await controller.acknowledge();
    expect(transport.postRead).not.toHaveBeenCalled();
    expect(toasts).toHaveBeenCalledOnce();
    if (outcome === "rollback") {
      await refresh(previous);
    } else {
      const poll = { ok: true as const, accountId: "test-account", conversationKey: "group:101" as const, newMessages: [latest] };
      vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ...poll, upstream: upstreamOffline })
        .mockResolvedValueOnce({ ...poll, upstream: upstreamOk });
      await vi.advanceTimersByTimeAsync(4000);
      await controller.acknowledge();
      expect(transport.postRead).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(4000);
    }
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenCalledOnce();
  });

  it("keeps an unread mention until a healthy latest page covers the missing body", async () => {
    const target = { ...message("2023"), group_chat_xinfo: { at: 1 } };
    vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ok: true, accountId: "test-account", upstream: upstreamOk,
      contacts: [contacts[0], { ...contacts[1], hasMention: true }] });
    await controller.refreshContacts();
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("202", [message("2020")]), upstream: upstreamOffline });
    await controller.selectConversation("group:202");
    const poll = async (newMessages: WeiboMessage[], upstream = upstreamOk) => {
      vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account",
        conversationKey: "group:202", newMessages, upstream });
      await vi.advanceTimersByTimeAsync(4000);
    };
    await controller.acknowledge();
    await controller.markCurrentConversationAsRead();
    await poll([message("2021"), { ...target, summaryOnly: true }]);
    await controller.acknowledge();
    await poll([{ ...target, text: "", content: "" }]);
    await controller.acknowledge();
    await poll([target], upstreamOffline);
    await controller.acknowledge();
    expect(transport.postRead).not.toHaveBeenCalled();
    await poll([target]);
    expect(controller.getSnapshot().contacts[1]).toMatchObject({ unread_count: 5, hasMention: true });
    expect(toasts).not.toHaveBeenCalled();
    await controller.acknowledge();
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenCalledOnce();
    expect(controller.getSnapshot().contacts[1]).toMatchObject({ unread_count: 0, hasMention: false });
  });

  it("distinguishes a mention badge without content from a textless attachment", async () => {
    const empty = { ...message("2023"), content: "", text: "", group_chat_xinfo: { at: 1 } };
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce(page("202", [empty]));
    await controller.selectConversation("group:202");
    await controller.acknowledge();
    expect(transport.postRead).not.toHaveBeenCalled();
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account",
      conversationKey: "group:202", newMessages: [{ ...empty, media_type: 1, fids: ["123"] }], upstream: upstreamOk });
    await vi.advanceTimersByTimeAsync(4000);
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenCalledOnce();
  });

  it.each(["test-account", "other"])("ignores a late receipt after signing back in as %s", async accountId => {
    const pending = deferred<transport.ReadResponse>();
    vi.mocked(transport.postRead).mockReturnValueOnce(pending.promise);
    const reading = controller.acknowledge();
    controller.sessionChanged(true);
    vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ok: true, accountId, upstream: upstreamOk,
      contacts: [{ ...contact("101", 7), hasMention: true }] });
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("101"), accountId });
    controller.sessionChanged();
    await vi.advanceTimersByTimeAsync(0);
    const current = controller.getSnapshot();
    pending.resolve(acknowledgement("101"));
    await reading;
    expect(controller.getSnapshot()).toBe(current);
    expect(current.contacts[0]).toMatchObject({ unread_count: 7, hasMention: true });
    vi.mocked(transport.postRead).mockResolvedValueOnce({ ...acknowledgement("101"), accountId });
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenLastCalledWith(expect.objectContaining({ expectedAccountId: accountId }));
    expect(controller.getSnapshot().contacts[0]).toMatchObject({ unread_count: 0, hasMention: false });
  });

  it("does not resurrect old unread from a stale contacts response", async () => {
    const pending = deferred<transport.ContactsResponse>();
    vi.mocked(transport.fetchContacts).mockReturnValueOnce(pending.promise);
    const refreshing = controller.refreshContacts();
    await controller.acknowledge();
    pending.resolve({ ok: true, accountId: "test-account", contacts, upstream: upstreamOk });
    await refreshing;
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(0);
  });

  it("ignores late read A when B is selected", async () => {
    const pending = deferred<transport.ReadResponse>();
    vi.mocked(transport.postRead).mockReturnValueOnce(pending.promise);
    const reading = controller.acknowledge();
    controller.selectConversation("group:202");
    await vi.advanceTimersByTimeAsync(0);
    pending.resolve(acknowledgement("101"));
    await reading;
    expect(controller.getSnapshot().selectedKey).toBe("group:202");
    expect(controller.getSnapshot().contacts[1].unread_count).toBe(5);
  });

  it("keeps only the recovered exact quote inside loaded history without replaying a mention", async () => {
    const target = { ...message("2021", 8), group_chat_xinfo: { at: 1 } };
    const reply = { ...message("2023"), quote: { id: String(target.id), text: "original", sender: "" } };
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("202", [reply]), nextCursor: "2023" })
      .mockResolvedValueOnce({ ...page("202", [message("2020", 7), message("2022", 9)]), nextCursor: "2020" });
    await controller.selectConversation("group:202");
    await controller.loadHistory();
    const before = controller.getSnapshot().contacts;
    const probe = vi.spyOn(transport, "fetchQuoteRecord").mockResolvedValueOnce({ messages: [] })
      .mockResolvedValue({ messages: [message("2019", 6), target] });
    const locate = () => controller.locateQuote(reply, new AbortController().signal, vi.fn());
    expect(await locate()).toBe("2021");
    expect(controller.getSnapshot().conversations["group:202"]).toMatchObject({
      messages: [{ id: "2020" }, target, { id: "2022" }, { id: "2023" }],
      nextCursor: "2020", pollAfter: "2023", hasMoreHistory: true,
    });
    expect(await locate()).toBe("2021");
    expect(probe).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().contacts).toBe(before);
    expect(toasts).not.toHaveBeenCalled();
    expect(transport.postRead).not.toHaveBeenCalled();
    expect(transport.fetchPoll).not.toHaveBeenCalled();
  });

  it.each([true, false])("retains each explicitly visited exact quote (second target in context: %s)", async inContext => {
    const first = message("1", 1);
    const target = { ...message("2", 2), group_chat_xinfo: { at: 1 } };
    const middle = { ...message("3", 3), quote: { id: "2", text: "second", sender: "" } };
    const reply = { ...message("4", 4), quote: { id: "3", text: "third", sender: "" } };
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("202", [first, reply]), nextCursor: "1" });
    await controller.selectConversation("group:202");
    const view = () => controller.getSnapshot().conversations["group:202"];
    const before = controller.getSnapshot().contacts;
    const reading = inContext ? [first, target, middle, reply] : [first, middle, reply];
    const probe = vi.spyOn(transport, "fetchQuoteRecord").mockImplementation(async (_, __, id, upstream) =>
      ({ messages: !upstream ? [] : id === "3" ? reading.slice(0, -1) : [first, target] }));
    const locate = (source: WeiboMessage, interval?: WeiboMessage[]) =>
      controller.locateQuote(source, new AbortController().signal, vi.fn(), interval);

    expect(await locate(reply)).toBe("3");
    expect(view().messages).toEqual([first, middle, reply]);
    expect(await locate(middle, reading)).toBe("2");
    expect(view()).toMatchObject({ messages: [first, target, middle, reply], nextCursor: "1", pollAfter: "4" });
    const recovered = view();
    expect(await locate(middle)).toBe("2");
    expect(view()).toBe(recovered);
    expect(probe.mock.calls.map(([, , id, upstream]) => [id, upstream])).toEqual(inContext
      ? [["3", false], ["3", true]] : [["3", false], ["3", true], ["2", false], ["2", true]]);
    expect(controller.getSnapshot().contacts).toBe(before);
    expect(toasts).not.toHaveBeenCalled();
    expect(transport.postRead).not.toHaveBeenCalled();
  });

  it("keeps a recovered quote in the exhausted history across a pending poll and re-entry", async () => {
    const rows = Array.from({ length: 24 }, (_, i) => message(String(i + 1), i + 1));
    const [first, target, middle, reply] = rows;
    target.group_chat_xinfo = { at: 1 };
    middle.quote = { id: "2", text: "second", sender: "" };
    reply.quote = { id: "3", text: "third", sender: "" };
    const head = { ...page("202", rows.slice(4)), nextCursor: "5" };
    const fetch = vi.mocked(transport.fetchMessages).mockResolvedValueOnce(head)
      .mockResolvedValueOnce({ ...page("202", [first, middle, reply]), nextCursor: "1", hasMore: false });
    await controller.selectConversation("group:202");
    await controller.loadHistory();
    fetch.mockClear();
    const pending = deferred<transport.PollResponse>();
    vi.mocked(transport.fetchPoll).mockReturnValueOnce(pending.promise);
    await vi.advanceTimersByTimeAsync(4000);
    expect(transport.fetchPoll).toHaveBeenCalledTimes(1);

    const probe = vi.spyOn(transport, "fetchQuoteRecord").mockResolvedValueOnce({ messages: [] })
      .mockResolvedValueOnce({ messages: [target] });
    const locate = (row: WeiboMessage) => controller.locateQuote(row, new AbortController().signal, vi.fn());
    expect(await locate(reply)).toBe("3");
    expect(await locate(middle)).toBe("2");
    pending.resolve({ ok: true, accountId: "test-account", conversationKey: "group:202",
      newMessages: [], upstream: upstreamOk });
    await vi.advanceTimersByTimeAsync(0);
    const view = () => controller.getSnapshot().conversations["group:202"];
    expect(view()).toMatchObject({ messages: rows, nextCursor: "1", hasMoreHistory: false, pollAfter: "24" });
    expect(fetch).not.toHaveBeenCalled();

    const read = vi.spyOn(transport, "fetchTimelineWindow").mockImplementation(async (_, key, ids) => ({
      revision: "1", messages: key === "group:202" ? rows.filter(row => ids.includes(String(row.id))) : [message("1013")],
    }));
    await controller.selectConversation("group:101");
    fetch.mockResolvedValueOnce(head);
    await controller.selectConversation("group:202");
    expect(read).toHaveBeenLastCalledWith("test-account", "group:202", rows.map(row => row.id), expect.any(AbortSignal));
    expect(view().messages).toEqual(rows);
    expect(await locate(middle)).toBe("2");
    expect(probe).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().contacts[1].unread_count).toBe(5);
    expect(toasts).not.toHaveBeenCalled();
    expect(transport.postRead).not.toHaveBeenCalled();
  });

  it("refreshes loaded quote neighbours without importing a second hole or an unvisited quote", async () => {
    const rows = Array.from({ length: 301 }, (_, i) => message(String(i + 1), i + 1));
    const reply = rows[298], target = rows[244];
    reply.quote = { id: "245", text: "target", sender: "" };
    target.quote = { id: "240", text: "nested", sender: "" };
    const loaded = rows.filter(row => !["240", "244", "245"].includes(String(row.id)));
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("101", loaded), nextCursor: "1" });
    await controller.loadConversation();
    const view = () => controller.getSnapshot().conversations["group:101"];
    const before = controller.getSnapshot().contacts;
    const corrected = { ...rows[240], content: "corrected" };
    const recalled = { ...rows[242], sender_screen_name: "original sender", content: "saved before recall",
      kind: "recalled" as const, isRecalled: true, hasRecallArchive: true };
    const records = rows.slice(225, 245).filter(row => row.id !== "242").map(row =>
      row.id === "241" ? corrected : row.id === "243" ? recalled : { ...row });
    vi.spyOn(transport, "fetchQuoteRecord").mockResolvedValueOnce({ messages: [] }).mockResolvedValueOnce({ messages: records });
    vi.mocked(transport.fetchPoll).mockResolvedValue({ ...page("101"), newMessages: rows.slice(-20) });
    expect(await controller.locateQuote(reply, new AbortController().signal, vi.fn())).toBe("245");
    const expected = rows.filter(row => row.id !== "240" && row.id !== "244").map(row =>
      row.id === "241" ? corrected : row.id === "243" ? recalled : row);
    for (const delay of [0, 4000, 4000]) {
      await vi.advanceTimersByTimeAsync(delay);
      expect(view().messages).toEqual(expected);
      expect(view().messages.find(row => row.id === "242")).toBe(rows[241]);
      expect(view()).toMatchObject({ nextCursor: "1", pollAfter: "301", backfillRevision: 1 });
    }
    expect(transport.fetchPoll).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().contacts).toBe(before);
    expect(transport.postRead).not.toHaveBeenCalled();
    expect(toasts).not.toHaveBeenCalled();
  });

  it.each(["latest", "backfill", "search"].flatMap(path => [true, false].map(quoteFirst => ({ path, quoteFirst }))))(
    "protects newer rows across overlapping quote and $path reads (quote first: $quoteFirst)", async ({ path, quoteFirst }) => {
      const first = message("1010", 7), second = message("1011", 8), target = message("1012", 9);
      const reply = { ...message("1013"), quote: { id: "1012", text: "target", sender: "" } };
      vi.mocked(transport.fetchMessages).mockResolvedValueOnce(page("101", [first, second, reply]));
      await controller.loadConversation();
      const key = "group:101";
      const corrected = { ...first, content: "current" };
      const archived = { ...second, kind: "recalled" as const, isRecalled: true, hasRecallArchive: true };
      const stale = [{ ...first, content: "stale" }, { ...second, content: "superseded" }];
      const fresh = [corrected, archived];
      vi.spyOn(transport, "fetchTimelineWindow").mockResolvedValue({ revision: "2", messages: fresh });
      const poll = deferred<transport.PollResponse>();
      if (path !== "search") {
        vi.mocked(transport.fetchPoll).mockReturnValueOnce(poll.promise);
        await vi.advanceTimersByTimeAsync(4000);
      }
      const quote = deferred<{ messages: WeiboMessage[] }>();
      vi.spyOn(transport, "fetchQuoteRecord").mockReturnValueOnce(quote.promise);
      const locating = controller.locateQuote(reply, new AbortController().signal, vi.fn());
      const deliver = async () => {
        const rows = quoteFirst ? stale : fresh;
        if (path === "search") {
          controller.reconcileSearchWindow("test-account", key, new Map([[first, rows[0]], [second, rows[1]]]));
        } else {
          poll.resolve({ ...page("101"), newMessages: path === "latest" ? [...rows, reply] : [reply],
            ...(path === "backfill" && { backfill: { messages: rows, resumeAfter: "1013" } }) });
        }
        await vi.advanceTimersByTimeAsync(0);
      };
      if (!quoteFirst) await deliver();
      quote.resolve({ messages: [...(quoteFirst ? fresh : stale), target] });
      expect(await locating).toBe("1012");
      if (quoteFirst) await deliver();
      expect(controller.getSnapshot().conversations[key].messages).toEqual([...fresh, target, reply]);
      expect(transport.postRead).not.toHaveBeenCalled();
      expect(toasts).not.toHaveBeenCalled();
    });

  it.each(["latest", "backfill"].flatMap(path => [true, false].map(quoteFirst => ({ path, quoteFirst }))))(
    "rechecks only conflicting quote neighbours when a name change wins delivery ($path, quote first: $quoteFirst)",
    async ({ path, quoteFirst }) => {
      const a = message("241", 1), b = message("243", 2), target = message("245", 3);
      const reply = { ...message("249", 4), quote: { id: "245", text: "target", sender: "" } };
      const head = message("255", 5);
      vi.mocked(transport.fetchMessages).mockResolvedValueOnce(page("101", [a, b, reply, head]));
      await controller.loadConversation();
      const named = [a, b].map(row => ({ ...row, sender_screen_name: "updated name" }));
      const saved = [{ ...a, content: "corrected" }, { ...named[1], kind: "recalled" as const,
        isRecalled: true, hasRecallArchive: true }];
      const read = vi.spyOn(transport, "fetchTimelineWindow").mockResolvedValue({ messages: saved, revision: "2" });
      const quote = deferred<{ messages: WeiboMessage[] }>(), poll = deferred<transport.PollResponse>();
      vi.spyOn(transport, "fetchQuoteRecord").mockReturnValueOnce(quote.promise);
      vi.mocked(transport.fetchPoll).mockReturnValueOnce(poll.promise);
      await vi.advanceTimersByTimeAsync(4000);
      const lookup = controller.locateQuote(reply, new AbortController().signal, vi.fn());
      const deliverQuote = async () => {
        quote.resolve({ messages: [...(quoteFirst ? named : saved), message("244"), target] });
        expect(await lookup).toBe("245");
      };
      const deliverPoll = async () => {
        const rows = quoteFirst ? saved : named;
        poll.resolve({ ...page("101"), newMessages: path === "latest" ? [...rows, head] : [head],
          ...(path === "backfill" && { backfill: { messages: rows, resumeAfter: "255" } }) });
        await vi.advanceTimersByTimeAsync(0);
      };
      await (quoteFirst ? deliverQuote() : deliverPoll());
      expect(read).not.toHaveBeenCalled();
      await (quoteFirst ? deliverPoll() : deliverQuote());
      expect(read).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledWith("test-account", "group:101", ["241", "243"], expect.any(AbortSignal));
      expect(controller.getSnapshot().conversations["group:101"]).toMatchObject({
        messages: [...saved, target, reply, head], nextCursor: "99", pollAfter: "255",
      });
      expect(transport.postRead).not.toHaveBeenCalled();
      expect(toasts).not.toHaveBeenCalled();
    });

  it.each(["local", "omitted", "replaced", "cancel", "switch", "change account"])(
    "uses a conflicting quote neighbour only while its local check still applies (%s)", async action => {
      const key = "group:101";
      const head = message("1013"), named = { ...head, sender_screen_name: "new name" };
      const reply = { ...message("1015", 12), quote: { id: "1014", text: "target", sender: "" } };
      const task = new AbortController();
      const quote = deferred<{ messages: WeiboMessage[] }>();
      vi.spyOn(transport, "fetchQuoteRecord").mockReturnValueOnce(quote.promise);
      const local = deferred<Awaited<ReturnType<typeof transport.fetchTimelineWindow>>>();
      const read = vi.spyOn(transport, "fetchTimelineWindow").mockReturnValueOnce(local.promise);
      const locating = controller.locateQuote(reply, task.signal, vi.fn(), [reply]);
      vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ...page("101"), newMessages: [named] });
      await vi.advanceTimersByTimeAsync(4000);
      quote.resolve({ messages: [{ ...head, content: "quote" }, message("1014", 11)] });
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledWith("test-account", key, ["1013"], task.signal);
      await controller.acknowledge();
      expect(transport.postRead).not.toHaveBeenCalled();

      const saved = { ...head, content: "committed" }, later = { ...head, content: "later" };
      if (action === "cancel") task.abort();
      if (action === "switch") await controller.selectConversation("group:202");
      if (action === "change account") controller.sessionChanged(true);
      if (action === "replaced") {
        const current = controller.getSnapshot().conversations[key].messages[0];
        controller.reconcileSearchWindow("test-account", key, new Map([[current, later]]));
      }
      const before = controller.getSnapshot();
      local.resolve({ messages: action === "omitted" ? [] : [saved], revision: "3" });
      if (["cancel", "switch", "change account"].includes(action)) {
        expect(await locating).toBeNull();
        expect(controller.getSnapshot()).toBe(before);
      } else {
        expect(await locating).toBe("1014");
        const expected = action === "local" ? saved : action === "omitted" ? named : later;
        expect(controller.getSnapshot().conversations[key].messages).toEqual([expected]);
      }
      expect(read).toHaveBeenCalledOnce();
      expect(transport.postRead).not.toHaveBeenCalled();
    });

  it("ignores a missing exact target and cannot roll back a second lookup with a late page", async () => {
    const row = message("1010", 7), target = message("1012", 9);
    const reply = { ...message("1013"), quote: { id: "1012", text: "target", sender: "" } };
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce(page("101", [row, reply]));
    await controller.loadConversation();
    const stale = { ...row, content: "stale" }, fresh = { ...row, content: "current" };
    const late = deferred<{ messages: WeiboMessage[] }>();
    vi.spyOn(transport, "fetchTimelineWindow").mockResolvedValue({ revision: "2", messages: [fresh] });
    vi.spyOn(transport, "fetchQuoteRecord").mockResolvedValueOnce({ messages: [] })
      .mockResolvedValueOnce({ messages: [stale] }).mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({ messages: [fresh, target] });
    const locate = () => controller.locateQuote(reply, new AbortController().signal, vi.fn());
    expect(await locate()).toBeNull();
    expect(controller.getSnapshot().conversations["group:101"].messages).toEqual([row, reply]);
    const pending = locate();
    expect(await locate()).toBe("1012");
    late.resolve({ messages: [stale, target] });
    await pending;
    expect(controller.getSnapshot().conversations["group:101"].messages).toEqual([fresh, target, reply]);
  });

  it("keeps a saved recall and an omitted row when an exact quote page has only a notice", async () => {
    const archived = { ...message("1010", 7), kind: "recalled" as const, isRecalled: true, hasRecallArchive: true };
    const omitted = message("1011", 8), target = message("1012", 9);
    const reply = { ...message("1013"), quote: { id: "1012", text: "target", sender: "" } };
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce(page("101", [archived, omitted, reply]));
    await controller.loadConversation();
    vi.spyOn(transport, "fetchQuoteRecord").mockResolvedValueOnce({
      messages: [{ ...archived, content: "", hasRecallArchive: false }, target],
    });
    expect(await controller.locateQuote(reply, new AbortController().signal, vi.fn())).toBe("1012");
    expect(controller.getSnapshot().conversations["group:101"].messages).toEqual([archived, omitted, target, reply]);
  });

  it("waits for a matching latest page when a quote in a separate window updates the live head", async () => {
    const head = message("1013");
    const recalled = { ...head, kind: "recalled" as const, isRecalled: true, hasRecallArchive: true };
    const reply = { ...message("1015", 12), quote: { id: "1014", text: "target", sender: "" } };
    vi.spyOn(transport, "fetchTimelineWindow").mockResolvedValue({ revision: "2", messages: [recalled] });
    const poll = deferred<transport.PollResponse>();
    vi.mocked(transport.fetchPoll).mockReturnValueOnce(poll.promise);
    await vi.advanceTimersByTimeAsync(4000);
    vi.spyOn(transport, "fetchQuoteRecord").mockResolvedValueOnce({ messages: [recalled, message("1014", 11)] });
    expect(await controller.locateQuote(reply, new AbortController().signal, vi.fn(), [reply])).toBe("1014");
    poll.resolve({ ...page("101"), newMessages: [head] });
    await vi.advanceTimersByTimeAsync(0);
    await controller.acknowledge();
    expect(controller.getSnapshot().conversations["group:101"].messages).toEqual([recalled]);
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(3);
    expect(transport.postRead).not.toHaveBeenCalled();
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ...page("101"), newMessages: [recalled] });
    await vi.advanceTimersByTimeAsync(4000);
    expect(transport.postRead).not.toHaveBeenCalled();
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenCalledOnce();
  });

  it("leaves an exact quote below the loaded history cursor on its separate timeline", async () => {
    const reply = { ...message("1013"), quote: { id: "98", text: "older", sender: "" } };
    vi.spyOn(transport, "fetchQuoteRecord").mockResolvedValue({ messages: [message("98", 1)] });
    const before = controller.getSnapshot();
    expect(before.conversations["group:101"].nextCursor).toBe("99");
    expect(await controller.locateQuote(reply, new AbortController().signal, vi.fn())).toBe("98");
    expect(controller.getSnapshot()).toBe(before);
  });

  it.each(["cancel", "switch", "change account"])("discards a late exact quote after %s", async action => {
    const reply = { ...message("1013"), quote: { id: "1011", text: "original", sender: "" } };
    const pending = deferred<Awaited<ReturnType<typeof transport.fetchQuoteRecord>>>();
    vi.spyOn(transport, "fetchQuoteRecord").mockReturnValueOnce(pending.promise);
    const task = new AbortController();
    const locating = controller.locateQuote(reply, task.signal, vi.fn());
    if (action === "cancel") task.abort();
    if (action === "switch") await controller.selectConversation("group:202");
    if (action === "change account") {
      vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ok: true, accountId: "other", contacts, upstream: upstreamOk });
      vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("101"), accountId: "other" });
      await controller.refreshContacts();
      await vi.advanceTimersByTimeAsync(0);
      expect(controller.getSnapshot().accountId).toBe("other");
    }
    const current = controller.getSnapshot();
    pending.resolve({ messages: [message("1011", 8), { ...message("1013"), content: "late" }] });
    expect(await locating).toBeNull();
    expect(controller.getSnapshot()).toBe(current);
  });

  it("opens the cited conversation and stops paging when its cited message arrives", async () => {
    vi.mocked(transport.fetchMessages).mockImplementation(async request =>
      request.maxMid
        ? { ...page(String(request.id), [message("2021", 8)]), nextCursor: "90" }
        : page(String(request.id))
    );

    await expect(controller.locateMessage("group:202", "2021")).resolves.toBe("found");
    expect(controller.getSnapshot().selectedKey).toBe("group:202");
    expect(controller.getSnapshot().conversations["group:202"].messages.map(row => row.id)).toEqual(["2021", "2023"]);
    expect(vi.mocked(transport.fetchMessages).mock.calls.filter(([request]) => request.maxMid)).toHaveLength(1);
  });

  it("discards a citation lookup when the reader selects a different chat", async () => {
    const pending = deferred<transport.MessagesResponse>();
    vi.mocked(transport.fetchMessages).mockReturnValueOnce(pending.promise);
    const locating = controller.locateMessage("group:202", "2023");
    controller.selectConversation("group:101");
    pending.resolve(page("202"));

    await expect(locating).resolves.toBe("superseded");
    expect(controller.getSnapshot().selectedKey).toBe("group:101");
  });

  it("retains polling messages when an older history request finishes later", async () => {
    const pending = deferred<transport.MessagesResponse>();
    vi.mocked(transport.fetchMessages).mockReturnValueOnce(pending.promise);
    const history = controller.loadHistory();
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account", conversationKey: "group:101", newMessages: [message("1014", 11)], upstream: upstreamOk });
    await vi.advanceTimersByTimeAsync(4000);
    pending.resolve({ ...page("101", [message("1011", 1)]), hasMore: false, nextCursor: null });
    await history;
    expect(controller.getSnapshot().conversations["group:101"].messages.map(entry => entry.id)).toEqual(["1011", "1013", "1014"]);
  });

  it.each(["unchanged", "renamed", "poll first", "known at dispatch", "other group"])(
    "checks a contact recall without saved history before accepting a poll (%s)", async order => {
      const key = "group:101" as const;
      const view = () => controller.getSnapshot().conversations[key];
      const head = view().messages.at(-1)!;
      expect(view().savedHistory).toBeUndefined();
      const pending = deferred<transport.PollResponse>();
      vi.mocked(transport.fetchPoll).mockReturnValueOnce(pending.promise);
      if (order !== "known at dispatch") await vi.advanceTimersByTimeAsync(4000);
      const response = { ok: true as const, accountId: "test-account", conversationKey: key, upstream: upstreamOk };
      const deliver = async () => {
        pending.resolve({ ...response, newMessages: [order === "unchanged" ? head : { ...head, sender_screen_name: "updated" }] });
        await vi.advanceTimersByTimeAsync(0);
      };
      if (order === "poll first") await deliver();
      const recall = { ...head, kind: "recalled" as const, isRecalled: true, recallNotice: "成员撤回了一条消息" };
      const unrelated = order === "other group";
      vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ...response, contacts: contacts.map((contact, index) =>
        index === (unrelated ? 1 : 0) ? { ...contact, message: recall } : contact) });
      const seen: WeiboMessage[] = [];
      const unsubscribe = controller.subscribe(() => seen.push(view().messages.at(-1)!));
      await controller.refreshContacts();
      if (order === "known at dispatch") await vi.advanceTimersByTimeAsync(4000);
      if (order !== "poll first") await deliver();
      unsubscribe();
      await controller.acknowledge();
      if (unrelated) {
        expect(view().messages.at(-1)).toMatchObject({ ...head, sender_screen_name: "updated" });
        expect(transport.postRead).toHaveBeenCalledOnce();
        return;
      }
      expect(transport.postRead).not.toHaveBeenCalled();
      expect(seen.length).toBeGreaterThan(0);
      for (const row of seen) expect(row).toMatchObject(recall);
      expect(controller.getSnapshot().contacts[0]).toMatchObject({ message: recall, unread_count: 3 });
      expect(view().awaitingBodyId).toBe("1013");
      vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ...response, newMessages: [recall] });
      await vi.advanceTimersByTimeAsync(4000);
      expect(view().awaitingBodyId).toBeNull();
      expect(transport.postRead).not.toHaveBeenCalled();
      await controller.acknowledge();
      expect(transport.postRead).toHaveBeenCalledOnce();
    });

  it.each(["displaced", "archived", "no archive", "late archive", "corrected"])(
    "keeps only the confirmed archive after a contact recall (%s)", async mode => {
      const key = "group:101" as const;
      const view = () => controller.getSnapshot().conversations[key];
      const notice = { id: "1014", type: 344, content: "成员撤回了一条消息", sender_screen_name: "notice" };
      const archive = { ...message("1014", 11), content: "stored correction", sender_id: 7, sender_screen_name: "author",
        isSelf: true, kind: "recalled" as const, isRecalled: true, hasRecallArchive: true, recallNotice: notice.content };
      const loaded = mode === "archived" ? archive : mode === "late archive" ? notice : message("1014", 11);
      vi.mocked(transport.fetchMessages).mockResolvedValueOnce(page("101", [loaded]));
      await controller.loadConversation();
      const before = view().messages.at(-1)!;
      const activeRecall = mode === "archived" || mode === "no archive" ? undefined : { conversationKey: key, message: archive };
      vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ok: true, accountId: "test-account", activeRecall,
        contacts: [{ ...contacts[0], message: notice }, contacts[1]], upstream: upstreamOk });
      await controller.refreshContacts();
      expect(transport.fetchContacts).toHaveBeenLastCalledWith(expect.objectContaining({
        recallFor: { accountId: "test-account", conversationKey: key },
      }));
      const recalled = view().messages.at(-1)!;
      if (mode === "archived") expect(recalled).toBe(before);
      if (mode === "no archive") {
        expect(recalled.hasRecallArchive).not.toBe(true);
        expect(recalled.content).toBe(notice.content);
      } else expect(recalled).toMatchObject(archive);

      const corrected = { ...archive, content: "later projection" };
      const newer = Array.from({ length: 20 }, (_, i) => message(String(1015 + i), 12 + i));
      vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account", conversationKey: key,
        newMessages: mode === "corrected" ? [corrected] : newer, upstream: upstreamOk });
      await vi.advanceTimersByTimeAsync(4000);
      if (mode === "corrected") expect(view().messages.at(-1)).toEqual(corrected);
      else {
        expect(view().messages.at(-1)).toEqual(newer.at(-1));
        expect(view().messages.find(row => row.id === archive.id)).toBe(recalled);
      }
    });

  it.each(["switch", "wrong id"])("ignores a misplaced contact archive (%s)", async scenario => {
    const pending = deferred<transport.ContactsResponse>();
    vi.mocked(transport.fetchContacts).mockReturnValueOnce(pending.promise);
    const refresh = controller.refreshContacts();
    vi.spyOn(transport, "fetchTimelineWindow").mockResolvedValue({ revision: "1", messages: [] });
    const switched = scenario === "switch";
    if (switched) {
      vi.mocked(transport.fetchMessages).mockResolvedValueOnce(page("202", [message("1013")]));
      await controller.selectConversation("group:202");
    }
    const notice = { id: "1013", type: 344, content: "成员撤回了一条消息" };
    pending.resolve({ ok: true, accountId: "test-account", upstream: upstreamOk,
      contacts: contacts.map(contact => ({ ...contact, message: notice })),
      activeRecall: { conversationKey: "group:101", message: { ...message(switched ? "1013" : "9999"),
        kind: "recalled", hasRecallArchive: true } } });
    await refresh;
    const row = controller.getSnapshot().conversations[switched ? "group:202" : "group:101"].messages.at(-1);
    expect(row).toMatchObject(notice);
    expect(row?.hasRecallArchive).not.toBe(true);
  });

  it.each(["other", "self", "empty", "failed", "ordinary", "switched again", "logout",
    "search", "quote", "quote notice", "poll", "displaced", "archived"])(
    "recovers a recall locally when contacts cross a selection (%s)", async mode => {
      const key = "group:202" as const;
      const view = () => controller.getSnapshot().conversations[key];
      const reply = { ...message("2022", 9), quote: { id: "2001", text: "quote", sender: "" } };
      const head = message("2023");
      const notice = { id: head.id, type: 344, content: "成员撤回了一条消息" };
      const archive = { ...head, kind: "recalled" as const, hasRecallArchive: true, recallNotice: notice.content,
        sender_screen_name: "author", content: "stored correction", isSelf: mode === "self" };
      const newer = { ...archive, content: "later projection" };
      const contactsResult = deferred<transport.ContactsResponse>();
      vi.mocked(transport.fetchContacts).mockReturnValueOnce(contactsResult.promise);
      const refresh = controller.refreshContacts();
      vi.mocked(transport.fetchMessages).mockResolvedValueOnce(page("202", [reply, mode === "archived" ? archive : head]));
      await controller.selectConversation(key);
      const release = deferred<void>();
      const lookup = vi.spyOn(transport, "fetchTimelineWindow").mockImplementationOnce(async () => {
        await release.promise;
        if (mode === "failed") throw new Error("local read unavailable");
        return { revision: "1", messages: mode === "empty" ? [] : [mode === "ordinary" ? head : archive] };
      }).mockResolvedValue({ revision: "2", messages: [newer] });
      const poll = deferred<transport.PollResponse>();
      vi.mocked(transport.fetchPoll).mockReturnValueOnce(poll.promise);
      await vi.advanceTimersByTimeAsync(4000);
      contactsResult.resolve({ ok: true, accountId: "test-account", upstream: upstreamOk,
        contacts: [contacts[0], { ...contacts[1], message: notice }],
        activeRecall: { conversationKey: "group:101", message: { ...archive, content: "other group" } } });
      await vi.advanceTimersByTimeAsync(0);
      const pending = view().messages.at(-1)!;
      const cursor = view().pollAfter;
      const response = { ok: true as const, accountId: "test-account", conversationKey: key, upstream: upstreamOk };
      poll.resolve({ ...response, newMessages: [head] });
      await vi.advanceTimersByTimeAsync(0);
      if (mode === "archived") {
        await refresh;
        expect(pending).toBe(archive);
        expect(view().messages.at(-1)).toBe(archive);
        expect(lookup).not.toHaveBeenCalled();
        return;
      }
      expect(pending).toMatchObject(notice);
      expect(view().awaitingBodyId).toBe(head.id);
      await controller.acknowledge();
      expect(transport.postRead).not.toHaveBeenCalled();
      expect(view().messages.at(-1)).toBe(pending);
      expect(lookup).toHaveBeenCalledWith("test-account", key, [head.id], expect.any(AbortSignal));
      if (mode === "logout") {
        controller.sessionChanged(true);
        release.resolve();
        await refresh;
        expect(controller.getSnapshot()).toMatchObject({ selectedKey: null, accountId: "", contacts: [], conversations: {} });
        expect(view()).toBeUndefined();
        return;
      }
      if (mode === "switched again") {
        lookup.mockResolvedValueOnce({ revision: "2", messages: [message("1013")] });
        await controller.selectConversation("group:101");
        expect(lookup.mock.calls[0][3].aborted).toBe(true);
      } else if (mode === "search") {
        controller.reconcileSearchWindow("test-account", key, new Map([[pending, newer]]));
      } else if (mode === "quote" || mode === "quote notice") {
        if (mode === "quote") {
          vi.spyOn(transport, "fetchQuoteRecord").mockResolvedValue({ messages: [message("2001", 1), newer] });
          expect(await controller.locateQuote(reply, new AbortController().signal, vi.fn())).toBe("2001");
        } else {
          // A separate reading window can look up a target just beyond the live head.
          const later = { ...message("2025", 12), quote: { ...reply.quote, id: "2024" } };
          vi.spyOn(transport, "fetchQuoteRecord").mockResolvedValue({ messages: [{ ...pending }, message("2024", 11)] });
          expect(await controller.locateQuote(later, new AbortController().signal, vi.fn(), [later])).toBe("2024");
        }
        expect(view().messages.at(-1)).toBe(mode === "quote" ? newer : pending);
        expect(view()).toMatchObject({ awaitingBodyId: head.id, pollAfter: cursor });
        expect(lookup).toHaveBeenCalledOnce();
        await controller.acknowledge();
        expect(transport.postRead).not.toHaveBeenCalled();
      } else if (mode === "poll" || mode === "displaced") {
        const latest = mode === "poll" ? newer : message("2024", 11);
        vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ...response, newMessages: [latest] });
        await vi.advanceTimersByTimeAsync(4000);
      }
      release.resolve();
      await refresh;
      const expected = ["other", "self", "displaced"].includes(mode) ? archive :
        ["quote", "quote notice", "search", "poll"].includes(mode) ? newer : pending;
      expect(view().messages.find(row => row.id === head.id)).toBe(expected);
      expect(lookup.mock.calls.filter(([, chat]) => chat === key)).toHaveLength(mode === "quote notice" ? 2 : 1);
      expect(controller.getSnapshot().contacts[1].message).toEqual(mode === "displaced" ? message("2024", 11) : notice);
      expect(transport.postRead).not.toHaveBeenCalled();
      if (mode === "switched again") {
        expect(controller.getSnapshot().conversations["group:101"].messages).toEqual([message("1013")]);
      } else {
        await controller.acknowledge();
        expect(transport.postRead).toHaveBeenCalledTimes(mode === "poll" || mode === "displaced" ? 1 : 0);
      }
      if (mode === "quote" || mode === "quote notice") {
        expect(lookup).toHaveBeenLastCalledWith("test-account", key, [head.id], expect.any(AbortSignal));
        expect(view()).toMatchObject({ awaitingBodyId: head.id, pollAfter: cursor });
        expect(view().messages.at(-1)).toMatchObject({
          kind: "recalled", hasRecallArchive: true, sender_screen_name: "author", content: "later projection",
        });
        vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ...response, newMessages: [newer] });
        await vi.advanceTimersByTimeAsync(4000);
        expect(view().awaitingBodyId).toBeNull();
        visibilityDocument.visibilityState = "hidden";
        await controller.acknowledge();
        expect(transport.postRead).not.toHaveBeenCalled();
        visibilityDocument.visibilityState = "visible";
        await controller.acknowledge();
        expect(transport.postRead).toHaveBeenCalledOnce();
      }
    });

  it.each(["poll", "contacts", "absent", "removed", "replaced", "switched", "late"])(
    "resumes an interrupted archive read only for the original notice (%s)", async mode => {
      const key = "group:202" as const;
      const view = () => controller.getSnapshot().conversations[key];
      const notice = { id: "2023", type: 344, content: "成员撤回了一条消息" };
      const saved = { ...message("2023"), kind: "recalled" as const, hasRecallArchive: true };
      const release = deferred<Awaited<ReturnType<typeof transport.fetchTimelineWindow>>>();
      const lookup = vi.spyOn(transport, "fetchTimelineWindow");
      if (mode === "absent") lookup.mockResolvedValueOnce({ revision: "1", messages: [] });
      else lookup.mockRejectedValueOnce(new Error("local revision changed"));
      lookup.mockReturnValueOnce(release.promise);
      const pending = deferred<transport.ContactsResponse>();
      vi.mocked(transport.fetchContacts).mockReturnValueOnce(pending.promise);
      const refresh = controller.refreshContacts();
      await controller.selectConversation(key);
      pending.resolve({ ok: true, accountId: "test-account", upstream: upstreamOk,
        contacts: [contacts[0], { ...contacts[1], message: notice }] });
      await refresh;
      expect(lookup).toHaveBeenCalledOnce();
      const original = view().messages.at(-1)!;
      expect(original).toMatchObject(notice);
      await controller.acknowledge();
      expect(transport.postRead).not.toHaveBeenCalled();

      const newer = { ...saved, content: "later archive" };
      if (mode === "switched") {
        vi.mocked(transport.fetchMessages).mockResolvedValueOnce(page("101", []));
        await controller.selectConversation("group:101");
        await vi.advanceTimersByTimeAsync(4000);
        expect(lookup).toHaveBeenCalledOnce();
        expect(view().messages.at(-1)).toBe(original);
        return;
      }
      if (mode === "removed" || mode === "replaced") {
        controller.reconcileSearchWindow("test-account", key, new Map([[original, mode === "removed" ? null : newer]]));
      }
      if (mode === "contacts") {
        void controller.refreshContacts();
        await vi.advanceTimersByTimeAsync(0);
      } else await vi.advanceTimersByTimeAsync(4000);
      const retry = ["poll", "contacts", "late"].includes(mode);
      expect(lookup).toHaveBeenCalledTimes(retry ? 2 : 1);
      if (mode === "late") controller.reconcileSearchWindow("test-account", key, new Map([[original, newer]]));
      // A slow read must neither hold up delivery nor spawn a concurrent lookup.
      vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account",
        conversationKey: key, newMessages: [message("2024", 11)], upstream: upstreamOk });
      await vi.advanceTimersByTimeAsync(4000);
      expect(view().messages.at(-1)?.id).toBe("2024");
      release.resolve({ revision: "2", messages: [saved] });
      await vi.advanceTimersByTimeAsync(0);
      await controller.refreshContacts();
      expect(lookup).toHaveBeenCalledTimes(retry ? 2 : 1);
      const expected = mode === "removed" ? undefined : mode === "replaced" || mode === "late" ? newer :
        mode === "absent" ? original : saved;
      expect(view().messages.find(row => row.id === notice.id)).toBe(expected);
      expect(transport.postRead).not.toHaveBeenCalled();
    });

  it("keeps a newer arrival readable when a late contact withdraws an earlier message", async () => {
    const pending = deferred<transport.ContactsResponse>();
    vi.mocked(transport.fetchContacts).mockReturnValueOnce(pending.promise);
    const refresh = controller.refreshContacts();
    const next = message("1014", 11);
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account",
      conversationKey: "group:101", newMessages: [next], upstream: upstreamOk });
    await vi.advanceTimersByTimeAsync(4000);
    pending.resolve({ ok: true, accountId: "test-account", upstream: upstreamOk,
      contacts: [{ ...contacts[0], message: { ...message("1013"), kind: "recalled" } }, contacts[1]] });
    await refresh;
    expect(controller.getSnapshot().conversations["group:101"].messages).toMatchObject([
      { id: "1013", kind: "recalled" }, next,
    ]);
    expect(controller.getSnapshot().contacts[0]).toMatchObject({ message: next, unread_count: 4 });
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenCalledOnce();
  });

  it("merges same-id recall updates and never notifies duplicate polling messages", async () => {
    vi.mocked(transport.fetchPoll).mockResolvedValue({ ok: true, accountId: "test-account", conversationKey: "group:101", newMessages: [message("1014", 11)], upstream: upstreamOk });
    await vi.advanceTimersByTimeAsync(8000);
    expect(toasts).toHaveBeenCalledTimes(1);
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account", conversationKey: "group:101", newMessages: [{ ...message("1014", 11), isRecalled: true }], upstream: upstreamOk });
    await vi.advanceTimersByTimeAsync(4000);
    expect(controller.getSnapshot().conversations["group:101"].messages.find(entry => entry.id === "1014")?.isRecalled).toBe(true);
    expect(toasts).toHaveBeenCalledTimes(1);
  });

  it.each(["recall", "correction", "deletion", "backfill", "read bound only"])(
    "keeps the cursor and unread state when search supersedes a poll (%s)", async change => {
      const key = "group:101" as const;
      const view = () => controller.getSnapshot().conversations[key];
      const earlier = message("1012", 9), head = message("1013"), next = message("1014", 11);
      vi.mocked(transport.fetchMessages).mockResolvedValueOnce({
        ...page("101", [earlier, head]), upstream: upstreamOffline,
      });
      await controller.loadConversation();
      const pending = deferred<transport.PollResponse>();
      vi.mocked(transport.fetchPoll).mockReturnValueOnce(pending.promise);
      await vi.advanceTimersByTimeAsync(4000);
      const projected = change === "deletion" ? null : change === "correction"
        ? { ...head, content: "corrected" }
        : { ...head, kind: "recalled" as const, isRecalled: true, hasRecallArchive: false, content: "" };
      controller.reconcileSearchWindow("test-account", key, new Map([[view().messages.at(-1)!, projected]]));
      const response = { ok: true as const, accountId: "test-account", conversationKey: key, upstream: upstreamOk };
      pending.resolve({ ...response, readMid: String(head.id),
        newMessages: change === "backfill" ? [next] : change === "read bound only" ? [] : [head],
        backfill: change === "backfill" ? { messages: [head], resumeAfter: String(next.id) } : undefined });
      await vi.advanceTimersByTimeAsync(0);
      await controller.acknowledge();
      expect(view()).toMatchObject({ awaitingBodyId: head.id, pollAfter: "99" });
      expect(view().messages).toEqual(projected ? [earlier, projected] : [earlier]);
      expect(transport.postRead).not.toHaveBeenCalled();
      expect(controller.getSnapshot().contacts[0].unread_count).toBe(3);

      const current: WeiboMessage[] = projected ? [projected] : [];
      if (!projected || change === "backfill") current.push(next);
      vi.mocked(transport.fetchPoll).mockResolvedValue({ ...response, newMessages: current });
      await vi.advanceTimersByTimeAsync(4000);
      expect(transport.fetchPoll).toHaveBeenLastCalledWith(expect.objectContaining({ after: "99" }));
      expect(view().messages).toEqual([earlier, ...current]);
      expect(view().awaitingBodyId).toBeNull();
      expect(controller.getSnapshot().contacts[0].unread_count).toBe(current.includes(next) ? 4 : 3);
      expect(transport.postRead).not.toHaveBeenCalled();
      await controller.acknowledge();
      await vi.advanceTimersByTimeAsync(4000);
      await controller.acknowledge();
      expect(transport.postRead).toHaveBeenCalledOnce();
    });

  it.each(["recall", "correction", "deletion", "hidden", "repeat", "filter on", "filter off", "banners only", "matching", "earlier"])(
    "checks the visible body behind filtered banners during a search update (%s)", async change => {
      const key = "group:101" as const;
      const view = () => controller.getSnapshot().conversations[key];
      const banner = knownBanner("luck");
      const earlier = message("1012", 9), body = message("1013");
      const tail = [1014, 1015].map(n => ({ ...message(String(n), n - 1000), banner }));
      const filter = async (enabled: boolean) => {
        const contact = { ...contacts[0], message: tail[1], unread_count: 1,
          bannerFilter: { enabled, keys: enabled ? [banner.key] : [] } };
        vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ok: true, accountId: "test-account",
          contacts: [contact, contacts[1]], upstream: upstreamOk });
        await controller.refreshContacts();
      };
      await filter(change !== "filter on");
      const original = [earlier, body, ...tail];
      vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("101", original), upstream: upstreamOffline });
      await controller.loadConversation();
      expect(view().awaitingBodyId).toBe("1015");
      const pending = deferred<transport.PollResponse>();
      vi.mocked(transport.fetchPoll).mockReturnValueOnce(pending.promise);
      await vi.advanceTimersByTimeAsync(4000);
      const index = change === "earlier" ? 0 : 1;
      const project = (row: WeiboMessage | null) =>
        controller.reconcileSearchWindow("test-account", key, new Map([[view().messages[index], row]]));
      if (change === "repeat") project({ ...body, content: "intermediate" });
      project(change === "deletion" ? null : change === "hidden" ? { ...body, banner } :
        change === "recall" ? { ...body, isRecalled: true, kind: "recalled", hasRecallArchive: true } :
        { ...original[index], content: "corrected" });
      const current = view().messages;
      if (change === "filter on" || change === "filter off") await filter(change === "filter on");
      const response = { ok: true as const, accountId: "test-account", conversationKey: key, upstream: upstreamOk };
      pending.resolve({ ...response, newMessages: change === "matching" ? current :
        change === "banners only" ? tail : original });
      await vi.advanceTimersByTimeAsync(0);
      expect(view().messages).toEqual(current);
      if (change !== "matching" && change !== "earlier") {
        await controller.acknowledge();
        expect(transport.postRead).not.toHaveBeenCalled();
        expect(view()).toMatchObject({ awaitingBodyId: "1015", pollAfter: "99" });
        expect(controller.getSnapshot().contacts[0].unread_count).toBe(1);
        vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ...response, newMessages: current });
        await vi.advanceTimersByTimeAsync(4000);
      }
      expect(view()).toMatchObject({ awaitingBodyId: null, pollAfter: "1015" });
      await controller.acknowledge();
      expect(transport.postRead).toHaveBeenCalledOnce();
    });

  it.each(["correction", "recall", "omitted", "matching", "earlier", "after poll", "still visible"])(
    "checks the newly exposed body when filtering after a poll (%s)", async change => {
      const key = "group:101" as const;
      const view = () => controller.getSnapshot().conversations[key];
      const banner = { ...message("1014", 11), banner: knownBanner("luck") };
      const original = [message("1012", 9), message("1013"), banner];
      const contact = { ...contacts[0], message: banner, unread_count: 2, bannerFilter: { enabled: false, keys: [] } };
      const ok = { ok: true as const, accountId: "test-account", upstream: upstreamOk };
      vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ...ok, contacts: [contact] });
      await controller.refreshContacts();
      vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("101", original), upstream: upstreamOffline });
      await controller.loadConversation();
      expect(view().awaitingBodyId).toBe("1014");
      const pending = deferred<transport.PollResponse>();
      vi.mocked(transport.fetchPoll).mockReturnValueOnce(pending.promise);
      await vi.advanceTimersByTimeAsync(4000);
      const project = () => {
        const row = view().messages[change === "earlier" ? 0 : 1];
        controller.reconcileSearchWindow("test-account", key, new Map([[row, change === "recall"
          ? { ...row, isRecalled: true, kind: "recalled" as const } : { ...row, content: "updated" }]]));
      };
      if (change !== "after poll") project();
      const response = { ...ok, conversationKey: key };
      pending.resolve({ ...response, newMessages: change === "matching" ? view().messages :
        change === "omitted" ? [banner] : original });
      await vi.advanceTimersByTimeAsync(0);
      if (change === "after poll") project();
      if (change !== "still visible") {
        const filter = { enabled: true, keys: [banner.banner.key] };
        vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ...ok,
          contacts: [{ ...contact, unread_count: 1, bannerFilter: filter }] });
        controller.bannerFilterSaved(ok.accountId, "101", filter);
        await vi.advanceTimersByTimeAsync(0);
      }
      await controller.acknowledge();
      if (!["matching", "earlier", "still visible"].includes(change)) {
        expect(transport.postRead).not.toHaveBeenCalled();
        expect(controller.getSnapshot().contacts[0].unread_count).toBe(1);
        vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ...response, newMessages: view().messages });
        await vi.advanceTimersByTimeAsync(4000);
        expect(transport.postRead).not.toHaveBeenCalled();
        await controller.acknowledge();
      }
      expect(transport.postRead).toHaveBeenCalledOnce();
    });

  it("invalidates an earlier healthy load only when search replaces the live head", async () => {
    const key = "group:101";
    const head = controller.getSnapshot().conversations[key].messages.at(-1)!;
    const corrected = { ...head, content: "corrected" };
    controller.reconcileSearchWindow("test-account", key, new Map([[head, corrected]]));
    await controller.acknowledge();
    expect(transport.postRead).not.toHaveBeenCalled();
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account",
      conversationKey: key, newMessages: [corrected], upstream: upstreamOk });
    await vi.advanceTimersByTimeAsync(4000);
    expect(transport.postRead).not.toHaveBeenCalled();
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenCalledOnce();
  });

  it.each(["same recall", "earlier row", "stale object", "another account"])(
    "accepts a healthy in-flight poll after a nonconflicting search update (%s)", async change => {
      const key = "group:101";
      const pending = deferred<transport.PollResponse>();
      vi.mocked(transport.fetchPoll).mockReturnValueOnce(pending.promise);
      vi.mocked(transport.fetchMessages).mockResolvedValueOnce(page("101", [message("1012", 9)]));
      await controller.loadHistory();
      await vi.advanceTimersByTimeAsync(4000);
      const rows = controller.getSnapshot().conversations[key].messages;
      const head = rows.at(-1)!;
      const target = change === "earlier row" ? rows[0] : change === "stale object" ? { ...head } : head;
      const recall = { ...target, kind: "recalled" as const, isRecalled: true, hasRecallArchive: true };
      controller.reconcileSearchWindow(change === "another account" ? "other" : "test-account", key, new Map([[target, recall]]));
      pending.resolve({ ok: true, accountId: "test-account", conversationKey: key, upstream: upstreamOk,
        newMessages: [change === "same recall" ? { ...recall } : head] });
      await vi.advanceTimersByTimeAsync(0);
      await controller.acknowledge();
      expect(transport.postRead).toHaveBeenCalledOnce();
    });

  it("waits for a healthy poll before rechecking visibility and never replays an old read", async () => {
    const pending = deferred<transport.PollResponse>();
    const same = { ok: true as const, accountId: "test-account", conversationKey: "group:101" as const,
      newMessages: [message("1013")], upstream: upstreamOk };
    vi.mocked(transport.fetchPoll).mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ ...same, upstream: upstreamOffline }).mockResolvedValue(same);
    const before = controller.getSnapshot();
    await vi.advanceTimersByTimeAsync(4000);
    await controller.acknowledge();
    expect(controller.getSnapshot()).toBe(before);
    pending.resolve({ ...same, upstream: upstreamOffline });
    await vi.advanceTimersByTimeAsync(4000);
    await controller.acknowledge();
    expect(transport.postRead).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4000);
    expect(transport.fetchPoll).toHaveBeenCalledTimes(3);
    expect(transport.postRead).not.toHaveBeenCalled();
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(3);
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["offline", upstreamOffline], ["cache-only", { ...upstreamOk, cacheOnly: true }],
  ] as const)("waits even when the %s poll settles before uncovering the body", async (_, upstream) => {
    const same = { ok: true as const, accountId: "test-account", conversationKey: "group:101" as const,
      newMessages: [message("1013")], upstream: upstreamOk };
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ...same, upstream }).mockResolvedValue(same);
    await vi.advanceTimersByTimeAsync(4000);
    // Neither a successful older page nor the UI's reachability snapshot verifies the head.
    await controller.loadHistory();
    await controller.acknowledge();
    expect(transport.postRead).not.toHaveBeenCalled();
    const blocked = controller.getSnapshot();
    expect(blocked.contacts[0].unread_count).toBe(3);
    await vi.advanceTimersByTimeAsync(4000);
    expect(transport.fetchPoll).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot()).not.toBe(blocked);
    expect(transport.postRead).not.toHaveBeenCalled();
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenCalledOnce();
  });

  it("allows only a manual read on reopening an unread conversation from cache", async () => {
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce({
      ...page("101"), upstream: { ...upstreamOk, cacheOnly: true },
    });
    await controller.selectConversation("group:101");
    await controller.acknowledge();
    expect(transport.postRead).not.toHaveBeenCalled();
    await controller.markCurrentConversationAsRead();
    expect(transport.postRead).toHaveBeenCalledOnce();
  });

  it.each(["mark", "retry", "missing body"])("handles an explicit read during filter refresh (%s)", async mode => {
    const bannerFilter = { enabled: true, keys: ["known:receipt"] };
    const list = { ok: true as const, accountId: "test-account", upstream: upstreamOk,
      contacts: [{ ...contacts[0], bannerFilter }, contacts[1]] };
    if (mode === "retry") {
      vi.mocked(transport.postRead).mockRejectedValueOnce(new Error("read failed"));
      await controller.acknowledge();
      expect(controller.getSnapshot().conversations["group:101"].readState).toBe("error");
      vi.mocked(transport.postRead).mockClear();
    } else if (mode === "missing body") {
      vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ...list, contacts: [
        { ...list.contacts[0], message: { id: "1014", summaryOnly: true }, unread_count: 0 }, contacts[1],
      ] });
      await controller.refreshContacts();
    }

    const pending = deferred<transport.ContactsResponse>();
    vi.mocked(transport.fetchContacts).mockReturnValueOnce(pending.promise);
    controller.bannerFilterSaved("test-account", "101", bannerFilter);
    await controller.acknowledge();
    expect(transport.postRead).not.toHaveBeenCalled();
    await controller.markCurrentConversationAsRead();
    const expected = mode === "missing body" ? 0 : 1;
    expect(transport.postRead).toHaveBeenCalledTimes(expected);
    pending.resolve(list);
    await vi.advanceTimersByTimeAsync(0);
    expect(transport.postRead).toHaveBeenCalledTimes(expected);
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(expected ? 0 : 3);
  });

  it("keeps an explicit manual read available during an active poll", async () => {
    const pending = deferred<transport.PollResponse>();
    vi.mocked(transport.fetchPoll).mockReturnValueOnce(pending.promise);
    await vi.advanceTimersByTimeAsync(4000);
    await controller.markCurrentConversationAsRead();
    expect(transport.postRead).toHaveBeenCalledTimes(1);
    pending.resolve({ ok: true, accountId: "test-account", conversationKey: "group:101",
      newMessages: [message("1014", 11)], upstream: upstreamOk });
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(1);
    expect(transport.postRead).toHaveBeenCalledTimes(1);
  });

  it("keeps the snapshot, message array, and message objects stable for an unchanged poll", async () => {
    const beforeSnapshot = controller.getSnapshot();
    const beforeMessages = beforeSnapshot.conversations["group:101"].messages;
    const beforeMessage = beforeMessages[0];
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({
      ok: true,
      accountId: "test-account",
      conversationKey: "group:101",
      newMessages: [{ ...beforeMessage }],
      upstream: { ...upstreamOk, fetchedAt: upstreamOk.fetchedAt! + 4 },
    });

    await vi.advanceTimersByTimeAsync(4000);

    expect(controller.getSnapshot()).toBe(beforeSnapshot);
    expect(controller.getSnapshot().conversations["group:101"].messages).toBe(beforeMessages);
    expect(controller.getSnapshot().conversations["group:101"].messages[0]).toBe(beforeMessage);
  });

  it("keeps the snapshot and contact objects stable for an unchanged contacts refresh", async () => {
    const beforeSnapshot = controller.getSnapshot();
    const beforeContacts = beforeSnapshot.contacts;
    vi.mocked(transport.fetchContacts).mockResolvedValueOnce({
      ok: true,
      accountId: "test-account",
      contacts: structuredClone(beforeContacts),
      upstream: { ...upstreamOk, fetchedAt: upstreamOk.fetchedAt! + 12 },
    });

    await controller.refreshContacts();

    expect(controller.getSnapshot()).toBe(beforeSnapshot);
    expect(controller.getSnapshot().contacts).toBe(beforeContacts);
    expect(controller.getSnapshot().contacts[0]).toBe(beforeContacts[0]);
  });

  it("replaces only the contact whose visible data changed", async () => {
    const beforeContacts = controller.getSnapshot().contacts;
    const incoming = structuredClone(beforeContacts);
    incoming[1].user.name = "renamed-group";
    vi.mocked(transport.fetchContacts).mockResolvedValueOnce({
      ok: true,
      accountId: "test-account",
      contacts: incoming,
      upstream: upstreamOk,
    });

    await controller.refreshContacts();

    const afterContacts = controller.getSnapshot().contacts;
    expect(afterContacts).not.toBe(beforeContacts);
    expect(afterContacts[0]).toBe(beforeContacts[0]);
    expect(afterContacts[1]).not.toBe(beforeContacts[1]);
    expect(afterContacts[1].user.name).toBe("renamed-group");
  });

  it("replaces only the revised object when a same-id poll changes its body", async () => {
    const beforeMessages = controller.getSnapshot().conversations["group:101"].messages;
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({
      ok: true,
      accountId: "test-account",
      conversationKey: "group:101",
      newMessages: [{ ...beforeMessages[0], content: "revised body" }],
      upstream: upstreamOk,
    });

    await vi.advanceTimersByTimeAsync(4000);

    const afterMessages = controller.getSnapshot().conversations["group:101"].messages;
    expect(afterMessages).not.toBe(beforeMessages);
    expect(afterMessages[0]).not.toBe(beforeMessages[0]);
    expect(afterMessages[0].content).toBe("revised body");
  });

  it("backs off while hidden but keeps polling for notifications", async () => {
    visibilityDocument.visibilityState = "hidden";
    visibilityDocument.dispatchEvent(new Event("visibilitychange"));

    await vi.advanceTimersByTimeAsync(29_999);
    expect(transport.fetchPoll).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(transport.fetchPoll).toHaveBeenCalledTimes(1);
  });

  it("refreshes contacts and the active conversation immediately on foreground restore", async () => {
    visibilityDocument.visibilityState = "hidden";
    visibilityDocument.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(transport.fetchPoll).not.toHaveBeenCalled();

    visibilityDocument.visibilityState = "visible";
    visibilityDocument.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);

    expect(transport.fetchPoll).toHaveBeenCalledTimes(1);
    expect(transport.fetchContacts).toHaveBeenCalledTimes(2);
  });

  it("evicts the least-recently-used inactive conversation view", async () => {
    controller.stop();
    const manyContacts = Array.from({ length: 9 }, (_, index) =>
      contact(String(1_001 + index), 0)
    );
    vi.mocked(transport.fetchContacts).mockResolvedValue({
      ok: true,
      accountId: "test-account",
      contacts: manyContacts,
      upstream: upstreamOk,
    });
    controller = new ImController({ onToast: toasts, settings: {
      soundEnabled: false,
      desktopNotification: false,
      doNotDisturb: false,
      notifyOnMentionOnly: false,
    } });
    controller.start();
    await vi.advanceTimersByTimeAsync(0);

    for (const entry of manyContacts.slice(1, 8)) {
      controller.selectConversation(`group:${String(entry.user.id)}`);
      await vi.advanceTimersByTimeAsync(0);
    }
    controller.selectConversation("group:1001");
    await vi.advanceTimersByTimeAsync(0);
    controller.selectConversation("group:1009");
    await vi.advanceTimersByTimeAsync(0);

    const conversations = controller.getSnapshot().conversations;
    expect(Object.keys(conversations)).toHaveLength(8);
    expect(conversations["group:1001"]).toBeDefined();
    expect(conversations["group:1002"]).toBeUndefined();
    expect(conversations["group:1009"]).toBeDefined();
  });

  it("publishes upstream reachability from contacts and poll reads", async () => {
    expect(controller.getSnapshot().upstream).toEqual({
      errorCode: null, offline: false, sessionExpired: false, lastSyncedAt: upstreamOk.fetchedAt,
    });
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({
      ok: true, accountId: "test-account", conversationKey: "group:101",
      newMessages: [], upstream: upstreamOffline,
    });
    await vi.advanceTimersByTimeAsync(4000);
    expect(controller.getSnapshot().upstream.offline).toBe(true);
    expect(controller.getSnapshot().messagesUpstream).toEqual(upstreamOffline);
    expect(controller.getSnapshot().contactsError).toBeNull();
  });

  /*
   * The two channels used to share one field, so the 12s contact refresh kept erasing the 4s
   * poll's warning and the offline banner blinked instead of staying on (S-52).
   */
  it("keeps the offline banner raised while only the message channel is failing", async () => {
    vi.mocked(transport.fetchPoll).mockResolvedValue({
      ok: true, accountId: "test-account", conversationKey: "group:101",
      newMessages: [], upstream: upstreamOffline,
    });
    const offlineSamples: boolean[] = [];
    controller.subscribe(() => { offlineSamples.push(controller.getSnapshot().upstream.offline); });
    // Long enough to span several healthy contact refreshes at 12s.
    await vi.advanceTimersByTimeAsync(40_000);
    expect(offlineSamples.length).toBeGreaterThan(0);
    expect(offlineSamples.every(offline => offline)).toBe(true);
  });

  it("surfaces a session expiry the server masked behind cached rows", async () => {
    const masked = {
      status: "unreachable" as const, fetchedAt: 1700000000,
      error: { code: "SESSION_EXPIRED", message: "Weibo session has expired or is invalid" },
    };
    vi.mocked(transport.fetchContacts).mockResolvedValue({
      ok: true, accountId: "test-account", contacts, upstream: masked,
    });
    await vi.advanceTimersByTimeAsync(12_000);
    // The transport never threw, so the old `contactsErrorCode` route stays empty by design.
    expect(controller.getSnapshot().contactsErrorCode).toBeNull();
    expect(controller.getSnapshot().upstream.sessionExpired).toBe(true);
  });

  /*
   * S-52: `loadConversation` enters through `cancelSelection`, which clears the poll timer, and
   * its failure path armed nothing. One failed first page therefore froze that conversation for
   * good — no polling, no recovery, and no signal beyond a message that stopped updating.
   */
  it("keeps recovering after the initial conversation load fails", async () => {
    vi.mocked(transport.fetchMessages).mockRejectedValueOnce(
      new transport.ImTransportError("upstream boom", 502, "UPSTREAM_ERROR"));
    await controller.loadConversation();
    expect(controller.getSnapshot().conversations["group:101"].error).toBe("upstream boom");

    const callsAfterFailure = vi.mocked(transport.fetchMessages).mock.calls.length;
    await vi.advanceTimersByTimeAsync(4000);
    // The retry re-runs the full load rather than polling: a conversation whose first page never
    // arrived has no cursors, so polling alone would leave it half-built.
    expect(vi.mocked(transport.fetchMessages).mock.calls.length).toBeGreaterThan(callsAfterFailure);

    await vi.advanceTimersByTimeAsync(4000);
    const view = controller.getSnapshot().conversations["group:101"];
    expect(view.error).toBeNull();
    expect(view.messages.length).toBeGreaterThan(0);
    expect(view.nextCursor).toBe("99");

    // ...and once recovered it is the normal poll loop that keeps running, not the load retry.
    const pollsBefore = vi.mocked(transport.fetchPoll).mock.calls.length;
    await vi.advanceTimersByTimeAsync(12_000);
    expect(vi.mocked(transport.fetchPoll).mock.calls.length).toBeGreaterThan(pollsBefore);
  });

  it("does not arm the load retry when the failure cleared the account", async () => {
    vi.mocked(transport.fetchMessages).mockRejectedValue(
      new transport.ImTransportError("account changed", 409, "ACCOUNT_MISMATCH"));
    await controller.loadConversation();
    expect(controller.getSnapshot().selectedKey).toBeNull();

    // One retry interval, staying clear of the 12s contact refresh — which legitimately
    // re-selects a conversation and reloads it, and would mask what this asserts.
    const callsAfterReset = vi.mocked(transport.fetchMessages).mock.calls.length;
    await vi.advanceTimersByTimeAsync(4000);
    expect(vi.mocked(transport.fetchMessages).mock.calls.length).toBe(callsAfterReset);
  });

  it("clears visible account state on session mismatch", async () => {
    vi.mocked(transport.fetchMessages).mockRejectedValueOnce(new transport.ImTransportError("account changed", 409, "ACCOUNT_MISMATCH"));
    await controller.loadConversation();
    expect(controller.getSnapshot().contacts).toEqual([]);
    expect(controller.getSnapshot().conversations).toEqual({});
    expect(controller.getSnapshot().selectedKey).toBeNull();
  });

  it("does not auto-retry read errors or read while hidden", async () => {
    vi.mocked(transport.postRead).mockRejectedValueOnce(new Error("read failed"));
    await controller.acknowledge();
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(3);
    vi.stubGlobal("document", { visibilityState: "hidden" });
    await controller.markCurrentConversationAsRead();
    expect(transport.postRead).toHaveBeenCalledTimes(1);
    vi.stubGlobal("document", { visibilityState: "visible" });
    await controller.markCurrentConversationAsRead();
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(0);
  });
});

it.each(["scroll", "extend", "in-flight", "unstable", "churn", "second window", "search"])(
  "never publishes stale local rows during re-entry (%s)", async mode => {
    const rows = Array.from({ length: 300 }, (_, i) => message(String(i + 1), i + 1));
    const latest = { ...page("101", rows.slice(-20)), nextCursor: "281" };
    const fetch = vi.mocked(transport.fetchMessages);
    fetch.mockResolvedValueOnce(latest)
      .mockResolvedValueOnce({ ...page("101", rows.slice(0, 280)), hasMore: false, nextCursor: null });
    await controller.loadConversation();
    await controller.loadHistory();
    await controller.selectConversation("group:202");
    const changedHead = mode === "in-flight" || mode === "unstable" || mode === "churn";
    const late = changedHead || mode === "second window";
    const edit = mode === "second window" ? "31" : "241";
    const remove = mode === "second window" ? "32" : "242";
    const store = rows.filter(row => row.id !== remove && !(changedHead && row.id === "290")).map(row =>
      row.id === edit || (changedHead && row.id === "289") ? { ...row, content: "corrected" } : row);
    let version = late ? 0 : 1;
    let checks = 0;
    const windows: string[][] = [];
    const gate = deferred<void>();
    const scope = { accountId: "test-account", conversationKey: "group:101" };
    vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
      const body = JSON.parse(String(options.body));
      if (url === "/api/weibo/search") {
        expect(body).toEqual({ ...scope, revisionOnly: true });
        checks++;
        return Response.json({ ...scope, ok: true, revision: String(version) });
      }
      expect(url).toBe("/api/weibo/timeline");
      const ids: string[] = body.ids;
      expect(body).toEqual({ ...scope, ids });
      windows.push(ids);
      const messages = (version === 0 ? rows : store).filter(row => ids.includes(String(row.id)));
      const reply = Response.json({ ...scope, ok: true, revision: String(version), messages });
      if (version === 0 && ids.includes(edit)) await gate.promise;
      else if ((mode === "unstable" && windows.length === 2) || (mode === "churn" && windows.length <= 4)) version++;
      return reply;
    });
    const view = () => controller.getSnapshot().conversations["group:101"];
    const stale: string[] = [];
    const unsubscribe = controller.subscribe(() => {
      for (const row of view().messages) {
        if (row.id === remove || row.content === "message-" + edit ||
            (changedHead && (row.id === "290" || row.content === "message-289"))) stale.push(String(row.id));
      }
    });
    fetch.mockResolvedValueOnce(latest);
    const pending = controller.selectConversation("group:101");
    const release = async () => {
      await vi.advanceTimersByTimeAsync(0);
      expect(windows.at(-1)).toContain(edit);
      expect(view().messages.some(row => row.id === edit)).toBe(false);
      if (mode !== "second window") {
        await controller.acknowledge();
        expect(transport.postRead).not.toHaveBeenCalled();
      }
      version++;
      gate.resolve();
    };
    if (late && mode !== "second window") await release();
    await pending;
    expect(stale).toEqual([]);
    expect(windows[0]).toEqual(rows.slice(-240).map(row => row.id));
    if (!changedHead) {
      expect(windows).toHaveLength(1);
      expect(view().messages).toEqual(store.filter(row => Number(row.id) >= 61));
    }
    await vi.advanceTimersByTimeAsync(4000);
    if (mode === "churn") {
      expect(windows.map(ids => ids.length)).toEqual([240, 240, 20, 20]);
      expect(view().messages).toEqual([]);
      expect(view().error).toContain("重试");
      await controller.acknowledge();
      expect(transport.postRead).not.toHaveBeenCalled();
      fetch.mockResolvedValueOnce(latest);
      await controller.loadConversation();
      expect(view().error).toBeNull();
    }
    if (mode === "unstable") {
      expect(windows).toHaveLength(3);
      expect(windows[2]).toEqual(latest.messages.map(row => row.id));
      expect(view().messages).toEqual(store.filter(row => Number(row.id) >= 281));
      expect(view().historyError).toContain("重试");
      await controller.loadHistory();
      expect(view().historyError).toBeUndefined();
    }
    if (mode === "search") {
      const refresh = vi.fn();
      const before = view();
      fetch.mockResolvedValueOnce({ ...page("101", [message("40")]), nextCursor: "40", searchCursor: null });
      await controller.extendSearch("61", refresh);
      expect(refresh).toHaveBeenCalledOnce();
      expect(view()).toEqual(before);
    }
    const older = mode === "extend" ? controller.extendHistory() : controller.loadHistory();
    if (mode === "second window") await release();
    await older;
    unsubscribe();
    expect(stale).toEqual([]);
    if (mode === "second window") expect(windows.map(ids => ids[0])).toEqual(["61", "1", "1", "61"]);
    else expect(windows).toHaveLength(mode === "churn" ? 6 : mode === "unstable" ? 5 : late ? 3 : 2);
    expect(checks).toBe(windows.length);
    expect(view().messages).toEqual(store);
    expect(view().hasMoreHistory).toBe(false);
  });

it.each(["scroll", "extend", "retry", "churn", "contact", "quote", "late poll"])(
  "keeps a re-entry batch consistent with already observed changes (%s)", async mode => {
    const quote = mode === "quote";
    const rows = Array.from({ length: quote ? 301 : 300 }, (_, i) => message(String(i + 1), i + 1))
      .filter(row => !quote || row.id !== "65");
    const reply = rows.find(row => row.id === "69")!;
    if (quote) reply.quote = { id: "65", text: "original", sender: "" };
    const latest = { ...page("101", rows.slice(-20)), nextCursor: quote ? "282" : "281" };
    const fetch = vi.mocked(transport.fetchMessages);
    fetch.mockResolvedValueOnce(latest)
      .mockResolvedValueOnce({ ...page("101", rows.slice(0, -20)), hasMore: false, nextCursor: null });
    await controller.loadConversation();
    await controller.loadHistory();
    await controller.selectConversation("group:202");
    const view = () => controller.getSnapshot().conversations["group:101"];
    const held = deferred<void>();
    const windows: string[][] = [];
    let version = 0;
    const edit = quote ? "51" : "241";
    const recall = quote ? "53" : mode === "contact" ? "300" : "243";
    const changed = rows.filter(row => quote || mode === "contact" || row.id !== "242").map(row =>
      row.id === recall ? { ...row, kind: "recalled" as const, isRecalled: true, hasRecallArchive: true } :
      row.id === edit && mode !== "contact" ? { ...row, content: "corrected" } : row);
    if (quote) changed.splice(64, 0, message("65", 65));
    vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
      const { accountId, conversationKey, ids, revisionOnly } = JSON.parse(String(options.body));
      const scope = { accountId, conversationKey, ok: true, revision: String(version) };
      if (revisionOnly) {
        // The last verification has already read its response when a newer
        // contact or exact quote page reaches the controller.
        if (!version && (mode === "contact" || (quote && windows.length === 2))) await held.promise;
        return Response.json(scope);
      }
      windows.push(ids);
      if (mode === "churn" && [4, 6].includes(windows.length)) scope.revision = String(++version);
      const response = Response.json({ ...scope, messages: (version ? changed : rows).filter(row => ids.includes(row.id)) });
      if (!quote && mode !== "contact" && windows.length === 2) version++;
      if (mode === "retry" && windows.length === 4) return new Response(null, { status: 503 });
      return response;
    });
    const stale: string[] = [];
    const unsubscribe = controller.subscribe(() => {
      const messages = view().messages;
      if (mode !== "contact" && messages[0]?.id !== "1") return;
      for (const row of messages) {
        if ((row.id === recall && !row.isRecalled) || (mode !== "contact" &&
          (row.content === "message-" + edit || (!quote && row.id === "242")))) stale.push(String(row.id));
      }
    });
    fetch.mockResolvedValueOnce(latest);
    const opening = controller.selectConversation("group:101");
    if (mode === "contact") {
      await vi.advanceTimersByTimeAsync(0);
      expect(windows).toHaveLength(1);
      version++;
      vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ok: true, accountId: "test-account",
        contacts: [{ ...contacts[0], message: changed.at(-1)! }, contacts[1]], upstream: upstreamOk });
      await controller.refreshContacts();
      held.resolve();
    }
    await opening;
    const anchor = view().messages[0];
    const poll = deferred<transport.PollResponse>();
    if (mode === "late poll") {
      vi.mocked(transport.fetchPoll).mockReturnValueOnce(poll.promise);
      await vi.advanceTimersByTimeAsync(4000);
    }
    const older = mode === "extend" ? controller.extendHistory() : controller.loadHistory();
    if (quote) {
      await vi.advanceTimersByTimeAsync(0);
      expect(windows[1]).toContain("51");
      version++;
      vi.spyOn(transport, "fetchQuoteRecord").mockResolvedValueOnce({ messages: [] })
        .mockResolvedValueOnce({ messages: changed.slice(45, 65) });
      expect(await controller.locateQuote(reply, new AbortController().signal, vi.fn())).toBe("65");
      held.resolve();
    }
    await older;
    if (mode === "late poll") {
      poll.resolve({ ok: true, accountId: "test-account", conversationKey: "group:101",
        newMessages: rows.slice(240, 243), upstream: upstreamOk });
    }
    if (mode === "retry" || mode === "churn") {
      expect(view().historyError).toBeTruthy();
      expect(view().nextCursor).toBe("61");
      expect(view().messages[0]).toBe(anchor);
      await vi.advanceTimersByTimeAsync(4000);
      expect(windows).toHaveLength(mode === "retry" ? 4 : 6);
      await controller.loadHistory();
    }
    await vi.advanceTimersByTimeAsync(8000);
    unsubscribe();
    expect(stale).toEqual([]);
    expect(view().messages).toEqual(changed);
    expect(view().messages.find(row => row.id === anchor.id)).toBe(anchor);
    expect(view()).toMatchObject({ hasMoreHistory: false, nextCursor: null, pollAfter: quote ? "301" : "300" });
    expect(windows.every(ids => ids.length <= 240)).toBe(true);
    expect(transport.postRead).not.toHaveBeenCalled();
  });

it.each(["contacts first", "poll first", "poll last", "same poll", "with arrival",
  "new recall", "new correction", "verified recall", "after prepend"])(
  "binds a re-entry retry to the current mounted rows (%s)", async order => {
    const rows = Array.from({ length: 300 }, (_, i) => message(String(i + 1), i + 1));
    const latest = { ...page("101", rows.slice(-20)), nextCursor: "281" };
    const unread = { ...contacts[0], message: rows[299], unread_count: 1 };
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce(latest)
      .mockResolvedValueOnce({ ...page("101", rows.slice(0, 280)), hasMore: false, nextCursor: null })
      .mockResolvedValueOnce(page("202")).mockResolvedValueOnce({ ...latest, upstream: upstreamOffline });
    await controller.loadConversation();
    await controller.loadHistory();
    await controller.selectConversation("group:202");
    vi.mocked(transport.fetchContacts).mockResolvedValue({ ok: true, accountId: "test-account",
      contacts: [unread, contacts[1]], upstream: upstreamOk });
    await controller.refreshContacts();
    const view = () => controller.getSnapshot().conversations["group:101"];
    const head = rows[299];
    const renamed = { ...head, sender_screen_name: "updated name" };
    const recalled = { ...head, isRecalled: true, kind: "recalled" as const, hasRecallArchive: true };
    const corrected = { ...head, content: "corrected" };
    const arrival = order === "with arrival" ? [message("301", 301)] : [];
    const newPoll = order === "new recall" || order === "new correction";
    let stored = head;
    let version = 0;
    const held = deferred<void>();
    const windows: string[][] = [];
    vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
      const { accountId, conversationKey, ids, revisionOnly } = JSON.parse(String(options.body));
      const scope = { accountId, conversationKey, revision: String(version), ok: true };
      if (revisionOnly) {
        if (windows.length === (newPoll ? 3 : 2)) await held.promise;
        return Response.json(scope);
      }
      windows.push(ids);
      return Response.json({ ...scope, messages: rows.filter(row => ids.includes(row.id))
        .map(row => row.id === "300" ? stored : row) });
    });
    await controller.selectConversation("group:101");
    const mounted = view().messages.slice();
    expect(view().awaitingBodyId).toBe("300");
    expect(mounted).toHaveLength(240);
    const poll = deferred<transport.PollResponse>();
    vi.mocked(transport.fetchPoll).mockReturnValueOnce(poll.promise);
    await vi.advanceTimersByTimeAsync(4000);
    const deliver = async (row: WeiboMessage) => {
      poll.resolve({ ok: true, accountId: "test-account", conversationKey: "group:101",
        newMessages: [row, ...arrival], upstream: upstreamOk });
      await vi.advanceTimersByTimeAsync(0);
    };
    if (order !== "same poll") {
      stored = renamed;
      version++;
    }
    const older = controller.loadHistory(mounted);
    await vi.advanceTimersByTimeAsync(0);
    expect(windows.map(ids => ids.length)).toEqual(newPoll ? [240, 60, 240] : [240, 60]);
    if (order === "after prepend") {
      held.resolve();
      await older;
      expect(view().savedHistory).toBeUndefined();
      expect(view()).toMatchObject({ loadingHistory: false, awaitingBodyId: "300", pollAfter: "281" });
    }
    if (order === "poll first") await deliver(renamed);
    stored = order === "new correction" ? corrected : recalled;
    version++;
    const published: WeiboMessage[] = [];
    const unsubscribe = controller.subscribe(() => {
      if (view().messages[0]?.id === "1") published.push(view().messages.at(-1)!);
    });
    if (newPoll) await deliver(stored);
    else {
      vi.mocked(transport.fetchContacts).mockResolvedValue({ ok: true, accountId: "test-account",
        contacts: [{ ...unread, message: recalled }, contacts[1]], upstream: upstreamOk });
      if (order === "poll first" || order === "after prepend") expect(view().messages.at(-1)).not.toBe(mounted.at(-1));
      else expect(view().messages.at(-1)).toBe(mounted.at(-1));
      await controller.refreshContacts();
      const confirmed = view().messages.at(-1);
      expect(confirmed).toMatchObject(recalled);
      if (order === "contacts first" || order === "with arrival" || order === "after prepend") await deliver(renamed);
      if (order === "same poll") await deliver(head);
      if (order === "verified recall") await deliver(recalled);
      else expect(view().messages.at(-1)).toBe(confirmed);
    }
    const mustWait = !newPoll && order !== "verified recall";
    expect(view().messages.at(-1)).not.toBe(mounted.at(-1));
    if (mustWait) await controller.acknowledge();
    held.resolve();
    await older;
    if (order === "poll last") await deliver(renamed);
    if (mustWait) {
      await controller.acknowledge();
      expect(transport.postRead).not.toHaveBeenCalled();
      expect(view().awaitingBodyId).toBe("300");
      if (order !== "poll first") expect(view().pollAfter).toBe("281");
    }
    await vi.advanceTimersByTimeAsync(4000);
    unsubscribe();
    expect(published.length).toBeGreaterThan(0);
    for (const row of published) expect(row).toMatchObject(stored);
    expect(view().messages).toHaveLength(300);
    expect(view().messages[60]).toBe(mounted[0]);
    expect(view()).toMatchObject({ nextCursor: null, hasMoreHistory: false });
    expect(windows.map(ids => ids.length)).toEqual(order === "after prepend" ? [240, 60, 240] :
      newPoll ? [240, 60, 240, 60, 240] : [240, 60, 60, 240]);
    expect(transport.postRead).not.toHaveBeenCalled();
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account", conversationKey: "group:101",
      newMessages: [stored, ...arrival], upstream: upstreamOk });
    await vi.advanceTimersByTimeAsync(4000);
    expect(view()).toMatchObject({ awaitingBodyId: null, unreadPreviewId: null, pollAfter: arrival.length ? "301" : "300" });
    expect(view().messages).toHaveLength(300 + arrival.length);
    expect(controller.getSnapshot().contacts[0].unread_count).toBe(1 + arrival.length);
    await controller.acknowledge();
    expect(transport.postRead).toHaveBeenCalledOnce();
  });

it("rechecks later windows after an interrupted 1000-row restore and preserves the mounted rows", async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => message(String(i + 1), i + 1));
  const latest = { ...page("101", rows.slice(-20)), nextCursor: "981" };
  const fetch = vi.mocked(transport.fetchMessages);
  fetch.mockResolvedValueOnce(latest)
    .mockResolvedValueOnce({ ...page("101", rows.slice(0, 980)), hasMore: false, nextCursor: null });
  await controller.loadConversation();
  await controller.loadHistory();
  await controller.selectConversation("group:202");
  const store = rows.slice();
  const windows: string[][] = [];
  let revision = "old";
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    const { accountId, conversationKey, ids, revisionOnly } = JSON.parse(String(options.body));
    const scope = { accountId, conversationKey, revision, ok: true };
    if (revisionOnly) return Response.json(scope);
    windows.push(ids);
    if (windows.length === 2) return new Response(null, { status: 503 });
    const response = Response.json({ ...scope, messages: store.filter(row => ids.includes(row.id)) });
    if (ids.includes("241") && revision === "old") {
      store[240] = { ...store[240], content: "corrected" };
      store[242] = { ...store[242], isRecalled: true, kind: "recalled", hasRecallArchive: true };
      store.splice(241, 1);
      revision = "new";
    }
    return response;
  });
  const view = () => controller.getSnapshot().conversations["group:101"];
  fetch.mockResolvedValueOnce(latest);
  await controller.selectConversation("group:101");
  const anchor = view().messages[0];
  await controller.loadHistory();
  expect(view().historyError).toBeTruthy();
  await vi.advanceTimersByTimeAsync(4000);
  expect(windows).toHaveLength(2);
  const stale: string[] = [];
  const unsubscribe = controller.subscribe(() => {
    for (const m of view().messages) {
      if (m.content === "message-241" || m.id === "242" || (m.id === "243" && !m.isRecalled)) stale.push(String(m.id));
    }
  });
  for (let i = 0; i < 4; i++) await controller.loadHistory();
  await vi.advanceTimersByTimeAsync(4000);
  unsubscribe();
  expect(windows.map(ids => ids[0])).toEqual(["761", "521", "521", "281", "41", "41", "281", "1"]);
  expect(windows.every(ids => ids.length <= 240)).toBe(true);
  expect(stale).toEqual([]);
  expect(view().messages.find(row => row.id === anchor.id)).toBe(anchor);
  expect(view().verifyHistoryMoves).toBe(true);
  expect(view().messages).toEqual(store);
  expect(view().hasMoreHistory).toBe(false);
});

it("keeps an archived recall and its history cursor when switching back to an overlapping latest page", async () => {
  const recall = { ...message("98"), kind: "recalled" as const, hasRecallArchive: true, text: "captured original" };
  vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("101", [recall]), nextCursor: "98" });
  await controller.loadHistory();
  await controller.selectConversation("group:202");
  vi.spyOn(transport, "fetchTimelineWindow").mockResolvedValueOnce({ revision: "1", messages: [recall, message("1013"), message("1014")] });
  vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("101", [message("1013"), message("1014")]), nextCursor: "1013" });
  await controller.selectConversation("group:101");
  const view = controller.getSnapshot().conversations["group:101"];
  expect(view.messages).toContainEqual(recall);
  expect(view.nextCursor).toBe("98");
});

it("keeps a failed local read retryable through an empty poll without replaying the cache", async () => {
  vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("101", [message("98", 1)]), nextCursor: "98" });
  await controller.loadHistory();
  await controller.selectConversation("group:202");
  const restore = vi.spyOn(transport, "fetchTimelineWindow")
    .mockRejectedValueOnce(new Error("local read failed"))
    .mockResolvedValueOnce({ revision: "1", messages: [message("1013")] })
    .mockResolvedValueOnce({ revision: "1", messages: [{ ...message("98", 1), content: "corrected" }] });
  await controller.selectConversation("group:101");
  await vi.advanceTimersByTimeAsync(4000);
  const view = () => controller.getSnapshot().conversations["group:101"];
  expect(view()).toMatchObject({ historyError: "local read failed", error: null, messages: [message("1013")] });
  const calls = vi.mocked(transport.fetchMessages).mock.calls.length;
  await controller.loadHistory();
  expect(restore).toHaveBeenCalledTimes(3);
  expect(transport.fetchMessages).toHaveBeenCalledTimes(calls);
  expect(view().historyError).toBeUndefined();
  expect(view()).toMatchObject({ nextCursor: "98", messages: [{ id: "98", content: "corrected" }, { id: "1013" }] });
});

it("discards a late local read even after switching back to the very same group", async () => {
  vi.mocked(transport.fetchMessages).mockResolvedValueOnce(page("101", [message("98", 1)]));
  await controller.loadHistory();
  const peer = page("202", [{ ...message("98", 1), content: "other group" }]);
  vi.mocked(transport.fetchMessages).mockResolvedValueOnce(peer);
  await controller.selectConversation("group:202");
  const held = deferred<{ revision: string; messages: WeiboMessage[] }>();
  const restore = vi.spyOn(transport, "fetchTimelineWindow").mockReturnValueOnce(held.promise)
    .mockResolvedValueOnce({ revision: "peer", messages: peer.messages })
    .mockResolvedValueOnce({ revision: "new", messages: [message("1013")] });
  const first = controller.selectConversation("group:101");
  await vi.advanceTimersByTimeAsync(0);
  expect(restore).toHaveBeenCalledWith("test-account", "group:101", ["98", "1013"], expect.any(AbortSignal));
  vi.mocked(transport.fetchMessages).mockResolvedValueOnce(peer);
  await controller.selectConversation("group:202");
  expect(controller.getSnapshot().conversations["group:202"].messages).toEqual(peer.messages);
  await controller.selectConversation("group:101");
  const current = controller.getSnapshot();
  expect(current.conversations["group:101"].messages).toEqual([message("1013")]);
  expect(restore).toHaveBeenCalledTimes(3);
  held.resolve({ revision: "old", messages: [message("98", 1)] });
  await first;
  expect(controller.getSnapshot()).toBe(current);
});

describe("Search-scoped history extension", () => {
  const olderPage = (label: string, size: number, cursor: string | null, hasMore = true): transport.MessagesResponse => ({
    ...page("101", Array.from({ length: size }, (_, offset) => message(`${label}-${offset}`, 1000 - offset))),
    hasMore, nextCursor: cursor,
  });

  it("extends from SQLite across a gap without overwriting the live cursor", async () => {
    const refresh = vi.fn();
    const before = controller.getSnapshot().conversations["group:101"];
    const fetch = vi.mocked(transport.fetchMessages);
    fetch.mockResolvedValueOnce({ ...olderPage("first", 5, "36"), searchCursor: "12" })
      .mockResolvedValueOnce({ ...olderPage("second", 2, "10"), searchCursor: null });
    await controller.extendSearch("41", refresh);
    expect(fetch.mock.calls.slice(1).map(([params]) => params.maxMid)).toEqual(["41", "12"]);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().conversations["group:101"]).toEqual(before);
  });

  it("pages until the requested message count is appended, then stops", async () => {
    let requested = 0;
    vi.mocked(transport.fetchMessages).mockImplementation(async () => {
      requested += 1;
      return olderPage(`p${requested}`, 100, `cursor-${requested}`);
    });

    await controller.extendHistory();

    const view = controller.getSnapshot().conversations["group:101"];
    expect(requested).toBe(5);
    expect(view.messages).toHaveLength(501);
    expect(view.hasMoreHistory).toBe(true);
    expect(view.nextCursor).toBe("cursor-5");
    expect(view.searchExtending).toBe(false);
    expect(view.searchExtendError).toBeNull();
    const extendCalls = vi.mocked(transport.fetchMessages).mock.calls.slice(1);
    expect(extendCalls).toHaveLength(5);
    expect(extendCalls.every(call => call[0].count === 100)).toBe(true);
    expect(extendCalls.map(call => call[0].maxMid)).toEqual(["99", "cursor-1", "cursor-2", "cursor-3", "cursor-4"]);
  });

  it("stops early when the server reports no more history", async () => {
    let requested = 0;
    vi.mocked(transport.fetchMessages).mockImplementation(async () => {
      requested += 1;
      return olderPage(`p${requested}`, 30, requested === 2 ? null : `cursor-${requested}`, requested < 2);
    });

    await controller.extendHistory();

    const view = controller.getSnapshot().conversations["group:101"];
    expect(requested).toBe(2);
    expect(view.messages).toHaveLength(61);
    expect(view.hasMoreHistory).toBe(false);
    expect(view.nextCursor).toBeNull();
    expect(view.searchExtending).toBe(false);
  });

  it("drops late pages when the conversation changed mid-run", async () => {
    const pending = deferred<transport.MessagesResponse>();
    vi.mocked(transport.fetchMessages).mockReturnValueOnce(pending.promise);
    const extending = controller.extendHistory();
    controller.selectConversation("group:202");
    await vi.advanceTimersByTimeAsync(0);
    pending.resolve(olderPage("late", 100, "cursor-late"));
    await extending;

    const snapshot = controller.getSnapshot();
    expect(snapshot.selectedKey).toBe("group:202");
    expect(snapshot.conversations["group:202"].messages.map(entry => entry.id)).toEqual(["2023"]);
    expect(snapshot.conversations["group:202"].searchExtending).toBe(false);
    expect(snapshot.conversations["group:101"].messages.map(entry => entry.id)).toEqual(["1013"]);
  });

  it("keeps the pages already fetched when one page fails", async () => {
    let requested = 0;
    vi.mocked(transport.fetchMessages).mockImplementation(async () => {
      requested += 1;
      if (requested === 2) throw new Error("history page failed");
      return olderPage(`p${requested}`, 100, `cursor-${requested}`);
    });

    await controller.extendHistory();

    const view = controller.getSnapshot().conversations["group:101"];
    expect(view.messages).toHaveLength(101);
    expect(view.searchExtending).toBe(false);
    expect(view.searchExtendError).toBe("history page failed");
    expect(view.error).toBeNull();
    expect(view.hasMoreHistory).toBe(true);
  });

  it("terminates instead of looping when the cursor does not move", async () => {
    let requested = 0;
    vi.mocked(transport.fetchMessages).mockImplementation(async request => {
      requested += 1;
      return olderPage(`p${requested}`, 10, String(request.maxMid));
    });

    await controller.extendHistory();

    const view = controller.getSnapshot().conversations["group:101"];
    expect(requested).toBe(1);
    expect(view.hasMoreHistory).toBe(false);
    expect(view.searchExtending).toBe(false);
    expect(view.searchExtendError).toBeNull();
  });

  it("ignores a second extension while one is already running", async () => {
    const pending = deferred<transport.MessagesResponse>();
    vi.mocked(transport.fetchMessages).mockReturnValueOnce(pending.promise);
    const extending = controller.extendHistory();
    expect(controller.getSnapshot().conversations["group:101"].searchExtending).toBe(true);
    await controller.extendHistory();
    await controller.loadHistory();
    expect(transport.fetchMessages).toHaveBeenCalledTimes(2);
    pending.resolve(olderPage("first", 10, null, false));
    await extending;
    expect(controller.getSnapshot().conversations["group:101"].messages).toHaveLength(11);
  });
});

describe("desktop session replacement", () => {
  it("scopes toasts to a login even when the same group and message IDs recur", async () => {
    const first = controller.getSnapshot().toastSession;
    expect(first).toBeTypeOf("symbol");
    const poll: transport.PollResponse = {
      ok: true, accountId: "test-account", conversationKey: "group:101",
      newMessages: [message("1014", 11)], upstream: upstreamOk,
    };
    vi.mocked(transport.fetchPoll).mockResolvedValue(poll);
    await vi.advanceTimersByTimeAsync(4000);
    expect(toasts.mock.calls[0][0]).toMatchObject({ title: "group-101", toastSession: first });

    const late = deferred<transport.PollResponse>();
    vi.mocked(transport.fetchPoll).mockReturnValueOnce(late.promise);
    await vi.advanceTimersByTimeAsync(4000);
    controller.sessionChanged();
    expect(controller.getSnapshot().toastSession).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    const second = controller.getSnapshot().toastSession;
    expect(second).toBeTypeOf("symbol");
    expect(second).not.toBe(first);
    late.resolve({ ...poll, newMessages: [message("late")] });
    await vi.advanceTimersByTimeAsync(8000);
    expect(toasts).toHaveBeenCalledTimes(2);
    expect(toasts.mock.calls[1][0]).toMatchObject({ title: "group-101", toastSession: second });
    await controller.selectConversation("group:202");
    expect(controller.getSnapshot().toastSession).toBe(second);
    controller.toggleMute("group:202");
    expect(toasts.mock.calls[2][0]).toMatchObject({ title: "group-202", toastSession: second });
  });

  it("discards an outstanding contact refresh when a poll invalidates the account", async () => {
    const pending = deferred<transport.ContactsResponse>();
    vi.mocked(transport.fetchContacts).mockReturnValueOnce(pending.promise);
    const refresh = controller.refreshContacts();
    vi.mocked(transport.fetchPoll).mockRejectedValueOnce(new transport.ImTransportError("stale", 409, "ACCOUNT_MISMATCH"));
    await vi.advanceTimersByTimeAsync(4000);
    pending.resolve({ ok: true, accountId: "test-account", contacts, upstream: upstreamOk });
    await refresh;
    expect(controller.getSnapshot()).toMatchObject({ accountId: "", toastSession: null, contacts: [] });
  });

  it("retires toasts when cached rows expose expiry, even after recovery", async () => {
    const first = controller.getSnapshot().toastSession;
    const late = deferred<transport.PollResponse>();
    vi.mocked(transport.fetchPoll).mockReturnValueOnce(late.promise);
    await vi.advanceTimersByTimeAsync(4000);
    vi.mocked(transport.fetchContacts).mockResolvedValueOnce({
      ok: true, accountId: "test-account", contacts,
      upstream: { ...upstreamOffline, error: { code: "SESSION_EXPIRED", message: "expired" } },
    });
    await controller.refreshContacts();
    expect(controller.getSnapshot()).toMatchObject({ accountId: "test-account", toastSession: null });
    await controller.refreshContacts();
    expect(controller.getSnapshot().toastSession).toBeTypeOf("symbol");
    expect(controller.getSnapshot().toastSession).not.toBe(first);
    late.resolve({
      ok: true, accountId: "test-account", conversationKey: "group:101",
      newMessages: [message("1014", 11)], upstream: upstreamOk,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts).not.toHaveBeenCalled();
  });

  it.each(["SESSION_MISSING", "SESSION_EXPIRED", "ACCOUNT_MISMATCH", "cached"])(
    "retires cards and suppresses the summary fallback on background history failure (%s)", async failure => {
      const first = controller.getSnapshot().toastSession;
      const rule = { enabled: true, members: [], keywords: ["keyword"], mentions: true, redPackets: false, airborne: false };
      vi.spyOn(await import("@/client/im/desktop-group-reminder"), "readDesktopReminder")
        .mockImplementation((_account, id) => id === "202" ? rule : undefined);
      const latest = { ...message("2024"), sender_id: 17, content: "keyword" };
      vi.mocked(transport.fetchContacts).mockResolvedValue({
        ok: true, accountId: "test-account", upstream: upstreamOk, contacts: [contacts[0], { ...contacts[1], message: latest }],
      });
      if (failure === "cached") {
        vi.mocked(transport.fetchMessages).mockResolvedValueOnce({
          ...page("202"), upstream: { ...upstreamOffline, error: { code: "SESSION_EXPIRED", message: "expired" } },
        });
      } else {
        vi.mocked(transport.fetchMessages).mockRejectedValueOnce(
          new transport.ImTransportError("stale", failure === "ACCOUNT_MISMATCH" ? 409 : 401, failure));
      }
      await controller.refreshContacts();
      expect(controller.getSnapshot().toastSession).toBeNull();
      expect(toasts).not.toHaveBeenCalled();
      await controller.refreshContacts();
      expect(controller.getSnapshot().toastSession).toBeTypeOf("symbol");
      expect(controller.getSnapshot().toastSession).not.toBe(first);
    }
  );

  it("logout clears visible data immediately and ignores late old-account responses", async () => {
    const pendingContacts = deferred<transport.ContactsResponse>();
    const pendingMessages = deferred<transport.MessagesResponse>();
    vi.mocked(transport.fetchContacts).mockReturnValueOnce(pendingContacts.promise);
    vi.mocked(transport.fetchMessages).mockReturnValueOnce(pendingMessages.promise);
    const refreshing = controller.refreshContacts();
    const loading = controller.loadConversation();
    controller.sessionChanged(true);
    expect(controller.getSnapshot()).toMatchObject({
      accountId: "", contacts: [], conversations: {}, selectedKey: null, contactsErrorCode: "SESSION_MISSING",
    });
    pendingContacts.resolve({ ok: true, accountId: "test-account", contacts, upstream: upstreamOk });
    pendingMessages.resolve(page("101"));
    await Promise.all([refreshing, loading]);
    expect(controller.getSnapshot().accountId).toBe("");
    expect(controller.getSnapshot().conversations).toEqual({});
  });

  it("verified re-login drops cached account state even when refreshing the new session fails", async () => {
    vi.mocked(transport.fetchContacts).mockRejectedValueOnce(new Error("offline"));
    controller.sessionChanged();
    expect(controller.getSnapshot().contacts).toEqual([]);
    expect(controller.getSnapshot().conversations).toEqual({});
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getSnapshot().accountId).toBe("");
    expect(controller.getSnapshot().contactsError).toBe("offline");
  });

  it("switching accounts loads only the newly verified account", async () => {
    vi.mocked(transport.fetchContacts).mockResolvedValueOnce({
      ok: true, accountId: "new-account", contacts: [], upstream: upstreamOk,
    });
    controller.sessionChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getSnapshot()).toMatchObject({
      accountId: "new-account", contacts: [], conversations: {}, selectedKey: null,
    });
  });
});

describe("silent session renewal", () => {
  const expired = () => new transport.ImTransportError("Weibo session has expired or is invalid", 401, "SESSION_EXPIRED");
  const settings = { soundEnabled: false, desktopNotification: false, doNotDisturb: false, notifyOnMentionOnly: false };

  function restartWith(renewSession: () => Promise<boolean>) {
    controller.stop();
    controller = new ImController({ onToast: toasts, settings, renewSession });
  }

  it("retires reminders while renewing and ignores a late failure after an account switch", async () => {
    const renewal = deferred<boolean>();
    restartWith(() => renewal.promise);
    controller.start();
    await vi.advanceTimersByTimeAsync(0);
    const first = controller.getSnapshot().toastSession;
    vi.mocked(transport.fetchContacts).mockRejectedValueOnce(expired());
    await controller.refreshContacts();
    expect(controller.getSnapshot().toastSession).toBeNull();
    vi.mocked(transport.fetchContacts).mockResolvedValueOnce({
      ok: true, accountId: "new-account", contacts: [], upstream: upstreamOk,
    });
    await controller.refreshContacts();
    renewal.resolve(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getSnapshot().accountId).toBe("new-account");
    expect(controller.getSnapshot().toastSession).toBeTypeOf("symbol");
    expect(controller.getSnapshot().toastSession).not.toBe(first);
  });

  it.each([false, true])("ignores a read renewal completed after an account refresh (%s)", async renewed => {
    const renewal = deferred<boolean>();
    const renew = vi.fn(() => renewal.promise);
    restartWith(renew);
    controller.start();
    await vi.advanceTimersByTimeAsync(0);
    vi.mocked(transport.postRead).mockRejectedValueOnce(expired());
    await controller.acknowledge();
    expect(renew).toHaveBeenCalledOnce();
    vi.mocked(transport.fetchContacts).mockResolvedValueOnce({ ok: true, accountId: "other", upstream: upstreamOk,
      contacts: [{ ...contact("101", 7), hasMention: true }] });
    vi.mocked(transport.fetchMessages).mockResolvedValueOnce({ ...page("101"), accountId: "other" });
    await controller.refreshContacts();
    await vi.advanceTimersByTimeAsync(0);
    const current = controller.getSnapshot();
    expect(current.accountId).toBe("other");
    renewal.resolve(renewed);
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getSnapshot()).toBe(current);
    expect(transport.postRead).toHaveBeenCalledOnce();
  });

  it("keeps the account on screen while the host renews, then repeats the failed read", async () => {
    const renewal = deferred<boolean>();
    const renewSession = vi.fn(() => renewal.promise);
    restartWith(renewSession);
    vi.mocked(transport.fetchContacts).mockRejectedValueOnce(expired());
    controller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot()).toMatchObject({ contactsError: null, contactsErrorCode: null });

    renewal.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getSnapshot()).toMatchObject({ accountId: "test-account", contactsErrorCode: null });
    expect(controller.getSnapshot().contacts).toHaveLength(2);
  });

  it("prompts for login only after the host could not renew, and does not retry on every read", async () => {
    const renewSession = vi.fn(async () => false);
    restartWith(renewSession);
    vi.mocked(transport.fetchContacts).mockRejectedValue(expired());
    controller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getSnapshot()).toMatchObject({ accountId: "", contactsErrorCode: "SESSION_EXPIRED" });

    await vi.advanceTimersByTimeAsync(30_000);
    expect(renewSession).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(renewSession).toHaveBeenCalledTimes(2);
  });

  it("concurrent expiries share one renewal", async () => {
    const renewal = deferred<boolean>();
    const renewSession = vi.fn(() => renewal.promise);
    restartWith(renewSession);
    controller.start();
    await vi.advanceTimersByTimeAsync(0);
    vi.mocked(transport.fetchContacts).mockRejectedValueOnce(expired());
    vi.mocked(transport.fetchMessages).mockRejectedValueOnce(expired());
    await Promise.all([controller.refreshContacts(), controller.loadConversation()]);
    expect(renewSession).toHaveBeenCalledTimes(1);
    renewal.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getSnapshot().conversations["group:101"].error).toBeNull();
  });

  it("a renewal that finishes after logout cannot resurrect or overwrite the logged-out state", async () => {
    const renewal = deferred<boolean>();
    restartWith(() => renewal.promise);
    vi.mocked(transport.fetchContacts).mockRejectedValueOnce(expired());
    controller.start();
    await vi.advanceTimersByTimeAsync(0);
    controller.sessionChanged(true);
    renewal.resolve(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getSnapshot()).toMatchObject({ accountId: "", contactsErrorCode: "SESSION_MISSING" });
  });

  it("an expiry masked by local history also asks the host to renew", async () => {
    const renewSession = vi.fn(async () => true);
    restartWith(renewSession);
    vi.mocked(transport.fetchContacts).mockResolvedValueOnce({
      ok: true, accountId: "test-account", contacts,
      upstream: { status: "unreachable", fetchedAt: 1700000000, error: { code: "SESSION_EXPIRED", message: "expired" } },
    });
    controller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().contactsUpstream).toEqual(upstreamOk);
    expect(controller.getSnapshot().upstream.offline).toBe(false);
  });
});

it("recovers an officially marked message hidden behind a newer ordinary group message and alerts once", async () => {
  const hit = { ...message("2024", 11), sender_id: 22, groupNotice: "特别提醒" as const };
  const newer = { ...message("2025", 12), sender_id: 22 };
  vi.mocked(transport.fetchMessages).mockResolvedValue({ ...page("202", [contacts[1].message, hit, newer]), hasMore: false, nextCursor: null });
  vi.mocked(transport.fetchContacts).mockResolvedValue({ ok: true, accountId: "test-account",
    contacts: [contacts[0], { ...contacts[1], groupNotificationSetting: "6", message: newer }], upstream: upstreamOk });
  await controller.refreshContacts();
  await controller.refreshContacts();
  expect(toasts).toHaveBeenCalledTimes(1);
  expect(toasts.mock.calls[0][0].body).toContain("[特别提醒]");
  expect(toasts.mock.calls[0][0].body).toContain("message-2024");
});

it("delivers a late official group reminder once, without replaying pre-existing history", async () => {
  const messageFromMember = message("2024", 11);
  const group = { ...contacts[1], groupNotificationSetting: "6", message: messageFromMember };
  vi.mocked(transport.fetchMessages).mockResolvedValue({
    ...page("202", [contacts[1].message, messageFromMember]), hasMore: false, nextCursor: null,
  });
  vi.mocked(transport.fetchContacts).mockResolvedValue({ ok: true, accountId: "test-account",
    contacts: [contacts[0], group], upstream: upstreamOk });
  await controller.refreshContacts();
  expect(toasts).not.toHaveBeenCalled();
  vi.mocked(transport.fetchContacts).mockResolvedValue({ ok: true, accountId: "test-account",
    contacts: [contacts[0], { ...group, groupNotices: { "2024": "特别提醒", "2023": "特别提醒" } }], upstream: upstreamOk });
  await controller.refreshContacts();
  await controller.refreshContacts();
  expect(toasts).toHaveBeenCalledTimes(1);
  expect(toasts.mock.calls[0][0].body).toContain("message-2024");
});

it("filters a muted background group by local member or keyword without official markers", async () => {
  const { emptyDesktopReminder } = await import("@/domain/im/group-notifications");
  const { writeDesktopReminder } = await import("@/client/im/desktop-group-reminder");
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, v: string) => values.set(key, v) });
  const rule = { ...emptyDesktopReminder(), enabled: true, members: [{ id: "17", name: "小陈" }], keywords: ["验收", "Release"] };
  writeDesktopReminder("another-account", "101", rule);
  writeDesktopReminder("test-account", "202", rule);
  const memberHit = { ...message("2024", 11), sender_id: 17 };
  const wordHit = { ...message("2025", 12), text: "release", content: "release", sender_id: 33 };
  const ordinary = { ...message("2026", 13), sender_id: 33 };
  const lastHit = { ...message("2027", 14), sender_id: 17 };
  const summary = { ...message("2027", 14), content: "[图片]" };
  vi.mocked(transport.fetchMessages).mockImplementation(async request => ({
    ...page("202", [contacts[1].message, memberHit, wordHit, ordinary, lastHit].filter(m => BigInt(m.id!) < BigInt(request.maxMid!))),
    hasMore: false, nextCursor: null,
  }));
  vi.mocked(transport.fetchContacts).mockResolvedValue({ ok: true, accountId: "test-account",
    contacts: [contacts[0], { ...contacts[1], groupNotificationSetting: "1", isMuted: true, message: summary }], upstream: upstreamOk });
  await controller.refreshContacts();
  await controller.refreshContacts();
  expect(controller.getSnapshot().contacts[0].desktopReminder).toBeUndefined();
  expect(toasts.mock.calls.map(([notice]) => notice.body)).toEqual([
    expect.stringContaining("[特别提醒] 用户: message-2024"), expect.stringContaining("[特别提醒] 用户: release"),
    expect.stringContaining("[特别提醒] 用户: message-2027"),
  ]);
});

it.each([true, false])("honors the saved desktop mode (mute ordinary: %s) despite the opposite account mode", async mute => {
  const { emptyDesktopReminder } = await import("@/domain/im/group-notifications");
  vi.spyOn(await import("@/client/im/desktop-group-reminder"), "readDesktopReminder")
    .mockImplementation((_account, id) => id === "202" ? { ...emptyDesktopReminder(), enabled: mute } : undefined);
  const ordinary = { ...message("2024", 11), sender_id: 42 };
  const mention = { ...message("2025", 12), sender_id: 42, group_chat_xinfo: { at: 1 } };
  vi.mocked(transport.fetchMessages).mockResolvedValue({ ...page("202", [ordinary, mention]), hasMore: false });
  vi.mocked(transport.fetchContacts).mockResolvedValue({ ok: true, accountId: "test-account", upstream: upstreamOk,
    contacts: [contacts[0], { ...contacts[1], groupNotificationSetting: mute ? "0" : "1", isMuted: !mute, message: mention }],
  });
  await controller.refreshContacts();
  await controller.refreshContacts();
  expect(toasts).toHaveBeenCalledTimes(mute ? 0 : 2);
});

it.each(["特别提醒", "红包通知", "空降通知", "@我"])("uses a confirmed %s summary while group history is unavailable", async type => {
  const rule = { enabled: true, members: [], keywords: ["keyword"], mentions: true, redPackets: true, airborne: true };
  vi.spyOn(await import("@/client/im/desktop-group-reminder"), "readDesktopReminder")
    .mockImplementation((_account, id) => id === "202" ? rule : undefined);
  const incoming = { ...message("2024", 11), sender_id: 42,
    content: type === "特别提醒" ? "keyword" : "new message",
    group_chat_xinfo: type === "@我" ? { at: 1 } : undefined,
    groupNotice: type === "红包通知" || type === "空降通知" ? type : undefined,
  } as WeiboMessage;
  vi.mocked(transport.fetchMessages).mockResolvedValue({ ...page("202"), upstream: upstreamOffline });
  vi.mocked(transport.fetchContacts).mockResolvedValue({ ok: true, accountId: "test-account", upstream: upstreamOk,
    contacts: [contacts[0], { ...contacts[1], isMuted: true, message: incoming }],
  });
  await controller.refreshContacts();
  await controller.refreshContacts();
  expect(toasts).toHaveBeenCalledTimes(1);
  expect(toasts.mock.calls[0][0]).toMatchObject(type === "@我" ? { isMention: true } : { body: expect.stringContaining("[" + type + "]") });
});

it("counts and reminds only for visible arrivals in a filtered group, including a repeated poll", async () => {
  const { knownBanner } = await import("@/domain/im/banner-filter");
  const filter = { enabled: true, keys: ["known:luck"] };
  vi.mocked(transport.fetchContacts).mockResolvedValue({ ok: true, accountId: "test-account", upstream: upstreamOk,
    contacts: [{ ...contacts[0], bannerFilter: filter }, contacts[1]] });
  await controller.refreshContacts();
  const hidden: WeiboMessage = { ...message("1014", 11), type: 321, sub_type: 101, kind: "system-notice",
    group_chat_xinfo: { at: 1 }, banner: knownBanner("luck") };
  vi.mocked(transport.fetchPoll).mockResolvedValue({ ok: true, accountId: "test-account",
    conversationKey: "group:101", newMessages: [hidden], upstream: upstreamOk });
  await vi.advanceTimersByTimeAsync(4000);
  expect(controller.getSnapshot().contacts[0].unread_count).toBe(3);
  expect(toasts).not.toHaveBeenCalled();
  vi.mocked(transport.fetchPoll).mockResolvedValue({ ok: true, accountId: "test-account",
    conversationKey: "group:101", newMessages: [hidden, message("1015", 12)], upstream: upstreamOk });
  await vi.advanceTimersByTimeAsync(8000);
  expect(controller.getSnapshot().contacts[0].unread_count).toBe(4);
  expect(toasts.mock.calls.map(([toast]) => toast.body)).toEqual([expect.stringContaining("message-1015")]);
  expect(controller.getSnapshot().conversations["group:101"].messages.some(m => m.id === "1014")).toBe(true);
});

it("waits for a history-backed background message when its ID arrives first in contacts", async () => {
  const { knownBanner } = await import("@/domain/im/banner-filter");
  const pending = { ...message("2024", 11), summaryOnly: true };
  const filtered = { ...contacts[1], bannerFilter: { enabled: true, keys: ["known:luck"] }, message: pending };
  vi.mocked(transport.fetchContacts).mockResolvedValue({ ok: true, accountId: "test-account",
    contacts: [contacts[0], filtered], upstream: upstreamOk });
  const history = (items: WeiboMessage[]) => ({ ...page("202", items), hasMore: false, nextCursor: null });
  vi.mocked(transport.fetchMessages).mockResolvedValue(history([contacts[1].message, pending]));
  await controller.refreshContacts();
  expect(toasts).not.toHaveBeenCalled();
  const hidden = { ...message("2024", 11), banner: knownBanner("luck") };
  vi.mocked(transport.fetchMessages).mockResolvedValue(history([contacts[1].message, hidden]));
  await controller.refreshContacts();
  expect(toasts).not.toHaveBeenCalled();
  const next = { ...message("2025", 12), summaryOnly: true };
  vi.mocked(transport.fetchContacts).mockResolvedValue({ ok: true, accountId: "test-account",
    contacts: [contacts[0], { ...filtered, message: next }], upstream: upstreamOk });
  vi.mocked(transport.fetchMessages).mockResolvedValue(history([hidden]));
  await controller.refreshContacts();
  vi.mocked(transport.fetchMessages).mockResolvedValue(history([hidden, message("2025", 12)]));
  await controller.refreshContacts();
  await controller.refreshContacts();
  expect(toasts.mock.calls.map(([toast]) => toast.body)).toEqual([expect.stringContaining("message-2025")]);
});

it.each(["before", "during", "after", "no mention"])(
  "hands off an inspected unread head when its body arrives %s filter undo", async order => {
    await controller.acknowledge();
    vi.mocked(transport.postRead).mockClear();
    const mention = order !== "no mention";
    const first = { ...message("1015", 12), group_chat_xinfo: { at: mention ? 1 : 0 } };
    const next = { ...message("1016", 13), sender_id: 202 };
    const ok = { ok: true as const, accountId: "test-account", upstream: upstreamOk };
    const poll = async (...newMessages: WeiboMessage[]) => {
      vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ...ok, conversationKey: "group:101", newMessages });
      await vi.advanceTimersByTimeAsync(4000);
    };
    await poll(first);
    const filtered = { enabled: true, keys: ["known:receipt"] };
    const disabled = { enabled: false, keys: [] };
    const response = (bannerFilter: typeof filtered) => ({ ...ok, contacts: [{ ...contacts[0], message: next,
      bannerFilter, unread_count: 2, hasMention: bannerFilter.enabled && mention }, contacts[1]] });
    vi.mocked(transport.fetchContacts).mockResolvedValue(response(filtered));
    controller.bannerFilterSaved(ok.accountId, "101", filtered);
    await vi.advanceTimersByTimeAsync(0);
    const badge = () => {
      const { unread_count, hasMention } = controller.getSnapshot().contacts[0];
      return [unread_count, !!hasMention];
    };
    expect(badge()).toEqual([2, mention]);
    if (order === "before") await poll(next);
    const undo = deferred<transport.ContactsResponse>();
    vi.mocked(transport.fetchContacts).mockReturnValueOnce(undo.promise).mockResolvedValue(response(disabled));
    controller.bannerFilterSaved(ok.accountId, "101", disabled);
    if (order === "during") await poll(next);
    undo.resolve(response(disabled));
    await vi.advanceTimersByTimeAsync(0);
    const states = [badge()];
    if (order === "after" || !mention) await controller.acknowledge();
    await poll(next);
    states.push(badge());
    await controller.refreshContacts();
    states.push(badge());
    expect(states).toEqual([[2, mention], [2, mention], [2, mention]]);
    expect(transport.postRead).not.toHaveBeenCalled();
    expect(toasts).toHaveBeenCalledTimes(2);
    await poll(next, message("1017", 14));
    expect(badge()).toEqual([3, mention]);
    await controller.acknowledge();
    expect(badge()).toEqual([0, false]);
    expect(transport.postRead).toHaveBeenCalledOnce();
  });

it("serializes different reactions per row and ignores the same pending selection", async () => {
  const first = deferred<{ name: string; count: number; selected: boolean }[]>();
  const both = ["good", "点赞"].map(name => ({ name, count: 1, selected: true }));
  const send = vi.spyOn(transport, "postLike").mockReturnValueOnce(first.promise).mockResolvedValueOnce(both);
  const good = controller.setLike("1013", true, "good");
  const other = controller.setLike("1013", true, "点赞");
  await controller.setLike("1013", true, "good");
  expect(send).toHaveBeenCalledTimes(1);
  first.resolve(both.slice(0, 1));
  await Promise.all([good, other]);
  expect(send.mock.calls.map(call => call[4])).toEqual(["good", "点赞"]);
  expect(controller.getSnapshot().conversations["group:101"].messages[0].reactions).toEqual(both);
});

it("holds read verification across a local recall and a late pre-recall poll", async () => {
  const key = "group:101";
  const view = () => controller.getSnapshot().conversations[key];
  const original = view().messages.at(-1)!;
  const recalled = { ...original, kind: "recalled" as const, isSelf: true, isRecalled: true, hasRecallArchive: true };
  const pending = deferred<transport.PollResponse>();
  vi.mocked(transport.fetchPoll).mockReturnValueOnce(pending.promise);
  await vi.advanceTimersByTimeAsync(4000);
  const write = vi.spyOn(transport, "postRecall").mockResolvedValue({ state: "confirmed", message: recalled });
  await Promise.all([controller.recallMessage("test-account", key, "1013", false),
    controller.recallMessage("test-account", key, "1013", false)]);
  expect(write).toHaveBeenCalledOnce();
  const response = { ok: true as const, accountId: "test-account", conversationKey: key, upstream: upstreamOk } as const;
  pending.resolve({ ...response, newMessages: [original] });
  await vi.advanceTimersByTimeAsync(0);
  expect(view().messages.at(-1)).toEqual(recalled);
  await controller.acknowledge();
  expect(transport.postRead).not.toHaveBeenCalled();
  vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ...response, newMessages: [recalled] });
  await vi.advanceTimersByTimeAsync(4000);
  await controller.acknowledge();
  expect(transport.postRead).toHaveBeenCalledOnce();
});
