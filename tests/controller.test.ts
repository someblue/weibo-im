import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImController } from "@/client/im/controller";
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

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { visibilityState: "visible" });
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

describe("Astro state-machine acceptance", () => {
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

  it("merges same-id recall updates and never notifies duplicate polling messages", async () => {
    vi.mocked(transport.fetchPoll).mockResolvedValue({ ok: true, accountId: "test-account", conversationKey: "group:101", newMessages: [message("1014", 11)], upstream: upstreamOk });
    await vi.advanceTimersByTimeAsync(8000);
    expect(toasts).toHaveBeenCalledTimes(1);
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({ ok: true, accountId: "test-account", conversationKey: "group:101", newMessages: [{ ...message("1014", 11), isRecalled: true }], upstream: upstreamOk });
    await vi.advanceTimersByTimeAsync(4000);
    expect(controller.getSnapshot().conversations["group:101"].messages.find(entry => entry.id === "1014")?.isRecalled).toBe(true);
    expect(toasts).toHaveBeenCalledTimes(1);
  });

  it("publishes upstream reachability from contacts and poll reads", async () => {
    expect(controller.getSnapshot().upstream).toEqual(upstreamOk);
    vi.mocked(transport.fetchPoll).mockResolvedValueOnce({
      ok: true, accountId: "test-account", conversationKey: "group:101",
      newMessages: [], upstream: upstreamOffline,
    });
    await vi.advanceTimersByTimeAsync(4000);
    expect(controller.getSnapshot().upstream).toEqual(upstreamOffline);
    expect(controller.getSnapshot().contactsError).toBeNull();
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
