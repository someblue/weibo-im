# 微博私信 桌面客户端 (Weibo IM)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Tauri](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
[![Next.js](https://img.shields.io/badge/Next.js-v16-black?logo=next.js&logoColor=white)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-v19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind-v4-38B2AC?logo=tailwind-css&logoColor=white)](https://tailwindcss.com/)
[![shadcn/ui](https://img.shields.io/badge/shadcn%2Fui-latest-black)](https://ui.shadcn.com/)

> 基于 **Tauri 2 + Next.js + React 19 + shadcn/ui + Tailwind CSS** 构建的轻量级微博私信桌面客户端。

---

## 📌 项目定位

将网页版微博私信封装为独立的跨平台桌面即时通讯应用：
- **沉浸专注**：剥离微博主站信息流，专注于私信对话沟通与快捷回复。
- **桌面原生体验**：提供独立应用窗口、快捷唤醒、macOS / Windows 系统托盘与原生未读消息通知。
- **轻量低占用**：基于 Rust & 系统原生 WebView 核心，内存与 CPU 资源占用显著低于传统 Electron 方案。

---

## 🛠 技术栈

| 层次 | 技术选型 | 说明 |
| :--- | :--- | :--- |
| **桌面运行时** | [Tauri v2](https://v2.tauri.app/) | Rust 驱动的安全、轻量跨平台桌面应用外壳 |
| **前端框架** | [Next.js 16](https://nextjs.org/) (App Router) | React 19 + SSG 静态导出 (`output: 'export'`) |
| **UI 组件库** | [shadcn/ui](https://ui.shadcn.com/) | 现代化无头 UI 组件体系 (Base UI + Tailwind) |
| **样式体系** | [Tailwind CSS v4](https://tailwindcss.com/) | 新一代 CSS 原子样式引擎与主题变量体系 |
| **图标库** | [lucide-react](https://lucide.dev/) | 统一且美观的矢量图标 |
| **包管理** | [pnpm](https://pnpm.io/) | 高效硬链接包管理器 |

---

## 📂 项目结构

```text
weibo-im/
├── src/                      # 前端源码 (Next.js App Router)
│   ├── app/                  # 页面路由与主界面
│   │   ├── globals.css       # 全局样式与 Tailwind 主题变量
│   │   ├── layout.tsx        # 应用根布局
│   │   └── page.tsx          # 主入口界面
│   ├── components/           # 组件目录
│   │   └── ui/               # shadcn/ui 组件 (Button, Card, Input 等)
│   └── lib/                  # 公共工具函数 (cn 等)
├── src-tauri/                # Tauri 桌面端工程 (Rust)
│   ├── capabilities/         # Tauri 权限与功能配置
│   ├── icons/                # 应用全尺寸图标资源
│   ├── src/                  # Rust 源码 (lib.rs, main.rs)
│   ├── Cargo.toml            # Rust 依赖声明
│   └── tauri.conf.json       # 桌面窗口、编译与打包主配置
├── public/                   # 静态静态资源
├── components.json           # shadcn/ui 配置文件
├── next.config.ts            # Next.js 配置 (已开启静态导出)
├── package.json              # 前端依赖与 NPM Scripts
└── README.md
```

---

## 🚀 快速上手

### 1. 环境准备

- **Node.js**: >= 20.0
- **pnpm**: >= 9.0 (`corepack enable` 或 `npm i -g pnpm`)
- **Rust 工具链**: `cargo`, `rustc` (通过 [rustup.rs](https://rustup.rs/) 安装)
- **Tauri 依赖**: 请参考 [Tauri 官方系统先决条件指南](https://v2.tauri.app/start/prerequisites/)

### 2. 安装依赖

```bash
pnpm install
```

### 3. 开发调试

- **启动网页端预览**：
  ```bash
  pnpm dev
  ```
  在浏览器访问 `http://localhost:3000`。

- **启动 Tauri 桌面应用调试**：
  ```bash
  pnpm tauri:dev
  ```
  会自动启动 Next.js 并在原生桌面窗口中加载调试。

### 4. 构建打包

- **导出前端静态资源**：
  ```bash
  pnpm build
  ```

- **打包跨平台桌面可执行文件 / 安装包**：
  ```bash
  pnpm tauri:build
  ```
  打包产物将输出在 `src-tauri/target/release/bundle/` 目录下（macOS `.dmg` / `.app`，Windows `.msi` / `.exe`）。

---

## 🗺 演进规划 (Roadmap)

- [x] 初始化工程脚手架 (Tauri 2 + Next.js 16 + shadcn/ui + Tailwind CSS v4)
- [x] 配置 Next.js SSG 静态导出与 Tauri 本地加载流程
- [ ] 封装微博网页版私信容器 (WebView / WebviewWindow 隔离与登录凭据保持)
- [ ] 系统托盘支持 (System Tray & 快捷菜单)
- [ ] 桌面原生通知与新消息角标提示
- [ ] 自定义标题栏 (Traffic Lights 深度融合)
- [ ] 全局快捷键呼出与防失焦沉浸模式

---

## 📄 开源许可

本项目基于 [MIT](LICENSE) 许可证分发。
