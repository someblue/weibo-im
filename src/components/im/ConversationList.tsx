"use client";

import React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import {
  AlertCircle,
  Bell,
  BellOff,
  CloudOff,
  LogIn,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Users,
  X,
} from "lucide-react";

import { isSessionFailureCode } from "@/client/im/controller";
import { BuildStamp } from "./BuildStamp";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  filterContacts,
  getContactConversationKey,
  getConversationTestId,
} from "@/domain/im/conversation";
import { cn, formatSmartTime } from "@/lib/utils";
import { IMFilterType, WeiboContact } from "@/types/im";
import { WeiboAvatar } from "./WeiboAvatar";

interface ConversationListProps {
  isLive?: boolean;
  contacts: WeiboContact[];
  selectedKey: string | null;
  onSelectKey: (conversationKey: string) => void;
  filter: IMFilterType;
  onFilterChange: (nextFilter: IMFilterType) => void;
  searchQuery: string;
  onSearchChange: (nextQuery: string) => void;
  globalDnd: boolean;
  onToggleGlobalDnd: () => void;
  onOpenSettings: () => void;
  onOpenFeasibility: () => void;
  accountId?: string;
  accountName?: string;
  contactsLoading?: boolean;
  contactsError?: string | null;
  /** `SESSION_MISSING` / `SESSION_EXPIRED` turn the error banner into a login prompt. */
  contactsErrorCode?: string | null;
  onLogin?: () => void;
  loginPending?: boolean;
  /** Server served this read from the local store because Weibo was unreachable (ADR-0003). */
  upstreamOffline?: boolean;
  /**
   * The unreachability is an expired session, which the server may report inside a 200 response
   * (ADR-0003) rather than as an error the client can see. Only a re-login clears it, so it gets
   * the login prompt rather than the generic "temporarily unreachable" wording (S-52).
   */
  upstreamSessionExpired?: boolean;
  /** Unix seconds of the last successful upstream read; shown so staleness is legible. */
  lastSyncedAt?: number | null;
  onRetryContacts?: () => void;
}

const FILTER_ITEMS: { value: IMFilterType; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "unread", label: "未读" },
  { value: "group", label: "群聊" },
  { value: "dm", label: "私信" },
];

/** Solid unread pill. `Badge`'s own `destructive` is a tint, and an unread count has to shout. */
const UNREAD_BADGE_CLASSES =
  "h-4 min-w-4 shrink-0 px-1 font-bold bg-destructive text-destructive-foreground";

function formatUnreadCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

/**
 * Wall-clock label for the last successful upstream read. Same-day reads show only the time,
 * because "10:25" is the shape the reader recognises from the message list; anything older gets
 * the date too, so a week-old sync cannot be mistaken for this morning's.
 */
function formatSyncTime(unixSeconds: number): string {
  const syncedAt = new Date(unixSeconds * 1000);
  const time = syncedAt.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  const now = new Date();
  const sameDay = syncedAt.getFullYear() === now.getFullYear() &&
    syncedAt.getMonth() === now.getMonth() &&
    syncedAt.getDate() === now.getDate();
  if (sameDay) {
    return time;
  }
  return `${String(syncedAt.getMonth() + 1)}月${String(syncedAt.getDate())}日 ${time}`;
}

/**
 * Icon-only header action.
 *
 * The label is both the tooltip and the accessible name, so the two can never drift apart —
 * which is what happened while these were `<button title="...">` with no `aria-label` at all.
 */
function IconAction({
  label,
  onClick,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            onClick={onClick}
            className={cn("text-muted-foreground hover:text-foreground", className)}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

const listBannerVariants = cva("m-3 flex items-center gap-1.5 rounded-lg border p-2.5 text-sm", {
  variants: {
    tone: {
      warning: "border-warning-border bg-warning-surface text-warning",
      error: "justify-between gap-2 border-destructive/30 bg-destructive/10 text-destructive",
    },
  },
  defaultVariants: {
    tone: "warning",
  },
});

/** Session states the reader resolves by logging in, not by retrying. */
function ListBanner({
  className,
  tone,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof listBannerVariants>) {
  return <div className={cn(listBannerVariants({ tone }), className)} {...props} />;
}

const ConversationRow = React.memo(function ConversationRow({
  contact,
  selected,
  onSelect,
}: {
  contact: WeiboContact;
  selected: boolean;
  onSelect: (conversationKey: string) => void;
}) {
  const conversationKey = getContactConversationKey(contact);
  const isGroup = contact.user.type === 2;
  const hasUnread = contact.unread_count > 0;

  return (
    <Button
      type="button"
      variant="ghost"
      data-testid={getConversationTestId(isGroup, contact.user.id)}
      onClick={() => {
        onSelect(conversationKey);
      }}
      className={cn(
        // A row is a full-bleed strip, not a pill: the primitive's height, radius and centring
        // all have to give way, but its focus ring and hover states are worth keeping.
        "h-auto w-full items-start justify-start gap-3 rounded-none border-l-3 p-3 text-left font-normal whitespace-normal",
        selected
          ? "border-l-primary bg-card shadow-2xs hover:bg-card"
          : "border-l-transparent hover:bg-surface-hover"
      )}
    >
      <WeiboAvatar
        src={contact.user.avatar_large || contact.user.profile_image_url}
        name={contact.user.name}
        isGroup={isGroup}
        verified={contact.user.verified}
        verifiedType={contact.user.verified_type}
        size="lg"
      />

      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-baseline justify-between gap-1">
          <span className="flex min-w-0 items-center gap-1">
            {isGroup && <Users className="size-3 shrink-0 text-muted-foreground" />}
            <span className="truncate text-sm font-semibold text-foreground">
              {contact.user.name}
            </span>
          </span>
          <span className="shrink-0 font-mono text-2xs text-muted-foreground">
            {formatSmartTime(contact.message?.time || contact.message?.created_at)}
          </span>
        </span>

        <span className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-secondary-foreground">
            {contact.hasMention && (
              <Badge
                variant="outline"
                className="h-4 shrink-0 rounded-sm border-primary/40 bg-accent px-1.5 text-3xs font-bold text-accent-foreground"
              >
                @有人@我
              </Badge>
            )}
            <span className="truncate">
              {contact.message?.text || contact.message?.content || "发来了一条消息"}
            </span>
          </span>

          <span className="flex shrink-0 items-center gap-1.5">
            {contact.isMuted && (
              <BellOff
                aria-label="免打扰已开启"
                className="size-3 text-muted-foreground"
              />
            )}
            {hasUnread && (
              <Badge
                data-testid="conversation-unread-badge"
                className={cn(UNREAD_BADGE_CLASSES, "text-2xs shadow-2xs")}
              >
                {formatUnreadCount(contact.unread_count)}
              </Badge>
            )}
          </span>
        </span>
      </span>
    </Button>
  );
});

export const ConversationList = React.memo(function ConversationList({
  contacts,
  selectedKey,
  onSelectKey,
  filter,
  onFilterChange,
  searchQuery,
  onSearchChange,
  globalDnd,
  onToggleGlobalDnd,
  onOpenSettings,
  onOpenFeasibility,
  isLive = true,
  accountId = "",
  accountName = "",
  contactsLoading = false,
  contactsError = null,
  contactsErrorCode = null,
  onLogin,
  loginPending = false,
  upstreamOffline = false,
  upstreamSessionExpired = false,
  lastSyncedAt = null,
  onRetryContacts,
}: ConversationListProps) {
  const totalCount = contacts.length;
  const unreadCount = contacts.reduce(
    (accumulator, contactItem) => accumulator + (contactItem.unread_count || 0),
    0
  );

  const displayedContacts = filterContacts(contacts, filter, searchQuery);
  const displayName = accountName || (accountId ? "账号: " + accountId : "我的微博");

  /*
   * Two independent routes report the same dead session: a transport error (nothing cached, so
   * the read failed outright) and `upstreamSessionExpired` (cached rows exist, so the server
   * answered 200 and hid the failure inside `upstream`). Before S-52 only the first was handled,
   * which meant the prompt never appeared for anyone who had used the app before.
   */
  const sessionFailureCode = isSessionFailureCode(contactsErrorCode)
    ? contactsErrorCode
    : upstreamSessionExpired
      ? "SESSION_EXPIRED"
      : null;
  const lastSyncedLabel = lastSyncedAt === null ? null : formatSyncTime(lastSyncedAt);

  return (
    <aside className="flex h-full w-80 shrink-0 flex-col border-r border-border bg-secondary select-none md:w-88">
      <div className="flex items-center justify-between border-b border-border p-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="relative shrink-0">
            <WeiboAvatar name={displayName} size="sm" />
            <span className="absolute right-0 bottom-0 size-2.5 rounded-full bg-success ring-2 ring-card" />
          </div>
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-sm font-semibold text-foreground">{displayName}</span>
              <Badge
                variant="outline"
                className="h-3.5 shrink-0 border-primary/40 bg-accent px-1 py-0 text-3xs font-semibold text-accent-foreground"
              >
                在线
              </Badge>
            </div>
            <p className="max-w-35 truncate text-2xs text-muted-foreground">
              {isLive
                ? "● 微博数据已连通"
                : globalDnd
                  ? "🔕 全局免打扰已开启"
                  : "微博私信桌面端"}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <IconAction
            label={globalDnd ? "关闭全局免打扰" : "开启全局免打扰"}
            onClick={onToggleGlobalDnd}
            className={
              globalDnd ? "bg-destructive/10 text-destructive hover:text-destructive" : undefined
            }
          >
            {globalDnd ? <BellOff className="size-3.5" /> : <Bell className="size-3.5" />}
          </IconAction>
          <IconAction
            label="查看可行性调研与架构文档"
            onClick={onOpenFeasibility}
            className="hover:text-primary"
          >
            <Sparkles className="size-3.5" />
          </IconAction>
          <IconAction label="通知与系统偏好设置" onClick={onOpenSettings}>
            <SlidersHorizontal className="size-3.5" />
          </IconAction>
        </div>
      </div>

      <div className="border-b border-border p-2.5">
        <InputGroup className="bg-card shadow-2xs">
          <InputGroupAddon>
            <Search className="size-3.5 text-muted-foreground" />
          </InputGroupAddon>
          <InputGroupInput
            value={searchQuery}
            onChange={(event) => {
              onSearchChange(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                onSearchChange("");
              }
            }}
            aria-label="搜索会话"
            placeholder="搜索联系人、群聊或历史 (ESC 清空)..."
            // `Input` steps its own size up at `md`; the compact sidebar wants one fixed step.
            className="text-sm md:text-sm"
          />
          {searchQuery && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                size="icon-xs"
                aria-label="清空搜索"
                onClick={() => {
                  onSearchChange("");
                }}
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>
      </div>

      <ToggleGroup<IMFilterType>
        aria-label="会话筛选"
        value={[filter]}
        onValueChange={(nextValue) => {
          // Pressing the active tab again would otherwise clear the group and show nothing;
          // a filter bar always has exactly one selection.
          const [nextFilter] = nextValue;
          if (nextFilter) {
            onFilterChange(nextFilter);
          }
        }}
        className="w-full gap-1 rounded-none border-b border-border px-3 py-1.5"
      >
        {FILTER_ITEMS.map((item) => (
          <ToggleGroupItem
            key={item.value}
            value={item.value}
            size="xs"
            className="px-2.5 text-muted-foreground hover:text-foreground data-pressed:bg-card data-pressed:font-semibold data-pressed:text-foreground data-pressed:shadow-2xs data-pressed:hover:bg-card"
          >
            {item.value === "all" ? `全部 (${String(totalCount)})` : item.label}
            {item.value === "unread" && unreadCount > 0 && (
              <Badge className={cn(UNREAD_BADGE_CLASSES, "text-3xs")}>
                {formatUnreadCount(unreadCount)}
              </Badge>
            )}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      {/*
        A dead session outranks the generic offline notice: both describe the same failed read,
        but only one of them tells the reader what to do about it.
      */}
      {sessionFailureCode !== null && (
        /*
         * A missing or expired session is not an error the reader can retry their way out of —
         * it is a state with exactly one exit. So the banner becomes that exit, and says which
         * of the two states it is, rather than surfacing the upstream's English sentence.
         */
        <ListBanner role="alert" tone="warning" data-testid="session-prompt">
          <span className="flex min-w-0 items-center gap-1.5">
            <LogIn className="size-4 shrink-0" />
            <span className="truncate">
              {sessionFailureCode === "SESSION_EXPIRED" ? "登录已过期" : "尚未登录微博"}
            </span>
          </span>
          <Button
            type="button"
            size="xs"
            disabled={loginPending}
            onClick={onLogin}
            data-testid="session-login"
            className="shrink-0"
          >
            {loginPending ? <Spinner /> : <LogIn />}
            {loginPending ? "登录中" : "登录微博"}
          </Button>
        </ListBanner>
      )}

      {upstreamOffline && sessionFailureCode === null && (
        <ListBanner role="status" data-testid="upstream-offline" tone="warning">
          <CloudOff className="size-4 shrink-0" />
          <span className="truncate">
            微博暂时无法连接，正在显示本地历史
            {lastSyncedLabel !== null && `（上次同步于 ${lastSyncedLabel}）`}
          </span>
        </ListBanner>
      )}

      {contactsError && !isSessionFailureCode(contactsErrorCode) && (
        <ListBanner role="alert" tone="error">
          <span className="flex min-w-0 items-center gap-1.5">
            <AlertCircle className="size-4 shrink-0" />
            <span className="truncate">{contactsError}</span>
          </span>
          {onRetryContacts && (
            <Button
              type="button"
              size="xs"
              onClick={onRetryContacts}
              className="shrink-0 bg-destructive text-destructive-foreground hover:bg-destructive/80"
            >
              <RefreshCw />
              重试
            </Button>
          )}
        </ListBanner>
      )}

      <div className="flex-1 divide-y divide-border overflow-y-auto">
        {contactsLoading && contacts.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
            <Spinner className="size-5 text-primary" />
            <span>正在加载会话列表...</span>
          </div>
        ) : displayedContacts.length === 0 ? (
          <Empty className="p-8">
            <EmptyHeader>
              <EmptyDescription className="text-sm">没有符合条件的会话</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          displayedContacts.map((contact) => {
            const conversationKey = getContactConversationKey(contact);
            return (
              <ConversationRow
                key={conversationKey}
                contact={contact}
                selected={conversationKey === selectedKey}
                onSelect={onSelectKey}
              />
            );
          })
        )}
      </div>

      <BuildStamp />
    </aside>
  );
});
