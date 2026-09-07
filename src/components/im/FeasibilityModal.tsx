"use client";

import React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Globe,
  ShieldCheck,
  Sparkles,
  Zap,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

interface FeasibilityModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/** Shared shell for every inset block in the report. */
const REPORT_CARD_CLASSES = "rounded-xl border border-border bg-background p-3.5";

const LEGACY_PAIN_POINTS = [
  "固定居中 800px 弹窗，四周被大面积壁纸占据，信息密度极低。",
  "视觉停留在 2012 年，灰暗臃肿且缺少 @我 / 未读快速过滤。",
  "无法脱离主站长驻系统托盘，缺少操作系统原生级通知。",
];

const DELIVERED_CAPABILITIES = [
  "全量接口协议已在真实浏览器中完整逆向与验证。",
  "会话、私信单聊、群聊消息历史游标分页清晰可靠。",
  "系统通知、消息免打扰（remindSetting）状态完全契合。",
];

const API_CONTRACT_ROWS: { feature: string; path: string; fields: string; support: string }[] = [
  {
    feature: "会话列表",
    path: "/2/direct_messages/contacts.json",
    fields: "unread_count, type, at, bulletin",
    support: "完整支持",
  },
  {
    feature: "群聊消息",
    path: "/webim/groupchat/query_messages.json",
    fields: "id, count, max_mid (历史游标)",
    support: "完整支持",
  },
  {
    feature: "私信单聊",
    path: "/2/direct_messages/conversation.json",
    fields: "uid, count, max_id (分页拉取)",
    support: "完整支持",
  },
  {
    feature: "免打扰控制",
    path: "remindSetting / push_settings.json",
    fields: "1:免打扰, 2:接收提醒",
    support: "完整支持",
  },
  {
    feature: "系统通知",
    path: "Tauri Native + Web Notification API",
    fields: "title, body, icon, sound",
    support: "完整支持",
  },
];

const INTERACTION_IMPROVEMENTS: { title: string; body: string }[] = [
  {
    title: "1. 亮色淡暖色色调（Light Warm Palette）",
    body: "采用 Warm Paper / Light Editorial 设计方向：象牙暖白底色、纯白表面、暖石微边框与微博暖橙主色全部收敛到 design token 层，彻底消除深色高对比炫光，大幅提高长时间文本阅读舒适度。",
  },
  {
    title: "2. 连续消息聚合展示（Consecutive Message Clustering）",
    body: "针对同用户在同一分钟内的连续发送消息，合并气泡并隐藏冗余头像与昵称，紧凑间距（减少 40% 垂直空白），悬停展示精细时间，显著提升大屏与分屏信息密度。",
  },
  {
    title: "3. 消息流时间轴置底与自动吸附（Timeline Pinning & FAB）",
    body: "修正历史倒置反模式，确保顶部为早先历史、最新消息置于最底部；页面初始化与新消息到达时平滑吸底，向上翻阅历史超 240px 时浮现「回到最新」悬浮按钮。",
  },
  {
    title: "4. 未读分界线与一键直达跳转（Unread Divider & Quick Jump）",
    body: "会话内存在未读消息时，醒目渲染「以下为未读消息」分割线，顶部浮现「有 N 条未读消息 · 点击直达」快捷条，避免点击会话即暴力清零导致的用户阅读迷失。",
  },
  {
    title: "5. 键盘无障碍与防呆设计（Accessibility & Error Prevention）",
    body: '全局弹窗与搜索框支持 ESC 快速退出，消息流集成 role="log" 与 aria-live="polite" 无障碍标准。',
  },
];

function SectionHeading({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <h4 className="flex items-center gap-1.5 text-sm font-semibold tracking-wider text-accent-foreground uppercase">
      {icon}
      {children}
    </h4>
  );
}

function FactCard({
  tone,
  icon,
  title,
  items,
}: {
  tone: "problem" | "solved";
  icon: React.ReactNode;
  title: string;
  items: string[];
}) {
  return (
    <div className={cn(REPORT_CARD_CLASSES, "space-y-1.5")}>
      <div
        className={cn(
          "flex items-center gap-1.5 font-medium",
          tone === "problem" ? "text-destructive" : "text-success"
        )}
      >
        {icon}
        <span>{title}</span>
      </div>
      <ul className="list-inside list-disc space-y-1 text-xs text-secondary-foreground">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export function FeasibilityModal({ isOpen, onClose }: FeasibilityModalProps) {
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
    >
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 select-none sm:max-w-3xl">
        <DialogHeader className="flex-row items-center gap-2.5 border-b border-border bg-background p-4">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-primary/40 bg-accent text-primary">
            <Sparkles className="size-4" />
          </div>
          <div className="min-w-0">
            <DialogTitle>微博私信客户端重构 · 可行性调研与 OpenDesign 交互审计报告</DialogTitle>
            <DialogDescription className="text-xs">
              基于 ego-browser 真实网页逆向、OpenDesign 规范与 Web Interface Guidelines
            </DialogDescription>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto bg-card p-6 text-sm leading-relaxed text-secondary-foreground">
          <section className="space-y-3">
            <SectionHeading icon={<ShieldCheck className="size-3.5 text-primary" />}>
              一、可行性调研核心结论
            </SectionHeading>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <FactCard
                tone="problem"
                icon={<AlertTriangle className="size-3.5" />}
                title="旧版网页端痛点 (api.weibo.com/chat)"
                items={LEGACY_PAIN_POINTS}
              />
              <FactCard
                tone="solved"
                icon={<CheckCircle2 className="size-3.5" />}
                title="本地 Web 客户端已实现；独立桌面发布待验收"
                items={DELIVERED_CAPABILITIES}
              />
            </div>
          </section>

          <section className="space-y-3">
            <SectionHeading icon={<Globe className="size-3.5 text-primary" />}>
              二、微博真实接口契约与映射
            </SectionHeading>
            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-background text-secondary-foreground">
                    <th className="p-2.5 font-medium">业务功能</th>
                    <th className="p-2.5 font-medium">微博真实接口路径</th>
                    <th className="p-2.5 font-medium">关键参数与字段</th>
                    <th className="p-2.5 font-medium">客户端支持</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border font-mono">
                  {API_CONTRACT_ROWS.map((row) => (
                    <tr key={row.path}>
                      <td className="p-2.5 font-sans text-foreground">{row.feature}</td>
                      <td className="p-2.5 text-primary">{row.path}</td>
                      <td className="p-2.5 text-secondary-foreground">{row.fields}</td>
                      <td className="p-2.5 font-sans font-medium text-success">{row.support}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="space-y-3">
            <SectionHeading icon={<Zap className="size-3.5 text-primary" />}>
              三、OpenDesign 交互模式审查与改进落地
            </SectionHeading>
            <div className="space-y-2.5">
              {INTERACTION_IMPROVEMENTS.map((improvement) => (
                <div key={improvement.title} className={cn(REPORT_CARD_CLASSES, "p-3")}>
                  <div className="mb-1 flex items-center gap-2 font-semibold text-foreground">
                    <span className="size-1.5 rounded-full bg-primary" />
                    {improvement.title}
                  </div>
                  <p className="text-xs text-secondary-foreground">{improvement.body}</p>
                </div>
              ))}
            </div>
          </section>
        </div>

        <DialogFooter className="border-t border-border bg-background p-3.5">
          <DialogClose render={<Button type="button" size="sm" />}>已阅读并了解</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
