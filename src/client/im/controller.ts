import type { RecallStatus } from "@/domain/im/recall";
import { navigateQuote, type QuoteResult } from "./quote-navigation";
import { WeiboContact, WeiboMessage, WeiboReaction, IMSettings } from "@/types/im";
import type { PollGap, UpstreamStatus } from "@/types/api";
import {
  getContactConversationKey,
  parseConversationKey,
  reconcileContacts,
} from "@/domain/im/conversation";
import {
  getMessageId, getMessageSenderId, mergeMessages, isMessageMention, isMessageRecalled, MESSAGE_RENDER_WINDOW_SIZE,
} from "@/domain/im/message";
import { parseMessageContent } from "@/domain/im/message-content";
import { areStructurallyEqual } from "@/domain/im/structural-equality";
import { readDesktopReminder, writeDesktopReminder } from "./desktop-group-reminder";
import type { DesktopGroupReminder } from "@/types/im";
import { canRevealMessage, hidesBanner, type BannerFilter } from "@/domain/im/banner-filter";
import { contactGroupRules, groupException, matchesDesktopReminder } from "@/domain/im/group-notifications";
import * as transport from "@/client/im/transport";
import { MessageSounds, notifyDesktop } from "@/client/im/notifications";

// Keep confirmed unread IDs through delivery. The summary and the body can
// each supply a mention the other omits.
type UnreadPreview = { id: string; message: WeiboMessage; hasMention: boolean; countedByContact?: true };

/** Older IDs to check locally before resuming the original history cursor. */
type SavedHistory = { ids: string[]; nextCursor: string | null; hasMore: boolean; revision?: string };

export interface ConversationViewState {
  recalls?: Record<string, RecallStatus>;
  messages: WeiboMessage[];
  savedHistory?: SavedHistory;
  /** A revision changed with older restored windows still outside the DOM. */
  verifyHistoryMoves?: boolean;
  loading: boolean;
  loadingHistory: boolean;
  hasMoreHistory: boolean;
  nextCursor: string | null;
  /** Last head joined to the open view, independent of the older-page cursor. */
  pollAfter?: string;
  pollGap?: PollGap;
  retryingGap?: boolean;
  backfillRevision?: number;
  historyError?: string;
  error: string | null;
  readState: "idle" | "pending" | "acknowledged" | "error";
  readError: string | null;
  awaitingBodyId: string | null;
  /** A leading contact head that a conversation-wide receipt must wait for. */
  unreadPreviewId: string | null;
  groupPreview?: { id: string; unread: boolean; sender: string | null };
  pendingPreviews?: readonly UnreadPreview[];
  /** While inactive the contact displays the total, including these previews. */
  inactivePreviews?: { head: string; total: number; base: number; hasMention?: boolean; items: readonly UnreadPreview[] };
  initialUnreadCount: number;
  openingLatestId: string | null;
  /** A search-driven backward extension of this conversation's window is paging right now. */
  searchExtending: boolean;
  /** Why the last extension stopped early; the pages fetched before it are kept. */
  searchExtendError: string | null;
}

export interface ImSnapshot {
  accountId: string;
  /** A new login can reuse both the account ID and every message ID. */
  toastSession: symbol | null;
  readVerification: "checking" | "failed" | null;
  contacts: WeiboContact[];
  contactsLoading: boolean;
  contactsError: string | null;
  /**
   * The failure code behind `contactsError`, so the UI can tell "never logged in"
   * (`SESSION_MISSING`) from "the session stopped working" (`SESSION_EXPIRED`). Those need
   * different words and, on the desktop, the same button.
   */
  contactsErrorCode: string | null;
  selectedKey: string | null;
  conversations: Record<string, ConversationViewState>;
  /**
   * Reachability of the two upstream channels, kept apart on purpose.
   *
   * They were one field, written by both the 12s contact refresh and the 4s message poll, so a
   * conversation whose messages could not be fetched had its warning erased by the next healthy
   * contact read and re-raised 4s later — the banner blinked instead of staying on (S-52).
   */
  contactsUpstream: UpstreamStatus | null;
  messagesUpstream: UpstreamStatus | null;
  /** Derived from the two above; what the UI actually renders. Recomputed on every publish. */
  upstream: UpstreamSummary;
}

/** The reachability question the UI asks, answered across both channels at once. */
export interface UpstreamSummary {
  errorCode: string | null;
  /** Either channel failed its most recent upstream read. */
  offline: boolean;
  /** The failure is one only a re-login can clear, so the UI must offer that exit. */
  sessionExpired: boolean;
  /** Unix seconds of the most recent success across both channels; null if neither ever did. */
  lastSyncedAt: number | null;
}

/**
 * Session failures are the one upstream error a reader cannot wait out. The server may serve them
 * as a 200 carrying cached rows (ADR-0003), in which case this code inside `upstream.error` is the
 * only evidence that the session is dead rather than the network being slow.
 */
export function isSessionFailureCode(code: string | null | undefined): boolean {
  return code === "SESSION_MISSING" || code === "SESSION_EXPIRED";
}

function isIdentityFailure(error: unknown): error is transport.ImTransportError {
  return error instanceof transport.ImTransportError && (error.status === 401 || error.code === "ACCOUNT_MISMATCH");
}

const EMPTY_UPSTREAM_SUMMARY: UpstreamSummary = {
  errorCode: null, offline: false, sessionExpired: false, lastSyncedAt: null,
};

function summarizeUpstream(
  contacts: UpstreamStatus | null,
  messages: UpstreamStatus | null
): UpstreamSummary {
  const channels = [contacts, messages].filter((channel): channel is UpstreamStatus => channel !== null);
  const failed = channels.filter(channel => channel.status === "unreachable");
  const expiry = failed.find(channel => isSessionFailureCode(channel.error?.code));
  const fetchedTimes = (failed.length ? failed : channels)
    .map(channel => channel.fetchedAt)
    .filter((fetchedAt): fetchedAt is number => typeof fetchedAt === "number");
  return {
    errorCode: (expiry ?? failed[0])?.error?.code ?? null,
    offline: failed.length > 0,
    sessionExpired: channels.some(channel => isSessionFailureCode(channel.error?.code)),
    lastSyncedAt: fetchedTimes.length ? Math.max(...fetchedTimes) : null,
  };
}

function sameUpstreamSummary(left: UpstreamSummary, right: UpstreamSummary): boolean {
  return left.errorCode === right.errorCode && left.offline === right.offline && left.sessionExpired === right.sessionExpired &&
    left.lastSyncedAt === right.lastSyncedAt;
}

export interface ControllerOptions {
  settings: IMSettings;
  onToast: (toast: { title: string; body: string; isMention?: boolean; toastSession?: symbol }) => void;
  /**
   * Asks the desktop host to renew an expired session without the user (ADR-0005); resolves
   * whether it did. Absent outside the desktop app, where expiry goes straight to the prompt.
   */
  renewSession?: () => Promise<boolean>;
}

function notificationPolicy(contact: WeiboContact, message: WeiboMessage, settings: IMSettings) {
  const mention = isMessageMention(message);
  const rules = contactGroupRules(contact);
  const notice = contact.groupNotices?.[String(message.mid ?? message.id)] ?? message.groupNotice;
  const exception = matchesDesktopReminder(contact.desktopReminder, message) ? "特别提醒" : rules ? groupException(rules, notice ? { ...message, groupNotice: notice } : message) : null;
  const allowedMention = mention && (rules?.mode !== "custom" || rules.mentions);
  const muted = rules ? rules.mode !== "all" : contact.isMuted;
  const allowed = allowedMention || (!settings.notifyOnMentionOnly && !settings.doNotDisturb && (!muted || !!exception));
  return { mention, rules, notice, exception, allowedMention, allowed };
}

export const EMPTY_VIEW: ConversationViewState = {
  messages: [], loading: false, loadingHistory: false, hasMoreHistory: false,
  pollAfter: undefined, pollGap: undefined, retryingGap: false, backfillRevision: 0, historyError: undefined,
  nextCursor: null, error: null, readState: "idle", readError: null, awaitingBodyId: null, unreadPreviewId: null,
  initialUnreadCount: 0, openingLatestId: null,
  searchExtending: false, searchExtendError: null,
};

type RequestKind = "load" | "history" | "poll" | "read" | "extend" | "gap" | "recall";

function newerThan(id: string, baseline: string) {
  return /^\d+$/.test(id) && /^\d+$/.test(baseline) && BigInt(id) > BigInt(baseline);
}

function newestId(messages: WeiboMessage[], baseline = "0") {
  // Render order is by time, which need not increase with the message ID.
  for (const message of messages) {
    const id = getMessageId(message);
    if (newerThan(id, baseline)) baseline = id;
  }
  return baseline === "0" ? undefined : baseline;
}

// A timestamp or mention badge alone paints a bubble even when the body is missing.
function hasBody(message: WeiboMessage) {
  return !message.summaryOnly && (isMessageRecalled(message) ||
    parseMessageContent(message).some(segment => segment.kind !== "text" || segment.text.trim().length > 0));
}

export function waitingForReadBody(view: ConversationViewState) {
  const latest = view.messages.at(-1);
  return !!view.awaitingBodyId || !!view.unreadPreviewId ||
    !!view.pendingPreviews?.some(item => item.message.summaryOnly) || (!!latest && !hasBody(latest));
}

// A successful HTTP response can contain only an older local archive. Only a
// healthy latest page (including a subsequent poll) can verify the opening unread.
function pendingBody(target: string | null, messages: WeiboMessage[], upstream: UpstreamStatus) {
  if (!target || upstream.status !== "ok") return target;
  return messages.some(message => (getMessageId(message) === target || newerThan(getMessageId(message), target)) &&
    hasBody(message)) ? null : target;
}

// The unread boundary can be a collapsed banner. The pane checks the
// last visible body, including a banner temporarily revealed by a jump.
function readTargets(view: ConversationViewState, filter?: BannerFilter) {
  const ids = new Set([view.awaitingBodyId, view.unreadPreviewId]);
  for (let i = view.messages.length - 1; i >= 0; i--) {
    const row = view.messages[i];
    ids.add(getMessageId(row));
    if (!hidesBanner(filter, row)) break;
  }
  return ids;
}

function replaceQuoteRow(changes: Map<WeiboMessage, WeiboMessage>, row: WeiboMessage, next: WeiboMessage) {
  if (next.summaryOnly || (isMessageRecalled(row) && !isMessageRecalled(next))) return;
  if (row.hasRecallArchive && !next.hasRecallArchive) return;
  if (!areStructurallyEqual(row, next)) changes.set(row, next);
}

/** Per-page size for search extension; the messages route caps `count` at 100. */
const EXTEND_PAGE_SIZE = 100;
/**
 * Safety valve: an upstream that keeps handing out fresh cursors for pages we already hold would
 * otherwise page forever. Three times the ideal round trips is generous; the user can click again.
 */
const EXTEND_PAGE_BUDGET_FACTOR = 3;
const FOREGROUND_POLL_MS = 4_000;
const HIDDEN_POLL_MS = 30_000;
const FOREGROUND_CONTACTS_MS = 12_000;
const HIDDEN_CONTACTS_MS = 60_000;
const MAX_CACHED_CONVERSATIONS = 8;
/** A renewal that failed, or that Weibo still rejects, is not retried on every poll. */
const SESSION_RENEWAL_COOLDOWN_MS = 60_000;

/** `fetchedAt` is diagnostic metadata; the UI only changes when reachability/error changes. */
function sameUpstreamState(left: UpstreamStatus | null, right: UpstreamStatus): boolean {
  return left?.status === right.status &&
    left?.error?.code === right.error?.code &&
    left?.error?.message === right.error?.message;
}

function verifiesLatestPage(upstream: UpstreamStatus) {
  return upstream.status === "ok" && upstream.fetchedAt !== null && !upstream.cacheOnly;
}

function exactHead(contact: WeiboContact) {
  const id = getMessageId(contact.message);
  if (/^[1-9]\d*$/.test(id) && String(contact.message.mid ?? id) === id) return id;
}

function knownUnreadHead(contact: WeiboContact) {
  if (contact.unreadCountUnknown || !Number.isSafeInteger(contact.unread_count) || contact.unread_count < 0) return;
  return exactHead(contact);
}

function pendingContactBody(
  active: ConversationViewState, preview: WeiboContact | undefined,
  upstream: UpstreamStatus, messagesUpstream: UpstreamStatus | null,
) {
  if (!preview) return null;
  // A failed filter inspection can still identify a newer message. Its fallback
  // count, even zero, cannot authorize a receipt for the whole group.
  if (preview.bannerFilter?.enabled && (!verifiesLatestPage(upstream) || upstream.error || !exactHead(preview))) {
    return active.unreadPreviewId;
  }
  const unverified = preview.bannerFilter?.enabled && preview.message.summaryOnly;
  if (!unverified && !preview.unread_count && !preview.hasMention && !preview.unreadCountUnknown) return null;
  const id = getMessageId(preview.message);
  const latest = active.messages.at(-1);
  return id && (!latest || messagesUpstream?.status !== "ok" || newerThan(id, getMessageId(latest))) ? id : null;
}

function groupPreview(contact?: WeiboContact) {
  if (!contact || contact.user.type !== 2 || contact.bannerFilter?.enabled || !hasBody(contact.message) ||
      contact.message.isSelf || isMessageRecalled(contact.message)) return;
  const id = knownUnreadHead(contact);
  if (id) return { id, unread: contact.unread_count > 0, sender: getMessageSenderId(contact.message) };
}

// Only a matching body can promote a summary. Keep its contribution identifiable
// until read or withdrawn, even if the next contact refresh is still in flight.
function handOffPreviews(
  held: readonly UnreadPreview[] | undefined, page: WeiboMessage[],
  previous?: ReadonlyMap<string, WeiboMessage>, arrival?: WeiboMessage, readMid?: string
) {
  if (!held?.length && !arrival) return;
  const rows = new Map(page.map(message => [getMessageId(message), message]));
  const remaining: UnreadPreview[] = [];
  for (const item of held ?? []) {
    const body = rows.get(item.id) ?? previous?.get(item.id);
    if ((readMid && !newerThan(item.id, readMid)) || (body && isMessageRecalled(body))) continue;
    if (body?.isSelf && item.message.summaryOnly) continue;
    if (item.countedByContact && body && hasBody(body)) continue;
    const hasMention = item.hasMention || (!!body && isMessageMention(body));
    if (body && !body.isSelf && (item.message.summaryOnly || hasMention !== item.hasMention) && hasBody(body)) {
      remaining.push({ id: item.id, message: body, hasMention });
    } else remaining.push(item);
  }
  if (arrival) remaining.push({ id: getMessageId(arrival), message: arrival, hasMention: isMessageMention(arrival) });
  if (!remaining.length) return;
  return held?.length === remaining.length && remaining.every((item, i) => item === held[i]) ? held : remaining;
}

// Inspection includes bodies the open page may still lack. Keep their IDs
// through undo, so delivery can notify without contributing a second badge.
function transferFilterPreviews(view: ConversationViewState, previous: WeiboContact, contact: WeiboContact) {
  const head = knownUnreadHead(contact);
  const pending: UnreadPreview[] = [];
  for (const item of view.pendingPreviews ?? []) {
    if (!item.message.summaryOnly || (item.id === head && isMessageRecalled(contact.message))) continue;
    pending.push({ ...item, countedByContact: true });
  }
  if (head && view.unreadPreviewId === head && contact.unread_count && !contact.message.summaryOnly &&
      !contact.message.isSelf && !isMessageRecalled(contact.message) && !hidesBanner(contact.bannerFilter, contact.message) &&
      !pending.some(item => item.id === head)) {
    pending.push({ id: head, message: { ...contact.message, summaryOnly: true },
      hasMention: isMessageMention(contact.message), countedByContact: true });
  }
  // Retain the identity of an earlier delivered mention so a recall or
  // verified read can retire it independently of the last message.
  if (contact.hasMention && head && contact.unread_count > 1) {
    const mentions = view.pendingPreviews?.filter(item => item.hasMention && !item.message.summaryOnly) ?? [];
    const id = getMessageId(previous.message);
    if (previous.hasMention && isMessageMention(previous.message) && !previous.message.isSelf &&
        !pending.some(item => item.id === id) && !mentions.some(item => item.id === id)) {
      mentions.push({ id, message: previous.message, hasMention: true });
    }
    for (const item of mentions) {
      if (pending.length >= contact.unread_count || !newerThan(head, item.id) ||
          isMessageRecalled(item.message) || hidesBanner(contact.bannerFilter, item.message)) continue;
      pending.push(item);
    }
  }
  return pending;
}

// Only confirmed IDs contribute. Contact totals are not per-message evidence.
function withPendingUnread(snapshot: ImSnapshot) {
  const key = snapshot.selectedKey;
  const view = key ? snapshot.conversations[key] : undefined;
  const pending = view?.pendingPreviews?.filter(item => !item.countedByContact);
  const latest = pending?.at(-1);
  if (!pending || !latest) return snapshot;
  const index = snapshot.contacts.findIndex(contact => getContactConversationKey(contact) === key);
  const contact = snapshot.contacts[index];
  if (!contact) return snapshot;
  const contacts = snapshot.contacts.slice();
  contacts[index] = { ...contact,
    message: newerThan(latest.id, getMessageId(contact.message)) ? latest.message : contact.message,
    unread_count: contact.unread_count + pending.length,
    hasMention: contact.hasMention || pending.some(item => item.hasMention) };
  return { ...snapshot, contacts };
}

export class ImController {
  private snapshot: ImSnapshot = {
    accountId: "", toastSession: null, readVerification: null, contacts: [], contactsLoading: true, contactsError: null, contactsErrorCode: null,
    selectedKey: null, conversations: {},
    contactsUpstream: null, messagesUpstream: null, upstream: EMPTY_UPSTREAM_SUMMARY,
  };
  private displaySnapshot = this.snapshot;
  private listeners = new Set<() => void>();
  private requests = new Map<RequestKind, AbortController>();
  private restoring?: { ids: Set<string>; invalidated: boolean };
  private pollRecalls?: Set<string>;
  private archiveRead?: { id: string; notice: WeiboMessage; invalidated: boolean };
  // Only the active load/poll verifies the head. History reads also update messagesUpstream.
  private latestPageVerified = false;
  // Local projections since this page was requested. A row that was only a
  // neighbour when the page arrived can become the read target afterwards.
  private readonly unverifiedProjections = new Map<string, { read: boolean; quote?: WeiboMessage }>();
  private recheckReadAfterPoll = false;
  private contactsRequest: AbortController | null = null;
  private refreshingFilterKey: string | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private contactsTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private running = false;
  private contactVersions = new Map<string, number>();
  private mentionVersions = new Map<string, number>();
  private acknowledgedLatest = new Map<string, string>();
  private pendingGroupHistory = new Map<string, string>();
  private notified = new Set<string>();
  private sounds = new MessageSounds<{ key: string; message: WeiboMessage }>();
  // History and contact summaries are polled independently. Keep only live messages which
  // might acquire an official reminder label in the other response.
  private awaitingGroupNotice = new Map<string, { message: WeiboMessage; toastSession: symbol | null }>();
  private conversationAccess = new Map<string, number>();
  private accessSequence = 0;
  private renewal: Promise<boolean> | null = null;
  private lastRenewalAt = -Infinity;
  /** A contact refresh can discover an account change before the desktop signals it. */
  private sessionEpoch = 0;

  constructor(private options: ControllerOptions) {}

  getSnapshot = () => this.displaySnapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  configure = (options: ControllerOptions) => {
    const previous = this.options.settings;
    this.options = options;
    if (previous !== options.settings) this.recheckSounds(this.snapshot.contacts);
  };

  previewSound = () => this.sounds.play();

  private recheckSounds(contacts: WeiboContact[]) {
    const { settings } = this.options;
    this.sounds.cancelWhere(source => {
      if (!settings.soundEnabled) return true;
      if (!source) return false; // Explicit preview, independent of conversation and DND.
      const contact = contacts.find(item => getContactConversationKey(item) === source.key);
      return !contact || hidesBanner(contact.bannerFilter, source.message) ||
        !notificationPolicy(contact, source.message, settings).allowed;
    });
  }

  private isDocumentHidden() {
    return typeof document !== "undefined" && document.visibilityState === "hidden";
  }

  private handleVisibilityChange = () => {
    if (!this.running) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.contactsTimer) clearTimeout(this.contactsTimer);
    this.pollTimer = null;
    this.contactsTimer = null;

    if (this.isDocumentHidden()) {
      // Background polling remains alive for notifications, just at a battery-friendly cadence.
      this.schedulePoll();
      this.scheduleContactsRefresh();
      return;
    }

    // A foreground restore should not wait for whichever background deadline happened to be armed.
    this.publish({ readVerification: "checking" });
    void this.refreshContacts();
    this.resumeActiveConversation();
  };

  /**
   * Re-enters whichever loop the active conversation belongs in: a conversation whose initial
   * load failed has no cursors and no messages, so polling it would leave it half-built — it
   * needs the full load retried instead.
   */
  private resumeActiveConversation() {
    const key = this.snapshot.selectedKey;
    const view = key ? this.snapshot.conversations[key] : null;
    if (view && view.error !== null) {
      void this.loadConversation();
      return;
    }
    void this.poll();
  }

  /**
   * Rearms the recovery timer after a failed initial load, at the poll cadence.
   *
   * Nothing else will: `loadConversation` enters through `cancelSelection`, which clears the poll
   * timer, and its failure path used to return without arming anything — so one failed first page
   * froze that conversation for good, and the reader had to notice and click their way out of it
   * (S-52). Reusing `pollTimer` keeps cancellation and the hidden/foreground cadence in one place.
   */
  private scheduleLoadRetry() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.running) {
      this.pollTimer = setTimeout(
        () => { void this.loadConversation(); },
        this.isDocumentHidden() ? HIDDEN_POLL_MS : FOREGROUND_POLL_MS
      );
    }
  }

  private publish(patch: Partial<ImSnapshot>) {
    const merged = { ...this.snapshot, ...patch };
    // Derived, so no caller has to remember to update it; kept referentially stable when
    // unchanged, because `useSyncExternalStore` hands this object straight to React.
    const summary = summarizeUpstream(merged.contactsUpstream, merged.messagesUpstream);
    // Cached rows can survive expiry. Retire their cards in the same snapshot as the prompt.
    if (!merged.accountId || summary.sessionExpired || this.renewal) {
      merged.toastSession = null;
    } else if (!this.snapshot.accountId || patch.contactsUpstream?.status === "ok" || this.snapshot.upstream.sessionExpired) {
      merged.toastSession ??= Symbol();
    }
    if (merged.toastSession !== this.snapshot.toastSession || patch.accountId === "") this.sounds.clear();
    else if (patch.contacts) this.recheckSounds(merged.contacts);
    // All accepted pages meet here, including reloads and gap repairs. An empty or
    // trimmed window says nothing about a missing message; only a recall retires it.
    if (patch.conversations && (this.sounds.hasActive || this.awaitingGroupNotice.size)) {
      for (const [key, view] of Object.entries(patch.conversations)) {
        if (view.messages === this.snapshot.conversations[key]?.messages) continue;
        for (const message of view.messages) this.forgetWithdrawn(key, message);
      }
    }
    merged.upstream = sameUpstreamSummary(this.snapshot.upstream, summary)
      ? this.snapshot.upstream
      : summary;
    this.snapshot = merged;
    this.displaySnapshot = withPendingUnread(merged);
    this.listeners.forEach(listener => listener());
  }

  private patchView(key: string, patch: Partial<ConversationViewState>) {
    const conversations = {
      ...this.snapshot.conversations,
      [key]: { ...(this.snapshot.conversations[key] || EMPTY_VIEW), ...patch },
    };
    this.conversationAccess.set(key, ++this.accessSequence);
    const keys = Object.keys(conversations);
    if (keys.length > MAX_CACHED_CONVERSATIONS) {
      keys
        .filter(candidate => candidate !== this.snapshot.selectedKey)
        .sort((left, right) =>
          (this.conversationAccess.get(left) ?? 0) - (this.conversationAccess.get(right) ?? 0)
        )
        .slice(0, keys.length - MAX_CACHED_CONVERSATIONS)
        .forEach(candidate => {
          delete conversations[candidate];
          this.conversationAccess.delete(candidate);
        });
    }
    this.publish({ conversations });
  }

  private updateContact(key: string, update: (contact: WeiboContact) => WeiboContact,
    page?: Pick<ImSnapshot, "conversations" | "messagesUpstream">) {
    this.contactVersions.set(key, (this.contactVersions.get(key) || 0) + 1);
    this.publish({ ...page, contacts: this.snapshot.contacts.map(contact =>
      getContactConversationKey(contact) === key ? update(contact) : contact) });
  }

  private cancelSelection() {
    this.generation += 1;
    this.restoring = undefined;
    this.pollRecalls = undefined;
    this.archiveRead = undefined;
    this.latestPageVerified = false;
    this.unverifiedProjections.clear();
    this.recheckReadAfterPoll = false;
    this.requests.forEach(request => request.abort());
    this.requests.clear();
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private begin(kind: RequestKind) {
    this.requests.get(kind)?.abort();
    const request = new AbortController();
    this.requests.set(kind, request);
    const generation = this.generation;
    return {
      request,
      current: () => this.running && !request.signal.aborted &&
        generation === this.generation && this.requests.get(kind) === request,
    };
  }

  start = () => {
    if (this.running) return;
    this.running = true;
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
    }
    void this.refreshContacts();
  };

  stop = () => {
    this.running = false;
    this.sounds.clear();
    this.cancelSelection();
    this.contactsRequest?.abort();
    if (this.contactsTimer) clearTimeout(this.contactsTimer);
    this.contactsTimer = null;
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    }
  };

  private resetAccount(message: string, code: string | null = null) {
    this.sessionEpoch += 1;
    this.renewal = null;
    this.cancelSelection();
    this.contactVersions.clear();
    this.refreshingFilterKey = null;
    this.mentionVersions.clear();
    this.acknowledgedLatest.clear();
    this.notified.clear();
    this.awaitingGroupNotice.clear();
    this.pendingGroupHistory.clear();
    this.conversationAccess.clear();
    this.accessSequence = 0;
    this.publish({ accountId: "", readVerification: null, contacts: [], selectedKey: null, conversations: {},
      contactsLoading: false, contactsError: message, contactsErrorCode: code,
      contactsUpstream: null, messagesUpstream: null });
  }

  /** A desktop credential change invalidates every outstanding response immediately. */
  sessionChanged = (loggedOut = false) => {
    this.contactsRequest?.abort();
    this.contactsRequest = null;
    if (this.contactsTimer) clearTimeout(this.contactsTimer);
    this.contactsTimer = null;
    this.resetAccount(loggedOut ? "尚未登录微博" : "", loggedOut ? "SESSION_MISSING" : null);
    if (!loggedOut) void this.refreshContacts();
    else this.scheduleContactsRefresh();
  };

  private handleFailure(error: unknown): string {
    const message = error instanceof Error ? error.message : "请求失败，请重试";
    if (isIdentityFailure(error)) {
      const code = error.code;
      const reset = () => {
        // A failed poll may race a contact refresh, including its group history lookups.
        this.contactsRequest?.abort();
        this.resetAccount(message, code);
      };
      if (code !== "SESSION_EXPIRED" || !this.renewSession(reset)) reset();
      else if (this.snapshot.toastSession) this.publish({ toastSession: null });
    }
    return message;
  }

  /**
   * An expired session is first handed to the desktop host, which can usually renew it the way
   * a browser would; only when that fails does the reader see the login prompt. Concurrent
   * failures share one renewal. Returns whether a renewal now decides the outcome.
   */
  private renewSession(onFailure: () => void): boolean {
    const renew = this.options.renewSession;
    const epoch = this.sessionEpoch;
    if (!this.renewal) {
      if (!renew || Date.now() - this.lastRenewalAt < SESSION_RENEWAL_COOLDOWN_MS) return false;
      this.lastRenewalAt = Date.now();
      this.renewal = renew().catch(() => false).finally(() => {
        if (this.sessionEpoch === epoch) this.renewal = null;
      });
      this.publish({ readVerification: "checking" });
    }
    void this.renewal.then((renewed) => {
      if (!this.running || epoch !== this.sessionEpoch) return;
      if (!renewed) {
        onFailure();
        return;
      }
      // The account is the same UID, so its state stays; only the failed reads are repeated.
      void this.refreshContacts();
      if (this.snapshot.selectedKey) void this.loadConversation();
    });
    return true;
  }

  refreshContacts = async () => {
    this.contactsRequest?.abort();
    if (this.contactsTimer) clearTimeout(this.contactsTimer);
    const request = new AbortController();
    this.contactsRequest = request;
    const capturedVersions = new Map(this.contactVersions);
    let archiveRead: Promise<void> | undefined;
    const wasEmpty = !this.snapshot.accountId;
    if (wasEmpty) this.publish({ contactsLoading: true, contactsError: null, contactsErrorCode: null });
    else if (this.snapshot.readVerification === "failed") this.publish({ readVerification: "checking" });
    try {
      const { accountId, selectedKey: conversationKey } = this.snapshot;
      const result = await transport.fetchContacts({ signal: request.signal,
        recallFor: accountId && conversationKey ? { accountId, conversationKey } : undefined });
      if (!this.running || request.signal.aborted || this.contactsRequest !== request) return;
      if (this.snapshot.accountId && result.accountId !== this.snapshot.accountId) {
        this.resetAccount("账号已切换，已清除旧会话状态");
      }
      const existing = new Map(this.snapshot.contacts.map(contact => [getContactConversationKey(contact), contact]));
      // A contact refresh can lead the active history. Keep its total separate
      // from the poll's counter until the actual body arrives.
      const selectedKey = this.snapshot.selectedKey;
      const recheckFilter = this.refreshingFilterKey !== null && this.refreshingFilterKey === selectedKey;
      this.refreshingFilterKey = null;
      let conversations = this.snapshot.conversations;
      let missingArchive: WeiboMessage | undefined;
      const active = selectedKey && conversations[selectedKey];
      if (selectedKey && active && result.upstream.status === "ok") {
        const preview = result.contacts.find(contact => getContactConversationKey(contact) === selectedKey);
        let awaitingBodyId = active.awaitingBodyId;
        let messages = active.messages;
        if (preview && isMessageRecalled(preview.message)) {
          const id = getMessageId(preview.message);
          this.pollRecalls?.add(id);
          // A contact can confirm a recall before or after the last prepend.
          // Replace only the matching bubble, never insert a summary as a new row.
          const index = messages.findLastIndex(row => getMessageId(row) === id);
          const row = messages[index];
          const saved = result.activeRecall?.conversationKey === selectedKey ? result.activeRecall.message : undefined;
          const archive = saved?.hasRecallArchive && isMessageRecalled(saved) && getMessageId(saved) === id ? saved : undefined;
          if (row && (!isMessageRecalled(row) || (archive && !row.hasRecallArchive))) {
            messages = messages.slice();
            messages[index] = archive ?? { ...preview.message, time: row.time, created_at: row.created_at };
            // If the poll arrived first, its read evidence is now obsolete.
            if (readTargets(active, preview.bannerFilter).has(id)) {
              this.latestPageVerified = false;
              awaitingBodyId ??= id;
            }
          }
          // The request asked for a different chat's archive. Publish the recall
          // immediately, then look up only the displayed notice in local history.
          if (row && conversationKey !== selectedKey && !messages[index].hasRecallArchive) {
            missingArchive = messages[index];
          }
        }
        if (this.restoring && preview && !areStructurallyEqual(preview.message, existing.get(getContactConversationKey(preview))?.message)) {
          this.observeRow(getMessageId(preview.message));
        }
        const unreadPreviewId = pendingContactBody(active, preview, result.upstream, this.snapshot.messagesUpstream);
        const observed = groupPreview(preview);
        if (messages !== active.messages || active.awaitingBodyId !== awaitingBodyId ||
            active.unreadPreviewId !== unreadPreviewId || observed?.id !== active.groupPreview?.id ||
            observed?.unread !== active.groupPreview?.unread || observed?.sender !== active.groupPreview?.sender) {
          // An older contact can retire a displaced summary, never a delivered body.
          const head = preview && getMessageId(preview.message);
          const pendingPreviews = preview?.bannerFilter?.enabled ? active.pendingPreviews : active.pendingPreviews?.filter(item => {
            if (!head || !/^[1-9]\d*$/.test(head)) return true;
            if (item.id === head) return !isMessageRecalled(preview.message);
            return item.countedByContact || !item.message.summaryOnly || !newerThan(item.id, head);
          });
          conversations = { ...conversations, [selectedKey]: { ...active, messages, awaitingBodyId, unreadPreviewId, groupPreview: observed, pendingPreviews } };
        }
      }
      const refreshedContacts = result.contacts.map(contact => {
        const key = getContactConversationKey(contact);
        const previous = existing.get(key);
        const group = contact.user.type === 2;
        this.forgetWithdrawn(key, contact.message);
        const custom = group && contactGroupRules(contact)?.mode === "custom";
        const desktopReminder = group ? previous?.desktopReminder ?? readDesktopReminder(result.accountId, String(contact.user.id)) : undefined;
        if (desktopReminder) contact = { ...contact, desktopReminder };
        if (!previous) return custom ? { ...contact, isMuted: true } : contact;
        const changedDuringRequest = capturedVersions.get(key) !== this.contactVersions.get(key);
        const sameAcknowledgedMessage = this.acknowledgedLatest.get(key) === getMessageId(contact.message);
        const selected = key === this.snapshot.selectedKey;
        const previousId = getMessageId(previous.message);
        const summaryId = getMessageId(contact.message);
        // Undo can restore hidden rows. Accept that total once, then let ordinary
        // polls own the active badge again, even with a saved disabled setting.
        const undo = selected && contact.bannerFilter?.enabled === false &&
          (recheckFilter || previous.bannerFilter?.enabled !== false);
        const reconcileFilter = selected && (contact.bannerFilter?.enabled || undo);
        const behindPoll = reconcileFilter && /^\d+$/.test(previousId) &&
          /^\d+$/.test(summaryId) && BigInt(summaryId) < BigInt(previousId);
        const filtered = reconcileFilter ? this.snapshot.conversations[key] : undefined;
        const held = filtered?.pendingPreviews;
        const waiting = !previous.message.summaryOnly && filtered?.unreadPreviewId;
        // Failed filter inspections return summaryOnly with a fallback total.
        // Keep the current owner until a verified contact covers the held IDs.
        const fallback = selected && contact.bannerFilter?.enabled && contact.message.summaryOnly &&
          !previous.message.summaryOnly && (previous.unread_count > 0 || previous.hasMention);
        const incomplete = (undo || !!held?.length || waiting) && (filtered?.readState === "pending" ||
          !verifiesLatestPage(result.upstream) || !!result.upstream.error || contact.message.summaryOnly ||
          !knownUnreadHead(contact) || held?.some(item => newerThan(item.id, summaryId)));
        const protectRead = changedDuringRequest || sameAcknowledgedMessage || behindPoll || fallback || incomplete ||
          (selected && !reconcileFilter);
        // The unseen head may be ahead of the contact that still owns the badge.
        if (protectRead && waiting && conversations[key].unreadPreviewId !== waiting &&
            !newerThan(conversations[key].unreadPreviewId ?? "", waiting)) {
          conversations = { ...conversations, [key]: { ...conversations[key], unreadPreviewId: waiting } };
        }
        if (filtered && !protectRead) {
          // An ordinary summary describes only the last message. Undo cannot
          // disprove a mention in the same inspected batch.
          const displayed = undo && this.displaySnapshot.contacts.find(row => getContactConversationKey(row) === key);
          if (displayed && displayed.hasMention && previousId === summaryId &&
              contact.unread_count >= displayed.unread_count && !isMessageRecalled(contact.message)) {
            contact = { ...contact, hasMention: true };
          }
          const view = conversations[key];
          const pending = transferFilterPreviews(view, previous, contact);
          if (pending.length || held?.length) {
            conversations = { ...conversations, [key]: { ...view, pendingPreviews: pending.length ? pending : undefined } };
            const separate = pending.filter(item => !item.countedByContact);
            if (separate.length) contact = { ...contact, unread_count: contact.unread_count - separate.length,
              hasMention: !hidesBanner(contact.bannerFilter, contact.message) && isMessageMention(contact.message) };
          }
        }
        if (changedDuringRequest) contact = { ...contact, bannerFilter: previous.bannerFilter };
        // Keep ownership of the badge without freezing a withdrawn preview.
        if (protectRead) {
          let message = previous.message;
          if (previousId === summaryId) {
            if (selected && result.upstream.status === "ok" && isMessageRecalled(contact.message)) message = contact.message;
            else if (contact.message.groupNotice) message = { ...message, groupNotice: contact.message.groupNotice };
          }
          contact = { ...contact, message, unread_count: previous.unread_count, hasMention: previous.hasMention };
        }
        return { ...contact, isMuted: group ? custom || contact.isMuted : previous.isMuted,
          ...(changedDuringRequest && group ? { groupNotificationSetting: previous.groupNotificationSetting, isMuted: previous.isMuted } : {}) };
      });
      const contacts = reconcileContacts(this.snapshot.contacts, refreshedContacts);
      if (wasEmpty || !existing.size) {
        contacts.forEach(contact => this.notified.add(getContactConversationKey(contact) + ":" + getMessageId(contact.message)));
      }
      const nextUpstream = sameUpstreamState(this.snapshot.contactsUpstream, result.upstream)
        ? this.snapshot.contactsUpstream
        : result.upstream;
      // Local history masked the expiry; the banner already prompts, and a renewal may clear it.
      if (result.upstream.error?.code === "SESSION_EXPIRED") this.renewSession(() => {});
      // Cached contacts can identify a list without verifying a resumed session.
      const readVerification = this.renewal ? "checking" :
        result.upstream.status !== "ok" && (this.snapshot.readVerification || !this.snapshot.accountId) ? "failed" : null;
      if (recheckFilter || conversations !== this.snapshot.conversations || this.snapshot.readVerification !== readVerification ||
          this.snapshot.accountId !== result.accountId || contacts !== this.snapshot.contacts ||
          (!this.snapshot.toastSession && result.upstream.status === "ok") ||
          this.snapshot.contactsLoading || this.snapshot.contactsError !== null ||
          this.snapshot.contactsErrorCode !== null || nextUpstream !== this.snapshot.contactsUpstream) {
        this.publish({ accountId: result.accountId, readVerification, contacts, conversations, contactsLoading: false,
          contactsError: null, contactsErrorCode: null, contactsUpstream: nextUpstream });
      }
      if (missingArchive && selectedKey && this.snapshot.selectedKey === selectedKey) {
        this.archiveRead = { id: getMessageId(missingArchive), notice: missingArchive, invalidated: false };
      }
      if (this.archiveRead && result.upstream.status === "ok") archiveRead = this.restoreContactArchive();
      for (const contact of contacts) {
        const key = getContactConversationKey(contact);
        for (const [mid, groupNotice] of Object.entries(contact.groupNotices ?? {})) {
          const pending = this.awaitingGroupNotice.get(key + ":" + mid);
          if (pending) this.notify(contact, { ...pending.message, groupNotice }, pending.toastSession);
        }
      }
      if (!this.snapshot.selectedKey || !contacts.some(contact => getContactConversationKey(contact) === this.snapshot.selectedKey)) {
        if (contacts[0]) this.selectConversation(getContactConversationKey(contacts[0]));
        else this.changeSelection(null);
      } else if (!wasEmpty) {
        for (const contact of contacts) {
          const key = getContactConversationKey(contact);
          const previous = existing.get(key);
          if (!previous || key === this.snapshot.selectedKey) {
            this.pendingGroupHistory.delete(key);
            continue;
          }
          const latest = getMessageId(contact.message);
          const changed = latest !== getMessageId(previous.message);
          const local = contact.desktopReminder;
          const readHistory = contact.bannerFilter?.enabled || (local ? !local.enabled || local.members.length > 0 || local.keywords.length > 0 ||
            local.mentions || local.redPackets || local.airborne : contactGroupRules(contact)?.mode === "custom");
          if (readHistory && changed && /^\d+$/.test(getMessageId(previous.message)) && !this.pendingGroupHistory.has(key)) {
            this.pendingGroupHistory.set(key, getMessageId(previous.message));
          }
          if (readHistory && this.pendingGroupHistory.has(key)) {
            await this.notifyGroupHistory(contact, this.pendingGroupHistory.get(key)!, request.signal);
            if (request.signal.aborted) return;
          } else if (changed && (local || contact.unread_count > previous.unread_count)) this.notify(contact, contact.message);
        }
      }
    } catch (error) {
      if (!this.running || request.signal.aborted || this.contactsRequest !== request) return;
      this.refreshingFilterKey = null;
      const message = this.handleFailure(error);
      const code = error instanceof transport.ImTransportError ? error.code : null;
      // The renewal settles what the list shows; a prompt now would only flash.
      if (code === "SESSION_EXPIRED" && this.renewal) return;
      this.publish({ contactsLoading: false, contactsError: message, contactsErrorCode: code,
        readVerification: this.snapshot.readVerification ? "failed" : null });
    } finally {
      if (this.running && this.contactsRequest === request) {
        this.scheduleContactsRefresh();
      }
    }
    await archiveRead;
  };

  // New arrivals can invalidate even a one-row window. Keep an interrupted
  // lookup for the next ordinary refresh, with only one lookup in flight.
  private async restoreContactArchive() {
    const read = this.archiveRead;
    if (!read || this.requests.has("recall")) return;
    const { accountId: account, selectedKey: key } = this.snapshot;
    const { id, notice } = read;
    if (!key || !this.snapshot.conversations[key]?.messages.includes(notice)) {
      this.archiveRead = undefined;
      return;
    }
    const { request, current } = this.begin("recall");
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        read.invalidated = false;
        const { messages: [saved] } = await transport.fetchTimelineWindow(account, key, [id], request.signal);
        if (!current() || read !== this.archiveRead || account !== this.snapshot.accountId || key !== this.snapshot.selectedKey) return;
        const rows = this.snapshot.conversations[key].messages;
        const index = rows.indexOf(notice);
        if (index >= 0 && read.invalidated) continue;
        // A verified absence is final too. Never revive a replaced or removed row.
        this.archiveRead = undefined;
        if (index < 0 || !saved?.hasRecallArchive || !isMessageRecalled(saved) || getMessageId(saved) !== id) return;
        const messages = rows.slice();
        messages[index] = saved;
        this.patchView(key, { messages });
        return;
      }
    } catch (error) {
      // Missing or unavailable history leaves the notice and read gate intact.
      if (current() && isIdentityFailure(error)) this.handleFailure(error);
    } finally {
      if (current()) this.requests.delete("recall");
    }
  }

  private scheduleContactsRefresh() {
    if (this.contactsTimer) clearTimeout(this.contactsTimer);
    if (this.running) {
      this.contactsTimer = setTimeout(
        () => { void this.refreshContacts(); },
        this.isDocumentHidden() ? HIDDEN_CONTACTS_MS : FOREGROUND_CONTACTS_MS
      );
    }
  }

  private changeSelection(key: string | null) {
    this.cancelSelection();
    if (key) this.conversationAccess.set(key, ++this.accessSequence);
    // Once inactive, the contact itself owns the outstanding preview again.
    const previous = this.snapshot.selectedKey;
    let views = this.snapshot.conversations;
    let contacts = this.displaySnapshot.contacts;
    const items = previous && views[previous]?.pendingPreviews;
    if (previous && items && items.length) {
      // An outstanding contacts request predates this transfer to the row.
      this.contactVersions.set(previous, (this.contactVersions.get(previous) || 0) + 1);
      const index = contacts.findIndex(row => getContactConversationKey(row) === previous);
      const displayed = contacts[index];
      const base = this.snapshot.contacts[index];
      const inactivePreviews = displayed && !displayed.bannerFilter?.enabled ? {
        head: getMessageId(displayed.message), total: displayed.unread_count,
        base: base.unread_count, hasMention: base.hasMention, items,
      } : undefined;
      views = { ...views, [previous]: { ...views[previous], pendingPreviews: undefined, inactivePreviews } };
    }
    const saved = key && views[key]?.inactivePreviews;
    if (key && saved) {
      // Restore per-ID ownership only while the inactive contact still covers
      // the same batch. A different total cannot identify individual messages.
      const index = contacts.findIndex(row => getContactConversationKey(row) === key);
      const row = contacts[index];
      const restore = row && !row.bannerFilter?.enabled && !isMessageRecalled(row.message) &&
        knownUnreadHead(row) === saved.head && row.unread_count === saved.total;
      if (restore) {
        contacts = contacts.slice();
        contacts[index] = { ...row, unread_count: saved.base, hasMention: saved.hasMention };
      }
      views = { ...views, [key]: { ...views[key], inactivePreviews: undefined,
        pendingPreviews: restore ? saved.items : undefined } };
    }
    // The selection itself is observable before loadConversation starts.
    // Keep identities, never expose the old bodies in that first snapshot.
    if (key && key !== previous && views[key]?.messages.length) {
      const view = views[key];
      const tail = view.savedHistory ?? { ids: [], nextCursor: view.nextCursor, hasMore: view.hasMoreHistory };
      const ids = [...new Set([...tail.ids, ...view.messages.map(getMessageId)])];
      views = { ...views, [key]: { ...view, messages: [], loading: true, nextCursor: null,
        hasMoreHistory: false, savedHistory: { ...tail, ids }, verifyHistoryMoves: false } };
    }
    this.publish({ selectedKey: key, contacts, conversations: views });
  }

  selectConversation = (key: string) => {
    if (!this.snapshot.contacts.some(contact => getContactConversationKey(contact) === key)) return;
    this.changeSelection(key);
    return this.loadConversation();
  };

  locateMessage = async (key: string, messageId: string) => {
    if (!this.snapshot.contacts.some(contact => getContactConversationKey(contact) === key)) {
      return "unavailable";
    }
    const initialLoad = this.snapshot.selectedKey === key ? undefined : this.selectConversation(key);
    const generation = this.generation;
    const selectionIsCurrent = () => this.running && this.generation === generation &&
      this.snapshot.selectedKey === key;
    await initialLoad;
    if (!selectionIsCurrent()) return "superseded";
    const view = this.snapshot.conversations[key];
    if (!view) return "unavailable";
    if (view.messages.some(message => getMessageId(message) === messageId)) return "found";
    if (view.loading || view.loadingHistory || view.searchExtending) return "loading";
    await this.extendHistory(500, page => page.some(message => getMessageId(message) === messageId));
    if (!selectionIsCurrent()) return "superseded";
    return this.snapshot.conversations[key].messages.some(message => getMessageId(message) === messageId)
      ? "found"
      : "unavailable";
  };

  locateQuote = async (reply: WeiboMessage, signal: AbortSignal, onUpstream: () => void, reading?: WeiboMessage[]): Promise<QuoteResult> => {
    const { selectedKey: key, accountId } = this.snapshot;
    if (!key || !accountId) return null;
    const generation = this.generation;
    const current = () => !signal.aborted && this.running && generation === this.generation &&
      this.snapshot.accountId === accountId && this.snapshot.selectedKey === key;
    const messages = () => reading ?? this.snapshot.conversations[key].messages;
    const replyId = getMessageId(reply);
    if (!current() || !messages().some(message => getMessageId(message) === replyId)) return null;

    const loaded = this.snapshot.conversations[key].messages;
    const canReveal = (message: WeiboMessage) => {
      const contact = this.snapshot.contacts.find(candidate => getContactConversationKey(candidate) === key);
      return canRevealMessage(contact?.user.type === 2 ? contact.bannerFilter : undefined, message);
    };
    return navigateQuote(reply, {
      messages, current, canReveal,
      recoverExact: async (target, exactPage) => {
        if (target.summaryOnly) return;
        // The exact lookup projects a partial page from the store. Omission
        // is not deletion, and only the clicked target can fill a hole.
        const projected = new Map(exactPage.map(row => [getMessageId(row), row]));
        const changes = new Map<WeiboMessage, WeiboMessage>();
        const conflicts = new Map<string, WeiboMessage>();
        const live = this.snapshot.conversations[key].messages;
        const byId = projected.size && live !== loaded ? new Map(live.map(row => [getMessageId(row), row])) : null;
        for (const row of projected.size ? loaded : []) {
          const id = getMessageId(row);
          const next = projected.get(id);
          if (!next || next.summaryOnly) continue;
          const now = byId ? byId.get(id) : row;
          if (now === row) replaceQuoteRow(changes, row, next);
          else if (now && !areStructurallyEqual(now, next)) conflicts.set(id, now);
        }
        if (conflicts.size) {
          const filter = this.snapshot.contacts.find(contact => getContactConversationKey(contact) === key)?.bannerFilter;
          const targets = readTargets(this.snapshot.conversations[key], filter);
          // A previously accepted poll cannot prove a disputed visible body.
          if ([...conflicts.keys()].some(id => targets.has(id))) this.latestPageVerified = false;
          await this.checkQuoteConflicts(key, conflicts, changes, signal, current);
          if (!current()) return;
        }
        const view = this.snapshot.conversations[key];
        const id = getMessageId(target);
        const missing = view.nextCursor && view.pollAfter && newerThan(id, view.nextCursor) &&
          newerThan(view.pollAfter, id) && !view.messages.some(message => getMessageId(message) === id);
        this.applyProjection(key, changes, { recovered: missing ? target : undefined });
      },
      probe: async (id, upstream, resolveReply) => {
        if (upstream) onUpstream();
        const result = await transport.fetchQuoteRecord(accountId, key, id, upstream, resolveReply, signal);
        if (current()) for (const row of result.messages) this.observeRow(getMessageId(row));
        return result;
      },
    });
  };

  // Either response may have been generated first. Only the local snapshot
  // can settle a disagreement, and a missing neighbour is not a deletion.
  private async checkQuoteConflicts(key: string, conflicts: Map<string, WeiboMessage>,
    changes: Map<WeiboMessage, WeiboMessage>, signal: AbortSignal, current: () => boolean) {
    try {
      const { messages } = await transport.fetchTimelineWindow(this.snapshot.accountId, key, [...conflicts.keys()], signal);
      if (!current()) return;
      for (const next of messages) {
        const row = conflicts.get(getMessageId(next));
        if (row) replaceQuoteRow(changes, row, next);
      }
    } catch (error) {
      // An unverifiable row retains its current version and read protection.
      if (current() && isIdentityFailure(error)) this.handleFailure(error);
    }
  }

  reconcileSearchWindow = (account: string, key: string, changes: Map<WeiboMessage, WeiboMessage | null>) => {
    if (!this.running || this.snapshot.accountId !== account || this.snapshot.selectedKey !== key) return;
    this.applyProjection(key, changes);
  };

  private applyProjection(key: string, changes: Map<WeiboMessage, WeiboMessage | null>, quote?: { recovered?: WeiboMessage }) {
    const view = this.snapshot.conversations[key];
    const recovered = quote?.recovered;
    if (!view || (!changes.size && !recovered)) return;
    // A row removed or replaced during the local check no longer belongs to it.
    const accepted = view.messages.filter(row => changes.has(row));
    if (recovered) accepted.push(recovered);
    if (!accepted.length) return;
    for (const row of changes.keys()) this.observeRow(getMessageId(row));
    const filter = this.snapshot.contacts.find(contact => getContactConversationKey(contact) === key)?.bannerFilter;
    const targets = readTargets(view, filter);
    for (const row of accepted) {
      const id = getMessageId(row);
      if (targets.has(id)) this.latestPageVerified = false;
      const read = targets.has(id) || !!this.unverifiedProjections.get(id)?.read;
      this.unverifiedProjections.set(id, { read, quote: quote ? changes.get(row) ?? undefined : undefined });
    }
    const messages = changes.size
      ? view.messages.flatMap(row => changes.has(row) ? changes.get(row) ?? [] : row) : view.messages;
    this.patchView(key, recovered ? {
      messages: mergeMessages(messages, [recovered]), backfillRevision: (view.backfillRevision ?? 0) + 1,
    } : { messages });
  }

  recallMessage = async (account: string, key: string, id: string, refresh: boolean) => {
    const view = this.snapshot.conversations[key];
    if (!this.running || account !== this.snapshot.accountId || key !== this.snapshot.selectedKey || !view) return;
    const prior = view.recalls?.[id];
    if (refresh ? prior?.state !== "pending" : prior && prior.state !== "rejected") return;
    const epoch = this.sessionEpoch;
    const operation = { state: refresh ? "checking" : "submitting" } as const;
    this.patchView(key, { recalls: { ...view.recalls, [id]: operation } });
    const result = await transport.postRecall(account, key, id, refresh).catch(() => ({ state: "pending" } as const));
    const current = this.snapshot.conversations[key];
    if (!this.running || epoch !== this.sessionEpoch || current?.recalls?.[id] !== operation) return;
    const recalls = { ...current.recalls, [id]: result };
    const row = current.messages.find(item => getMessageId(item) === id);
    if (result.state === "confirmed" && row && !isMessageRecalled(row)) {
      if (key === this.snapshot.selectedKey) {
        this.pollRecalls?.add(id);
        this.applyProjection(key, new Map([[row, result.message]]));
      } else {
        this.patchView(key, { messages: mergeMessages(current.messages, [result.message]) });
      }
    }
    this.patchView(key, { recalls });
  };

  private reactionWrites = new Map<string, { tail: Promise<void>; pending: Set<string> }>();

  setLike = async (messageId: string, selected: boolean | null, name: string) => {
    const { selectedKey: key, accountId } = this.snapshot;
    if (!accountId || !key?.startsWith("group:")) return;
    const epoch = this.sessionEpoch;
    const id = [epoch, key, messageId].join("/");
    const queue = this.reactionWrites.get(id) ?? { tail: Promise.resolve(), pending: new Set<string>() };
    if (queue.pending.has(name)) return;
    this.reactionWrites.set(id, queue);
    queue.pending.add(name);
    const write = queue.tail.then(async () => {
      if (!this.running || epoch !== this.sessionEpoch) return;
      const reactions = await transport.postLike(accountId, key, messageId, selected, name);
      if (!this.running || epoch !== this.sessionEpoch) return;
      this.applyReactions(key, messageId, reactions);
    });
    queue.tail = write.catch(() => {});
    try {
      await write;
    } finally {
      queue.pending.delete(name);
      if (!queue.pending.size) this.reactionWrites.delete(id);
    }
  };

  private applyReactions(key: string, messageId: string, reactions: WeiboReaction[]) {
    const view = this.snapshot.conversations[key];
    if (!view) return;
    if (this.snapshot.selectedKey === key) {
      this.observeRow(messageId);
      this.requests.get("poll")?.abort();
      this.schedulePoll();
    }
    this.patchView(key, { messages: view.messages.map(message =>
      getMessageId(message) === messageId && !isMessageRecalled(message) ? { ...message, reactions } : message) });
  }

  sendMessage = async (message: transport.SendMessageRequest): Promise<void> => {
    if (!this.running || this.snapshot.accountId !== message.accountId ||
        this.snapshot.selectedKey !== message.conversationKey) {
      throw new Error("账号或会话已切换，请确认收件人");
    }
    const epoch = this.sessionEpoch;
    await transport.postMessage(message);
    if (!this.running || this.sessionEpoch !== epoch || this.snapshot.accountId !== message.accountId) return;
    if (this.snapshot.selectedKey === message.conversationKey) void this.poll();
    void this.refreshContacts();
  };

  // A revision response can itself be in transit when another operation
  // delivers a newer projection. Only invalidate the active batch it touches.
  private observeRow(id: string) {
    if (this.restoring?.ids.has(id)) this.restoring.invalidated = true;
    if (this.archiveRead?.id === id) this.archiveRead.invalidated = true;
  }

  private async restoreHistory(key: string, saved: SavedHistory, signal: AbortSignal, mounted?: WeiboMessage[]) {
    const ids = saved.ids.slice(-MESSAGE_RENDER_WINDOW_SIZE);
    // The pane identifies the window, not the objects to replace. A poll
    // may have replaced a mounted row before this attempt even starts.
    const mountedIds = mounted && new Set(mounted.slice(0, MESSAGE_RENDER_WINDOW_SIZE).map(getMessageId));
    const account = this.snapshot.accountId;
    const remaining = saved.ids.length - ids.length;
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted();
      const live = this.snapshot.conversations[key].messages;
      const adjacent = mountedIds ? live.filter(row => mountedIds.has(getMessageId(row))) :
        live.slice(0, MESSAGE_RENDER_WINDOW_SIZE);
      const previousIds = adjacent.map(getMessageId);
      const read = { ids: new Set([...ids, ...previousIds]), invalidated: false };
      this.restoring = read;
      try {
        const { messages, revision } = await transport.fetchTimelineWindow(account, key, ids, signal);
        if (read.invalidated) continue;
        // The new batch is consistent by itself. If the conversation changed,
        // join it only to a window verified at that very same revision.
        const changes = new Map<WeiboMessage, WeiboMessage | null>();
        if (adjacent.length && saved.revision !== revision) {
          const previous = await transport.fetchTimelineWindow(account, key, previousIds, signal);
          if (read.invalidated || previous.revision !== revision) continue;
          const fresh = new Map(previous.messages.map(row => [getMessageId(row), row]));
          for (const row of adjacent) {
            const next = fresh.get(getMessageId(row));
            if (!areStructurallyEqual(row, next)) changes.set(row, next ?? null);
          }
        }
        return {
          messages, revision, changes, verifyHistoryMoves: saved.revision !== revision && live.length > adjacent.length,
          savedHistory: remaining ? { ...saved, revision, ids: saved.ids.slice(0, remaining) } : undefined,
          hasMore: !!remaining || saved.hasMore,
          nextCursor: remaining ? ids[0] : saved.nextCursor,
        };
      } finally {
        if (this.restoring === read) this.restoring = undefined;
      }
    }
    throw new Error("本地消息已更新，请重试");
  }

  loadConversation = async () => {
    const key = this.snapshot.selectedKey;
    if (!key || !this.snapshot.accountId) return;
    this.cancelSelection();
    const { request, current } = this.begin("load");
    const contact = this.displaySnapshot.contacts.find(candidate => getContactConversationKey(candidate) === key)!;
    const openingUnread = contact.unread_count;
    const cached = this.snapshot.conversations[key];
    this.patchView(key, { ...EMPTY_VIEW, messages: cached?.messages ?? [], nextCursor: cached?.nextCursor ?? null,
      pollAfter: cached?.pollAfter, pollGap: cached?.pollGap, unreadPreviewId: cached?.unreadPreviewId ?? null,
      groupPreview: groupPreview(contact),
      hasMoreHistory: cached?.hasMoreHistory ?? false, loading: true, initialUnreadCount: openingUnread });
    try {
      const result = await transport.fetchMessages({ ...parseConversationKey(key), count: 20,
        signal: request.signal, expectedAccountId: this.snapshot.accountId });
      if (!current()) return;
      const headIds = new Set(result.messages.map(getMessageId));
      // A previous poll may have appended this head while its gap was still
      // open. Reopening must let the reader page from that head again.
      const pendingGap = cached?.pollAfter && result.nextCursor && newerThan(result.nextCursor, cached.pollAfter);
      const reopening = cached?.messages.length ? undefined : cached?.savedHistory;
      const overlap = (!pendingGap || cached?.pollGap) && (reopening
        ? reopening.ids.some(id => headIds.has(id)) : cached?.messages.some(message => headIds.has(getMessageId(message))));
      const pollGap = overlap ? cached?.pollGap : undefined;
      // Keep the older cursor only when the two windows join; never page across an unseen gap.
      const ids = overlap && reopening ? reopening.ids.filter(id => !headIds.has(id)) : [];
      const tail = reopening ?? { nextCursor: cached?.nextCursor ?? null, hasMore: cached?.hasMoreHistory ?? false };
      const keepTail = overlap && !pendingGap && result.hasMore && result.nextCursor &&
        (tail.nextCursor ? newerThan(result.nextCursor, tail.nextCursor) : ids.length > 0 && !tail.hasMore);
      const history = {
        nextCursor: keepTail ? tail.nextCursor : result.nextCursor,
        hasMore: keepTail ? tail.hasMore : result.hasMore,
        savedHistory: overlap && !reopening ? cached?.savedHistory : undefined,
      };
      let head = result.messages;
      let messages: WeiboMessage[];
      let historyError: string | undefined;
      if (reopening && headIds.size) {
        // The GET may have become stale while the local read was in flight.
        // Project its IDs and the adjoining history in one bounded snapshot.
        const saved = { ids, nextCursor: history.nextCursor, hasMore: history.hasMore };
        try {
          const restored = await this.restoreHistory(key, { ...saved, ids: [...ids, ...headIds] }, request.signal);
          if (!current()) return;
          messages = mergeMessages([], restored.messages);
          head = messages.filter(row => headIds.has(getMessageId(row)));
          history.savedHistory = restored.savedHistory;
          history.nextCursor = restored.nextCursor;
          history.hasMore = restored.hasMore;
        } catch (error) {
          if (!current()) return;
          if (isIdentityFailure(error)) throw error;
          // Try just the head once as a separate bounded window. If even
          // that cannot be verified, retain the IDs for an explicit retry.
          try {
            if (!ids.length || headIds.size > MESSAGE_RENDER_WINDOW_SIZE) throw error;
            const fresh = await this.restoreHistory(key, { ...saved, ids: [...headIds] }, request.signal);
            if (!current()) return;
            head = messages = mergeMessages([], fresh.messages);
            history.savedHistory = { ...saved, revision: fresh.revision };
          } catch (failure) {
            if (!current()) return;
            if (isIdentityFailure(failure)) throw failure;
            this.patchView(key, { loading: false, error: this.handleFailure(failure), savedHistory: reopening });
            return;
          }
          historyError = this.handleFailure(error);
          history.nextCursor = result.nextCursor ?? ids[ids.length - 1];
          history.hasMore = true;
        }
      } else messages = mergeMessages(overlap && cached ? cached.messages : [], head);
      // A recall can complete while reopening a cached conversation. The
      // older page may neither replace its archive nor certify that stale head.
      const completed = this.snapshot.conversations[key].recalls;
      let staleRecall = false;
      if (completed) {
        messages = messages.map(row => {
          const recall = completed[getMessageId(row)];
          if (recall?.state !== "confirmed" || row.hasRecallArchive) return row;
          if (headIds.has(getMessageId(row)) && !isMessageRecalled(row)) staleRecall = true;
          return recall.message;
        });
      }
      this.latestPageVerified = !staleRecall && verifiesLatestPage(result.upstream);
      this.publish({ messagesUpstream: result.upstream });
      const active = this.snapshot.conversations[key];
      // Reload can replace the visible window with an older page. Apply the
      // opening read guard to delivered previews as well as ordinary unread rows.
      let target = openingUnread || contact.hasMention ? getMessageId(contact.message) : null;
      for (const item of active.pendingPreviews ?? []) {
        if (!item.message.summaryOnly && (!target || newerThan(item.id, target))) target = item.id;
      }
      this.patchView(key, { messages, loading: false, awaitingBodyId: pendingBody(target, head, result.upstream),
        unreadPreviewId: pendingBody(active.unreadPreviewId, head, result.upstream),
        pendingPreviews: handOffPreviews(active.pendingPreviews, messages),
        pollGap, pollAfter: pollGap ? cached?.pollAfter :
          (result.upstream.status === "ok" ? newestId(head) : undefined) ?? result.nextCursor ?? undefined,
        savedHistory: history.savedHistory, hasMoreHistory: history.hasMore, nextCursor: history.nextCursor, historyError,
        openingLatestId: openingUnread > 0 && messages.length
          ? getMessageId(messages[messages.length - 1]) : null });
      this.schedulePoll();
    } catch (error) {
      if (!current()) return;
      const message = this.handleFailure(error);
      // `handleFailure` may have reset the account, which drops the selection entirely; there is
      // then no conversation left to retry.
      if (!current()) return;
      this.patchView(key, { loading: false, error: message });
      this.scheduleLoadRetry();
    }
  };

  retryPollGap = async () => {
    const key = this.snapshot.selectedKey;
    const view = key && this.snapshot.conversations[key];
    if (!key || !view || view.loading || view.retryingGap || !view.pollGap?.stalled) return;
    const cursor = view.pollGap.before;
    const { request, current } = this.begin("gap");
    this.patchView(key, { retryingGap: true });
    try {
      const result = await transport.fetchMessages({ ...parseConversationKey(key), maxMid: cursor,
        signal: request.signal, expectedAccountId: this.snapshot.accountId });
      if (!current()) return;
      const active = this.snapshot.conversations[key];
      const after = active.pollAfter;
      if (!after || active.pollGap?.before !== cursor || result.upstream.status !== "ok" ||
          !result.nextCursor || !newerThan(cursor, result.nextCursor)) return;
      // An upstream page can extend well past the missing interval. Leave
      // older rows to normal paging, even if they were not mounted before.
      const recovered = result.messages.filter(message => newerThan(getMessageId(message), after));
      for (const row of recovered) this.observeRow(getMessageId(row));
      const messages = mergeMessages(active.messages, recovered);
      // Leave evidence of the join to the next scheduled poll. Never move
      // the older history cursor or issue a second poll from the retry.
      this.patchView(key, { messages, pollGap: { ...active.pollGap, stalled: false },
        ...(messages !== active.messages ? { backfillRevision: (active.backfillRevision ?? 0) + 1 } : {}) });
    } catch (error) {
      if (current()) this.handleFailure(error);
    } finally {
      if (current()) this.patchView(key, { retryingGap: false });
    }
  };

  private async olderPage(key: string, cursor: string, signal: AbortSignal,
    { count, searchExtension = false, mounted }: { count?: number; searchExtension?: boolean; mounted?: WeiboMessage[] }) {
    const saved = this.snapshot.conversations[key].savedHistory;
    // A local batch advances by consuming IDs. Only a repeated server cursor
    // signals a stalled page, including when retrying the first local read.
    if (saved && !searchExtension) return { ...await this.restoreHistory(key, saved, signal, mounted), upstream: undefined, searchCursor: undefined };
    const result = await transport.fetchMessages({ ...parseConversationKey(key), maxMid: cursor,
      count, signal, searchExtension, expectedAccountId: this.snapshot.accountId });
    return { ...result, hasMore: result.hasMore && result.nextCursor !== cursor,
      savedHistory: undefined, changes: undefined, verifyHistoryMoves: false };
  }

  private mergeOlderPage(current: WeiboMessage[], result: Awaited<ReturnType<ImController["olderPage"]>>) {
    const { changes, messages } = result;
    if (!changes?.size) return mergeMessages(current, messages);
    // Apply exact local replacements and removals together with the prepend.
    // Never splice old fields into corrected rows or replace unrelated objects.
    const incoming = messages.slice();
    const retained = current.filter(row => {
      if (!changes.has(row)) return true;
      const next = changes.get(row);
      if (next) incoming.push(next);
      return false;
    });
    return mergeMessages(retained, incoming);
  }

  loadHistory = async (mounted?: WeiboMessage[]) => {
    const key = this.snapshot.selectedKey;
    const view = key ? this.snapshot.conversations[key] : null;
    if (!key || !view || view.loading || view.loadingHistory || view.searchExtending ||
        !view.hasMoreHistory || !view.nextCursor) return;
    const cursor = view.nextCursor;
    const { request, current } = this.begin("history");
    this.patchView(key, { loadingHistory: true });
    try {
      const result = await this.olderPage(key, cursor, request.signal, { mounted });
      if (!current()) return;
      if (result.upstream) this.publish({ messagesUpstream: result.upstream });
      this.patchView(key, { messages: this.mergeOlderPage(this.snapshot.conversations[key].messages, result),
        verifyHistoryMoves: view.verifyHistoryMoves || result.verifyHistoryMoves,
        loadingHistory: false, historyError: undefined, hasMoreHistory: result.hasMore,
        savedHistory: result.savedHistory, nextCursor: result.nextCursor });
    } catch (error) {
      if (!current()) return;
      const message = this.handleFailure(error);
      if (current()) this.patchView(key, { loadingHistory: false, historyError: message });
    }
  };

  /** Search may already cover thousands of stored rows beyond the chat
   * cursor. Never splice a disjoint extension into the live window. */
  extendSearch = (cursor: string, refresh: () => void) =>
    this.extendHistory(500, undefined, undefined, { cursor, refresh });

  extendHistory = async (
    targetCount = 500,
    stopAfterPage?: (messages: WeiboMessage[], cursor: string | null) => boolean,
    signal?: AbortSignal,
    search?: { cursor: string; refresh: () => void },
  ) => {
    const key = this.snapshot.selectedKey;
    const view = key ? this.snapshot.conversations[key] : null;
    if (!key || !view || view.loading || view.loadingHistory || view.searchExtending ||
        (!search && (!view.hasMoreHistory || !view.nextCursor))) return;
    const { request, current } = this.begin("extend");
    const cancel = () => {
      if (!current()) return;
      request.abort();
      this.patchView(key, { searchExtending: false });
    };
    signal?.addEventListener("abort", cancel, { once: true });
    this.patchView(key, { searchExtending: true, searchExtendError: null });
    const pageBudget = Math.max(1, Math.ceil(targetCount / EXTEND_PAGE_SIZE)) * EXTEND_PAGE_BUDGET_FACTOR;
    let appended = 0;
    let pages = 0;
    let edge = search?.cursor;
    try {
      while (!signal?.aborted && appended < targetCount && pages < pageBudget) {
        if (!current()) return;
        const active = this.snapshot.conversations[key];
        const cursor = search ? edge : active?.nextCursor;
        if (!active || (!search && !active.hasMoreHistory) || !cursor) break;
        pages += 1;
        const result = await this.olderPage(key, cursor, request.signal, { count: EXTEND_PAGE_SIZE, searchExtension: !!search });
        if (!current()) return;
        if (result.upstream) this.publish({ messagesUpstream: result.upstream });
        if (search) {
          if (result.upstream?.status !== "ok") throw new Error("暂时无法读取更早的历史，请重试");
          search.refresh();
          edge = result.searchCursor ?? undefined;
        }
        const currentView = this.snapshot.conversations[key];
        // A saved batch can use the same ID as the search edge without
        // representing the same page. Only its own read can consume it.
        if (!search || (!currentView.savedHistory && cursor === currentView.nextCursor)) {
          const messages = this.mergeOlderPage(currentView.messages, result);
          appended += messages.length - currentView.messages.length;
          this.patchView(key, { messages, hasMoreHistory: result.hasMore, savedHistory: result.savedHistory,
            verifyHistoryMoves: currentView.verifyHistoryMoves || result.verifyHistoryMoves,
            historyError: undefined, nextCursor: result.nextCursor });
        } else {
          appended += result.messages.length;
        }
        if (search && (!edge || !newerThan(cursor, edge))) break;
        if (stopAfterPage?.(result.messages, result.nextCursor)) break;
        if (signal && result.upstream && result.upstream.status !== "ok") throw new Error(result.upstream.error?.message || "无法加载更早的聊天记录。");
        if (signal && result.upstream && result.nextCursor && /^\d+$/.test(cursor) && /^\d+$/.test(result.nextCursor) &&
          BigInt(result.nextCursor) >= BigInt(cursor)) break;
      }
      if (!current()) return;
      this.patchView(key, { searchExtending: false });
    } catch (error) {
      if (!current()) return;
      search?.refresh();
      const message = this.handleFailure(error);
      if (current()) this.patchView(key, { searchExtending: false, searchExtendError: message });
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  };

  private schedulePoll() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.running) {
      this.pollTimer = setTimeout(
        () => { void this.poll(); },
        this.isDocumentHidden() ? HIDDEN_POLL_MS : FOREGROUND_POLL_MS
      );
    }
  }

  private async poll() {
    const key = this.snapshot.selectedKey;
    if (!key || !this.snapshot.conversations[key] || this.snapshot.conversations[key].loading) return;
    const initial = this.snapshot.conversations[key];
    const { request, current } = this.begin("poll");
    // A rejected page can be followed by another copy of the old head.
    const recalls = new Set<string>();
    const head = initial.messages.at(-1);
    if (head && isMessageRecalled(head)) recalls.add(getMessageId(head));
    this.pollRecalls = recalls;
    this.latestPageVerified = false;
    this.unverifiedProjections.clear();
    const { toastSession } = this.snapshot;
    try {
      const { id, isGroup } = parseConversationKey(key);
      const result = await transport.fetchPoll({ activeId: id, isGroup, sinceTime: 0,
        after: initial.pollAfter, gap: initial.pollGap,
        signal: request.signal, expectedAccountId: this.snapshot.accountId });
      if (!current()) return;
      if (this.unverifiedProjections.size) {
        const conflicts = new Map<string, WeiboMessage>();
        const live = this.snapshot.conversations[key].messages;
        for (const row of [...result.newMessages, ...(result.backfill?.messages ?? [])]) {
          const id = getMessageId(row);
          const quote = this.unverifiedProjections.get(id)?.quote;
          if (quote && !areStructurallyEqual(quote, row) && live.includes(quote)) conflicts.set(id, quote);
        }
        if (conflicts.size) {
          const changes = new Map<WeiboMessage, WeiboMessage>();
          await this.checkQuoteConflicts(key, conflicts, changes, request.signal, current);
          if (!current()) return;
          this.applyProjection(key, changes);
        }
      }
      const before = this.snapshot.conversations[key].messages;
      const previousRows = new Map(before.map(message => [getMessageId(message), message]));
      // A healthy response already in transit when contacts confirmed a
      // recall cannot certify the older body or advance either cursor.
      if (recalls.size) {
        const stale = (row: WeiboMessage) => recalls.has(getMessageId(row)) && !isMessageRecalled(row);
        if (result.newMessages.some(stale) || result.backfill?.messages.some(stale) ||
            (result.leadingPreview && stale(result.leadingPreview))) return;
      }
      // A poll dispatched before a verified prepend can still contain old
      // versions of the same rows. Leave its cursors and receipts together
      // for the next scheduled poll rather than certify a mixed page.
      if (initial.savedHistory && initial.savedHistory !== this.snapshot.conversations[key].savedHistory) {
        const prior = new Map(initial.messages.map(row => [getMessageId(row), row]));
        const conflicts = (row: WeiboMessage) => {
          const id = getMessageId(row);
          return prior.get(id) !== previousRows.get(id) && !areStructurallyEqual(previousRows.get(id), row);
        };
        if (result.newMessages.some(conflicts) || result.backfill?.messages.some(conflicts)) return;
      }
      const priorContact = this.snapshot.contacts.find(contact => getContactConversationKey(contact) === key);
      const activeView = this.snapshot.conversations[key];
      let latestPage = result.newMessages;
      let recovered = result.backfill?.messages ?? [];
      if (this.unverifiedProjections.size) {
        const filter = priorContact?.bannerFilter;
        const targets = readTargets(activeView, filter);
        const stale = new Set<string>();
        for (const row of [...latestPage, ...recovered]) {
          const id = getMessageId(row);
          if (this.unverifiedProjections.has(id) && !areStructurallyEqual(previousRows.get(id), row)) stale.add(id);
        }
        // A filter or deletion can change which body will be observed. Check
        // both ends of the race before transferring any cursor or read state.
        const delivered = new Set(latestPage.map(getMessageId));
        const visible = newestId(latestPage.filter(row => !stale.has(getMessageId(row)) && !hidesBanner(filter, row)));
        for (const [id, projection] of this.unverifiedProjections) {
          if (delivered.has(id) && !stale.has(id)) {
            this.unverifiedProjections.delete(id);
            continue;
          }
          if (!projection.read && !targets.has(id)) continue;
          if (stale.has(id) || !visible || !newerThan(visible, id)) return;
        }
        latestPage = latestPage.filter(row => !stale.has(getMessageId(row)));
        recovered = recovered.filter(row => !stale.has(getMessageId(row)));
      }
      const incoming = mergeMessages([], latestPage);
      const awaitingBodyId = pendingBody(activeView.awaitingBodyId, incoming, result.upstream);
      const unreadPreviewId = pendingBody(activeView.unreadPreviewId, incoming, result.upstream);
      // Only the actual latest group page can certify already-read arrivals.
      // An off-page bound needs the same zero-unread preview, never an ID alone.
      const mid = result.readMid;
      const preview = activeView.groupPreview;
      const summary = result.leadingPreview;
      const leading = summary?.summaryOnly && preview && getMessageId(summary) === preview.id &&
        String(summary.mid ?? summary.id) === preview.id ? summary : undefined;
      const healthy = isGroup && !priorContact?.bannerFilter?.enabled && verifiesLatestPage(result.upstream) && !result.upstream.error;
      const verified = healthy && mid && (!activeView.unreadPreviewId || newerThan(activeView.unreadPreviewId, mid)) &&
        (incoming.some(message => getMessageId(message) === mid) || (leading && preview?.id === mid && !preview.unread));
      // Eligibility of the displaced preview does not prove which history rows are read.
      const held = activeView.pendingPreviews;
      const heldById = held?.length ? new Map(held.map(item => [item.id, item])) : undefined;
      const arrival = healthy && leading && preview?.unread && preview.id === unreadPreviewId &&
        (!mid || newerThan(preview.id, mid)) &&
        (!activeView.awaitingBodyId || newerThan(preview.id, activeView.awaitingBodyId)) &&
        !leading.isSelf && !isMessageRecalled(leading) &&
        preview.sender && getMessageSenderId(leading) === preview.sender && !previousRows.has(preview.id) &&
        !heldById?.has(preview.id) ? leading : undefined;
      const fresh = incoming.filter(message => {
        // A preview tracked across a switch may still need its first notification.
        const prior = previousRows.get(getMessageId(message));
        if (heldById?.has(getMessageId(message))) {
          return hasBody(message) && !isMessageRecalled(message) && (!prior || !hasBody(prior));
        }
        // Rows filling the opening gap were already counted in the contact summary.
        if (activeView.awaitingBodyId && !newerThan(getMessageId(message), activeView.awaitingBodyId)) return false;
        return !prior || (priorContact?.bannerFilter?.enabled && prior.summaryOnly && !message.summaryOnly);
      });
      // Recovered history fills the gap without counting it as fresh or moving
      // the reader's older cursor. Only bootstrap that cursor for an empty start.
      const pageRows = recovered.length ? [...recovered, ...incoming] : incoming;
      if (this.restoring) for (const row of pageRows) {
        const id = getMessageId(row);
        if (!areStructurallyEqual(previousRows.get(id), row)) this.observeRow(id);
      }
      const messages = mergeMessages(before, pageRows);
      const pendingPreviews = handOffPreviews(held, pageRows, previousRows, arrival, verified ? mid : undefined);
      // Offline latest reads may straddle disconnected cache intervals.
      const pollAfter = result.upstream.status !== "ok" ? activeView.pollAfter :
        result.backfill?.resumeAfter ?? newestId(incoming, activeView.pollAfter) ?? result.olderCursor;
      const gap = result.upstream.status === "ok" ? result.backfill?.gap : activeView.pollGap;
      const gapChanged = gap?.before !== activeView.pollGap?.before || gap?.head !== activeView.pollGap?.head ||
        gap?.stalled !== activeView.pollGap?.stalled;
      const olderCursor = !activeView.nextCursor && result.olderCursor;
      const upstreamChanged = !sameUpstreamState(this.snapshot.messagesUpstream, result.upstream);
      // Even an unchanged healthy poll must give the pane a fresh visibility check.
      this.latestPageVerified = verifiesLatestPage(result.upstream);
      const recheckRead = this.recheckReadAfterPoll && this.latestPageVerified;
      if (recheckRead) this.recheckReadAfterPoll = false;
      // Transfer unread and mention state to the body in the same observable snapshot.
      let page: Pick<ImSnapshot, "conversations" | "messagesUpstream"> | undefined;
      if (pendingPreviews !== activeView.pendingPreviews || recheckRead || messages !== before ||
          activeView.error !== null || upstreamChanged ||
          awaitingBodyId !== activeView.awaitingBodyId || unreadPreviewId !== activeView.unreadPreviewId ||
          pollAfter !== activeView.pollAfter || gapChanged || olderCursor) {
        page = {
          messagesUpstream: upstreamChanged ? result.upstream : this.snapshot.messagesUpstream,
          conversations: {
            ...this.snapshot.conversations,
            [key]: { ...activeView, messages, awaitingBodyId, unreadPreviewId, error: null, pollAfter, pollGap: gap,
              pendingPreviews,
              ...(recovered.length && messages !== before ? { backfillRevision: (activeView.backfillRevision ?? 0) + 1 } : {}),
              ...(olderCursor ? { nextCursor: olderCursor, hasMoreHistory: true } : {}) },
          },
        };
      }
      // A verified read boundary also covers late holes behind the poll cursor.
      const received = fresh.filter(message => !message.isSelf && !hidesBanner(priorContact?.bannerFilter, message) &&
        !(verified && (getMessageId(message) === mid || newerThan(mid, getMessageId(message)))));
      // The body may newly qualify for a notification, but its preview already owns the badge.
      const additions = heldById ? received.filter(item => !heldById.has(getMessageId(item))) : received;
      const summaryId = priorContact && getMessageId(priorContact.message);
      const uncounted = priorContact?.bannerFilter?.enabled && summaryId && /^\d+$/.test(summaryId)
        ? additions.filter(message => BigInt(getMessageId(message)) > BigInt(summaryId) ||
            (getMessageId(message) === summaryId && priorContact.message.summaryOnly)) : additions;
      const delivered = pendingPreviews !== held && pendingPreviews?.some(item =>
        !item.message.summaryOnly && heldById?.get(item.id)?.message.summaryOnly);
      if (fresh.length || delivered) {
        const mentioned = additions.some(message => isMessageMention(message));
        if (mentioned) this.mentionVersions.set(key, (this.mentionVersions.get(key) || 0) + 1);
        // A partial delivery must not roll back the head used by uncounted above.
        const latest = messages[messages.length - 1];
        const keepHead = priorContact?.bannerFilter?.enabled && !priorContact.message.summaryOnly &&
          summaryId === activeView.unreadPreviewId && newerThan(summaryId, getMessageId(latest));
        this.updateContact(key, contact => ({ ...contact,
          message: keepHead ? contact.message : latest, unread_count: contact.unread_count + uncounted.length,
          hasMention: contact.hasMention || mentioned }), page);
      } else if (page) this.publish(page);
      const currentContact = this.snapshot.contacts.find(candidate => getContactConversationKey(candidate) === key);
      if (currentContact) {
        received.forEach(message => this.notify(currentContact, message, toastSession));
        if (arrival) this.notify(currentContact, arrival, toastSession, "partial-summary");
        for (const message of incoming) {
          const pending = this.awaitingGroupNotice.get(key + ":" + (message.mid ?? message.id));
          if (message.groupNotice && pending) this.notify(currentContact, message, pending.toastSession);
        }
      }
      if (this.archiveRead && verifiesLatestPage(result.upstream)) void this.restoreContactArchive();
    } catch (error) {
      if (!current()) return;
      const message = this.handleFailure(error);
      if (current()) this.patchView(key, { error: message });
    } finally {
      if (current()) this.schedulePoll();
      if (this.requests.get("poll") === request) {
        this.requests.delete("poll");
        this.pollRecalls = undefined;
      }
    }
  }

  acknowledge = async (manual = false) => {
    const { accountId, selectedKey: key } = this.snapshot;
    if (!this.running || !accountId || this.snapshot.readVerification || this.snapshot.upstream.sessionExpired) return;
    const view = key ? this.snapshot.conversations[key] : null;
    const index = this.snapshot.contacts.findIndex(candidate => getContactConversationKey(candidate) === key);
    const contact = this.snapshot.contacts[index];
    const displayed = this.displaySnapshot.contacts[index];
    if (!key || !view?.messages.length || waitingForReadBody(view) ||
        !contact || view.loading || view.error || view.readState === "pending" ||
        (!manual && (key === this.refreshingFilterKey || view.readState === "error")) ||
        (!displayed.unread_count && !displayed.hasMention) ||
        typeof document === "undefined" || document.visibilityState !== "visible") return;
    // Read receipts have no message ID. Recheck the rendered head after the
    // active poll settles instead of replaying this visibility result.
    // A filter can expose a corrected body after a different row was
    // verified. Only a matching page may carry that proof across the change.
    if (!manual && (!this.latestPageVerified || (this.unverifiedProjections.size &&
        [...readTargets(view, contact.bannerFilter)].some(id => id && this.unverifiedProjections.has(id))))) {
      this.recheckReadAfterPoll = true;
      return;
    }
    const unreadSnapshot = contact.unread_count;
    const mentionSnapshot = this.mentionVersions.get(key) || 0;
    const latestId = getMessageId(displayed.message);
    const { request, current } = this.begin("read");
    this.patchView(key, { readState: "pending", readError: null });
    try {
      await transport.postRead({ ...parseConversationKey(key), latestId, signal: request.signal,
        expectedAccountId: accountId });
      if (!current()) return;
      this.acknowledgedLatest.set(key, latestId);
      // A new preview can arrive during the POST. Retire only the IDs it covered.
      const live = this.snapshot.conversations[key];
      const seen = new Set(view.pendingPreviews?.map(item => item.id));
      const pendingPreviews = live.pendingPreviews?.filter(item => !seen.has(item.id));
      this.updateContact(key, latest => ({ ...latest,
        message: latest.message === contact.message ? displayed.message : latest.message,
        unread_count: Math.max(0, latest.unread_count - unreadSnapshot),
        hasMention: (this.mentionVersions.get(key) || 0) > mentionSnapshot && latest.hasMention }), {
        messagesUpstream: this.snapshot.messagesUpstream,
        conversations: { ...this.snapshot.conversations,
          [key]: { ...live, pendingPreviews, readState: "acknowledged", readError: null } },
      });
    } catch (error) {
      if (!current()) return;
      const message = this.handleFailure(error);
      if (current()) this.patchView(key, { readState: "error", readError: message });
    }
  };

  markCurrentConversationAsRead = () => this.acknowledge(true);

  private async notifyGroupHistory(contact: WeiboContact, baseline: string, signal: AbortSignal) {
    const { accountId: account, toastSession } = this.snapshot;
    const key = getContactConversationKey(contact);
    const latest = getMessageId(contact.message);
    if (!/^\d+$/.test(latest) || BigInt(latest) <= BigInt(baseline)) {
      this.pendingGroupHistory.delete(key);
      return;
    }
    // maxMid is exclusive. Include the latest full message: the summary can omit its sender or text.
    const fresh: WeiboMessage[] = [];
    let cursor = String(BigInt(latest) + BigInt(1));
    try {
      for (;;) {
        const page = await transport.fetchMessages({ ...parseConversationKey(key), count: 100, maxMid: cursor,
          signal, expectedAccountId: account });
        if (signal.aborted || account !== this.snapshot.accountId || !this.running) return;
        if (isSessionFailureCode(page.upstream.error?.code)) {
          this.publish({ toastSession: null });
          return;
        }
        if (page.upstream.status !== "ok") return;
        let reached = false;
        for (const message of page.messages) {
          this.forgetWithdrawn(key, message);
          const id = getMessageId(message);
          if (!/^\d+$/.test(id)) continue;
          if (BigInt(id) <= BigInt(baseline)) reached = true;
          else if (BigInt(id) <= BigInt(latest)) fresh.push(message);
        }
        if (reached || !page.hasMore) break;
        if (!page.nextCursor || !/^\d+$/.test(page.nextCursor) || BigInt(page.nextCursor) >= BigInt(cursor)) return;
        cursor = page.nextCursor;
      }
      const current = this.snapshot.contacts.find(candidate => getContactConversationKey(candidate) === key);
      if (!current || this.pendingGroupHistory.get(key) !== baseline) return;
      if (current.bannerFilter?.enabled && current.bannerFilter.keys.length &&
          (fresh.some(message => message.summaryOnly) || !fresh.some(message => getMessageId(message) === latest))) return;
      mergeMessages(current.bannerFilter?.enabled ? [] : [contact.message], fresh).forEach(message => this.notify(current, message, toastSession));
      this.pendingGroupHistory.delete(key);
    } catch (error) {
      // This background lookup has no visible error channel. Wait for fresh contacts
      // before displaying any more cards, including the partial summary below.
      if (!signal.aborted && this.running && account === this.snapshot.accountId && isIdentityFailure(error)) {
        this.publish({ toastSession: null });
      }
    } finally {
      if (!signal.aborted && this.running && account === this.snapshot.accountId && this.pendingGroupHistory.get(key) === baseline) {
        const current = this.snapshot.contacts.find(candidate => getContactConversationKey(candidate) === key);
        if (current?.desktopReminder && !current.bannerFilter?.enabled) this.notify(current, contact.message, toastSession, "partial-summary");
      }
    }
  }

  bannerFilterSaved = (accountId: string, id: string, filter: BannerFilter) => {
    if (accountId !== this.snapshot.accountId) return;
    const key = "group:" + id;
    // Closing settings may expose the old tail before the filter refresh returns.
    if (key === this.snapshot.selectedKey) this.refreshingFilterKey = key;
    this.updateContact(key, contact => ({ ...contact, bannerFilter: filter }));
    void this.refreshContacts();
  };

  saveDesktopReminder = (accountId: string, id: string, rule: DesktopGroupReminder) => {
    const key = "group:" + id;
    if (accountId !== this.snapshot.accountId || !this.snapshot.contacts.some(contact => getContactConversationKey(contact) === key)) {
      throw new Error("群聊已不可用，请重新打开群通知");
    }
    writeDesktopReminder(accountId, id, rule);
    this.pendingGroupHistory.delete(key);
    for (const pending of this.awaitingGroupNotice.keys()) {
      if (pending.startsWith(key + ":")) this.awaitingGroupNotice.delete(pending);
    }
    this.updateContact(key, contact => ({ ...contact, desktopReminder: rule }));
    this.options.onToast({ title: "群通知", body: "已保存到这台设备" });
  };

  toggleMute = (key: string, muted?: boolean, setting?: string) => {
    const contact = this.snapshot.contacts.find(candidate => getContactConversationKey(candidate) === key);
    if (!contact) return;
    this.updateContact(key, current => ({ ...current, isMuted: muted ?? !current.isMuted,
      ...(setting !== undefined ? { groupNotificationSetting: setting } : {}) }));
    this.contactToast(contact.user.name, muted !== undefined ? "群通知设置已保存" : contact.isMuted ? "已恢复此会话消息提醒" : "已开启此会话免打扰");
  };

  private contactToast(title: string, body: string, isMention?: boolean) {
    const { toastSession } = this.snapshot;
    if (toastSession) this.options.onToast({ title, body, isMention, toastSession });
  }

  private forgetWithdrawn(key: string, message: WeiboMessage) {
    if (isMessageRecalled(message)) {
      this.awaitingGroupNotice.delete(key + ":" + (message.mid ?? message.id));
      this.sounds.cancelWhere(source => source?.key === key && getMessageId(source.message) === getMessageId(message));
    }
  }

  private notify(contact: WeiboContact, message: WeiboMessage, toastSession = this.snapshot.toastSession, source?: "partial-summary") {
    if (hidesBanner(contact.bannerFilter, message)) return;
    const identity = getContactConversationKey(contact) + ":" + getMessageId(message);
    if (this.notified.has(identity) || message.isSelf || message.kind === "recalled" || message.isRecalled) return;
    const settings = this.options.settings;
    const { mention, rules, notice, exception, allowedMention, allowed } = notificationPolicy(contact, message, settings);
    // An incomplete summary may omit the sender, a mention, or a server marker. Only
    // consume it when it identifies a positive hit; a later full history can still notify.
    if (source === "partial-summary" && (!getMessageSenderId(message) ||
        (!allowed && !exception))) return;
    const markerKey = getContactConversationKey(contact) + ":" + (message.mid ?? message.id);
    if (!allowedMention && !exception && !notice && rules?.mode === "custom" &&
        !settings.notifyOnMentionOnly && !settings.doNotDisturb && (rules.special || rules.airborne || rules.redPackets)) {
      this.awaitingGroupNotice.set(markerKey, { message, toastSession });
      if (this.awaitingGroupNotice.size > 256) this.awaitingGroupNotice.delete(this.awaitingGroupNotice.keys().next().value!);
      return;
    }
    this.awaitingGroupNotice.delete(markerKey);
    this.notified.add(identity);
    if (this.notified.size > 2000) this.notified.delete(this.notified.values().next().value!);
    if (!allowed) return;
    const body = `${exception ? "[" + exception + "] " : ""}${message.sender_screen_name || "用户"}: ${message.content || message.text || "[图片]"}`;
    if (settings.soundEnabled && toastSession && toastSession === this.snapshot.toastSession) {
      this.sounds.play({ key: getContactConversationKey(contact), message });
    }
    if (settings.desktopNotification) notifyDesktop(contact.user.name, {
      body, tag: identity,
      target: { accountId: this.snapshot.accountId, key: getContactConversationKey(contact), messageId: getMessageId(message) },
    });
    if (toastSession === this.snapshot.toastSession) this.contactToast(contact.user.name, body, mention);
  }
}
