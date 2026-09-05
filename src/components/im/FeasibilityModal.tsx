"use client";

import React, { useEffect } from "react";
import {
  Sparkles,
  X,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  Zap,
  Globe
} from "lucide-react";

interface FeasibilityModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function FeasibilityModal({ isOpen, onClose }: FeasibilityModalProps) {
  // ESC key to close modal
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 select-none animate-fade-in">
      <div className="w-full max-w-3xl max-h-[85vh] bg-white border border-[#E5DFD5] rounded-2xl shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="p-4 border-b border-[#E5DFD5] flex items-center justify-between bg-[#FAF8F5]">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-orange-100 border border-orange-200 flex items-center justify-center text-orange-600">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-stone-900">
                微博私信客户端重构 · 可行性调研与 OpenDesign 交互审计报告
              </h3>
              <p className="text-[11px] text-stone-500">
                基于 ego-browser 真实网页逆向、OpenDesign 规范与 Web Interface Guidelines
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-stone-400 hover:text-stone-700 p-1.5 rounded-md hover:bg-[#EFEAE1] transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-6 text-xs text-stone-700 leading-relaxed bg-white">
          {/* Section 1 */}
          <div className="space-y-3">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-orange-700 flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-orange-600" />
              一、可行性调研核心结论
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="p-3.5 rounded-xl bg-[#FAF8F5] border border-[#E7E1D8] space-y-1.5">
                <div className="flex items-center gap-1.5 font-medium text-rose-700">
                  <AlertTriangle className="h-3.5 w-3.5 text-rose-500" />
                  <span>旧版网页端痛点 (api.weibo.com/chat)</span>
                </div>
                <ul className="space-y-1 text-stone-600 text-[11px] list-disc list-inside">
                  <li>固定居中 800px 弹窗，四周被大面积壁纸占据，信息密度极低。</li>
                  <li>视觉停留在 2012 年，灰暗臃肿且缺少 @我 / 未读快速过滤。</li>
                  <li>无法脱离主站长驻系统托盘，缺少操作系统原生级通知。</li>
                </ul>
              </div>

              <div className="p-3.5 rounded-xl bg-[#FAF8F5] border border-[#E7E1D8] space-y-1.5">
                <div className="flex items-center gap-1.5 font-medium text-emerald-700">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  <span>本地 Web 客户端已实现；独立桌面发布待验收</span>
                </div>
                <ul className="space-y-1 text-stone-600 text-[11px] list-disc list-inside">
                  <li>全量接口协议已在真实浏览器中完整逆向与验证。</li>
                  <li>会话、私信单聊、群聊消息历史游标分页清晰可靠。</li>
                  <li>系统通知、消息免打扰（remindSetting）状态完全契合。</li>
                </ul>
              </div>
            </div>
          </div>

          {/* Section 2 */}
          <div className="space-y-3">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-orange-700 flex items-center gap-1.5">
              <Globe className="h-3.5 w-3.5 text-orange-600" />
              二、微博真实接口契约与映射
            </h4>
            <div className="overflow-x-auto rounded-xl border border-[#E5DFD5]">
              <table className="w-full text-left border-collapse text-[11px]">
                <thead>
                  <tr className="bg-[#FAF8F5] text-stone-600 border-b border-[#E5DFD5]">
                    <th className="p-2.5 font-medium">业务功能</th>
                    <th className="p-2.5 font-medium">微博真实接口路径</th>
                    <th className="p-2.5 font-medium">关键参数与字段</th>
                    <th className="p-2.5 font-medium">客户端支持</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAE4DB] font-mono">
                  <tr>
                    <td className="p-2.5 font-sans text-stone-900">会话列表</td>
                    <td className="p-2.5 text-sky-700">/2/direct_messages/contacts.json</td>
                    <td className="p-2.5 text-stone-600">unread_count, type, at, bulletin</td>
                    <td className="p-2.5 text-emerald-700 font-sans font-medium">完整支持</td>
                  </tr>
                  <tr>
                    <td className="p-2.5 font-sans text-stone-900">群聊消息</td>
                    <td className="p-2.5 text-sky-700">/webim/groupchat/query_messages.json</td>
                    <td className="p-2.5 text-stone-600">id, count, max_mid (历史游标)</td>
                    <td className="p-2.5 text-emerald-700 font-sans font-medium">完整支持</td>
                  </tr>
                  <tr>
                    <td className="p-2.5 font-sans text-stone-900">私信单聊</td>
                    <td className="p-2.5 text-sky-700">/2/direct_messages/conversation.json</td>
                    <td className="p-2.5 text-stone-600">uid, count, max_id (分页拉取)</td>
                    <td className="p-2.5 text-emerald-700 font-sans font-medium">完整支持</td>
                  </tr>
                  <tr>
                    <td className="p-2.5 font-sans text-stone-900">免打扰控制</td>
                    <td className="p-2.5 text-sky-700">remindSetting / push_settings.json</td>
                    <td className="p-2.5 text-stone-600">1:免打扰, 2:接收提醒</td>
                    <td className="p-2.5 text-emerald-700 font-sans font-medium">完整支持</td>
                  </tr>
                  <tr>
                    <td className="p-2.5 font-sans text-stone-900">系统通知</td>
                    <td className="p-2.5 text-sky-700">Tauri Native + Web Notification API</td>
                    <td className="p-2.5 text-stone-600">title, body, icon, sound</td>
                    <td className="p-2.5 text-emerald-700 font-sans font-medium">完整支持</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Section 3 */}
          <div className="space-y-3">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-orange-700 flex items-center gap-1.5">
              <Zap className="h-3.5 w-3.5 text-orange-600" />
              三、OpenDesign 交互模式审查与改进落地
            </h4>
            <div className="space-y-2.5">
              <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#E7E1D8]">
                <div className="font-semibold text-stone-900 mb-1 flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-orange-500" />
                  1. 亮色淡暖色色调（Light Warm Palette）
                </div>
                <p className="text-[11px] text-stone-600">
                  采用 Warm Paper / Light Editorial 设计方向：以 #FAF8F5 象牙暖白为基础底色，搭配纯白表面、#E7E1D8 暖石微边框与微博暖橙（#F97316），彻底消除深色高对比炫光，大幅提高长时间文本阅读舒适度。
                </p>
              </div>

              <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#E7E1D8]">
                <div className="font-semibold text-stone-900 mb-1 flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-orange-500" />
                  2. 连续消息聚合展示（Consecutive Message Clustering）
                </div>
                <p className="text-[11px] text-stone-600">
                  针对同用户在同一分钟内的连续发送消息，合并气泡并隐藏冗余头像与昵称，紧凑间距（减少 40% 垂直空白），悬停展示精细时间，显著提升大屏与分屏信息密度。
                </p>
              </div>

              <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#E7E1D8]">
                <div className="font-semibold text-stone-900 mb-1 flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-orange-500" />
                  3. 消息流时间轴置底与自动吸附（Timeline Pinning & FAB）
                </div>
                <p className="text-[11px] text-stone-600">
                  修正历史倒置反模式，确保顶部为早先历史、最新消息置于最底部；页面初始化与新消息到达时平滑吸底，向上翻阅历史超 240px 时浮现「回到最新」悬浮按钮。
                </p>
              </div>

              <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#E7E1D8]">
                <div className="font-semibold text-stone-900 mb-1 flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-orange-500" />
                  4. 未读分界线与一键直达跳转（Unread Divider & Quick Jump）
                </div>
                <p className="text-[11px] text-stone-600">
                  会话内存在未读消息时，醒目渲染「以下为未读消息」分割线，顶部浮现「有 N 条未读消息 · 点击直达」快捷条，避免点击会话即暴力清零导致的用户阅读迷失。
                </p>
              </div>

              <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#E7E1D8]">
                <div className="font-semibold text-stone-900 mb-1 flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-orange-500" />
                  5. 键盘无障碍与防呆设计（Accessibility & Error Prevention）
                </div>
                <p className="text-[11px] text-stone-600">
                  全局弹窗与搜索框支持 ESC 快速退出，消息流集成 role=&quot;log&quot; 与 aria-live=&quot;polite&quot; 无障碍标准。
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="p-3.5 bg-[#FAF8F5] border-t border-[#E5DFD5] flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold cursor-pointer shadow-xs"
          >
            已阅读并了解
          </button>
        </div>
      </div>
    </div>
  );
}
