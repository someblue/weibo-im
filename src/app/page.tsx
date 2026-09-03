import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import {
  MessageSquare,
  Sparkles,
  ShieldCheck,
  Cpu,
  Layers,
  Palette,
  Terminal,
  ExternalLink,
  BellRing,
  MonitorCheck,
  GitBranch
} from "lucide-react";

export default function Home() {
  const stack = [
    { name: "Tauri 2", desc: "轻量安全 Rust 跨平台桌面应用引擎", icon: Cpu },
    { name: "Next.js 16", desc: "React 19 + App Router (Static Export)", icon: Layers },
    { name: "shadcn/ui", desc: "高度可定制的现代化无头组件体系", icon: Sparkles },
    { name: "Tailwind CSS v4", desc: "新一代现代化原子样式体系", icon: Palette },
  ];

  const milestones = [
    {
      title: "1. 网页版私信容器化",
      desc: "封装 Weibo Web Chat，支持 Cookie/Session 持久化与登录态保持",
      status: "就绪 (待开发)",
    },
    {
      title: "2. 系统原生集成",
      desc: "支持 macOS/Windows 系统托盘 (Tray)、未读消息气泡角标与原生通知",
      status: "待接入",
    },
    {
      title: "3. 沉浸式轻量客户端",
      desc: "去除微博主站信息流干扰，专注私信即时沟通与快捷回复",
      status: "规划中",
    },
  ];

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex flex-col items-center justify-center p-6 sm:p-10 font-sans selection:bg-rose-500/30 selection:text-rose-200">
      <main className="w-full max-w-4xl space-y-8">
        {/* Header Section */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-neutral-800/80 pb-6">
          <div className="flex items-center gap-4">
            <div className="h-14 w-14 rounded-2xl bg-gradient-to-br from-rose-500 to-amber-500 flex items-center justify-center shadow-lg shadow-rose-500/20">
              <MessageSquare className="h-7 w-7 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-2xl font-bold tracking-tight">微博私信 桌面客户端</h1>
                <Badge variant="outline" className="border-rose-500/40 text-rose-400 bg-rose-500/10">
                  Weibo IM
                </Badge>
              </div>
              <p className="text-sm text-neutral-400 mt-0.5">
                基于 Tauri 2 + Next.js + shadcn/ui 的沉浸式微博私信桌面版
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="bg-neutral-800 text-neutral-300 font-mono text-xs px-2.5 py-1">
              v0.1.0 脚手架就绪
            </Badge>
          </div>
        </div>

        {/* Tech Stack Cards */}
        <div>
          <h2 className="text-xs uppercase tracking-wider font-semibold text-neutral-400 mb-3 flex items-center gap-2">
            <MonitorCheck className="h-4 w-4 text-rose-400" />
            技术栈架构
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {stack.map((item) => {
              const Icon = item.icon;
              return (
                <Card key={item.name} className="bg-neutral-900/60 border-neutral-800/80 text-neutral-200">
                  <CardHeader className="p-4 pb-2 flex flex-row items-center gap-3 space-y-0">
                    <div className="p-2 rounded-lg bg-neutral-800 text-neutral-200">
                      <Icon className="h-4 w-4 text-rose-400" />
                    </div>
                    <CardTitle className="text-sm font-semibold">{item.name}</CardTitle>
                  </CardHeader>
                  <CardContent className="p-4 pt-1">
                    <CardDescription className="text-xs text-neutral-400">{item.desc}</CardDescription>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>

        {/* Product Roadmap / Architecture */}
        <Card className="bg-neutral-900/40 border-neutral-800/80 text-neutral-200">
          <CardHeader className="p-5 pb-3">
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-emerald-400" />
              功能设计与演进规划
            </CardTitle>
            <CardDescription className="text-xs text-neutral-400">
              定位为轻量、专注的桌面即时通讯工具，剥离主站信息流，专注即时消息收发。
            </CardDescription>
          </CardHeader>
          <Separator className="bg-neutral-800/60" />
          <CardContent className="p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {milestones.map((m) => (
                <div key={m.title} className="rounded-lg bg-neutral-950/60 border border-neutral-800/60 p-3 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-neutral-200">{m.title}</span>
                    <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-neutral-700 text-neutral-400">
                      {m.status}
                    </Badge>
                  </div>
                  <p className="text-[11px] leading-relaxed text-neutral-400">{m.desc}</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* Quick Actions & Development Commands */}
        <div className="rounded-xl bg-neutral-900/80 border border-neutral-800 p-4 space-y-3">
          <div className="flex items-center justify-between text-xs text-neutral-400">
            <span className="flex items-center gap-2 font-medium">
              <Terminal className="h-4 w-4 text-neutral-300" />
              开发启动指引
            </span>
            <div className="flex items-center gap-2">
              <a
                href="https://github.com/someblue/weibo-im"
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({
                  variant: "outline",
                  size: "sm",
                  className: "h-7 text-xs border-neutral-700 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 gap-1.5",
                })}
              >
                <GitBranch className="h-3.5 w-3.5" />
                GitHub 仓库
                <ExternalLink className="h-3 w-3 text-neutral-400" />
              </a>
            </div>
          </div>
          <div className="font-mono text-xs bg-neutral-950 rounded-lg p-3 text-neutral-300 space-y-1 border border-neutral-800/60">
            <p className="text-neutral-500"># 启动网页端调试</p>
            <p><span className="text-rose-400">pnpm</span> dev</p>
            <p className="text-neutral-500 pt-1"># 启动 Tauri 桌面窗口调试</p>
            <p><span className="text-rose-400">pnpm</span> tauri:dev</p>
            <p className="text-neutral-500 pt-1"># 构建生产桌面安装包</p>
            <p><span className="text-rose-400">pnpm</span> tauri:build</p>
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-neutral-500 pt-2">
          <p>© 2026 someblue · Weibo IM Desktop App</p>
          <div className="flex items-center gap-4">
            <span className="flex items-center gap-1.5 text-neutral-400">
              <BellRing className="h-3.5 w-3.5 text-amber-400" />
              脚手架初始化完成
            </span>
          </div>
        </div>
      </main>
    </div>
  );
}
