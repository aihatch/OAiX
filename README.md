# OAiX

> 一个可对话、可操作本机的桌面 AI 工作台。Tauri 2 + React 18 + Node sidecar；界面按 `docs/design/assets` 定稿设计还原，模型、权限、技能与 MCP 均可在应用内配置。

<p>
    <a href="https://github.com/aihatch/OAiX/issues">
        <img src="https://img.shields.io/github/issues/aihatch/OAiX" alt="issue">
    </a>
    <a href="https://github.com/aihatch/OAiX" target='_blank'>
        <img alt="GitHub repo stars" src="https://img.shields.io/github/stars/aihatch/OAiX?style=social">
    </a>
    <a href="https://github.com/aihatch/OAiX">
        <img src="https://img.shields.io/github/forks/aihatch/OAiX" alt="forks">
    </a>
</p>

**技术栈**

`Tauri 2` · `React 18` · `TypeScript` · `Vite 5` · `@auipage/react` · `Zustand` · `Node/TS` · `Hono` · `LangGraph` · `MCP` · `SSE`

**产品介绍页**：[`docs/index.html`](https://aihatch.github.io/OAiX) — 产品定位、核心能力、技术架构与工具清单的完整说明。

**项目地址**：<https://github.com/aihatch/OAiX>

## 下载与安装

GitHub Releases 计划提供 macOS 与 Windows 安装包；Linux 不提供预编译安装包，需下载源码自行构建。具体资产以对应版本的 Releases 页面为准。

| 平台 | 安装包 | 说明 |
| --- | --- | --- |
| macOS | `.dmg` | 提供对应架构的 `.dmg`（当前资产为 Apple Silicon）；安装包内置 Node，首次启动复制到 `~/Library/Application Support/OAiX/runtime`；音视频引擎（ffmpeg）按需安装。首次打开若被 Gatekeeper 拦截，右键选择“打开” |
| Windows | `.exe` / `.msi` | Windows 10 / 11；优先下载与你架构匹配的安装包，安装包内置 `node.exe`（音视频引擎按需安装），SmartScreen 提示时选择“更多信息 → 仍要运行” |
| Linux | 源码包 | 从 Releases 或仓库下载源码，按下方“Linux 构建”步骤自行打包 |

应用内“设置 → 数据与更新 → 检查更新”读取 GitHub Releases 的 latest 版本，并按当前平台与架构匹配安装包：macOS 选择 `.dmg`，Windows 选择 `.exe` / `.msi`；Linux 直接给出源码包并提示自行构建。

当前 0.1.0 是未签名的本地开发构建版：macOS 未做 Apple Developer ID 签名与公证，Windows 未做代码签名。正式 Releases 发布前需要配置对应证书；在此之前，macOS 可在“系统设置 → 隐私与安全性”允许打开，Windows 可在 SmartScreen 中选择“更多信息 → 仍要运行”。

### 桌面安装包与运行时

macOS 与 Windows 用户机器通常没有源码目录，也不保证安装了 Node。两个平台的安装包都会携带服务端依赖和与构建机同架构的 Node 可执行文件：`npm run app:build` 先准备构建机数据目录，再把运行时放进 `src-tauri/resources/runtime`；安装版首次启动复制到用户数据目录（macOS `~/Library/Application Support/OAiX/runtime`，Windows `%APPDATA%\OAiX\runtime`），之后直接复用。用户数据与检查点不会进入安装包。

音视频处理需要的 ffmpeg **不再随包分发**，改由技能中心按需安装（见下节），音视频引擎里原本还带着一份 ffmpeg 与 ffprobe，去掉之后安装包再少约 100 MB。

打包分两步压体积。第一步 `scripts/build-server.mjs` 用 esbuild 把引擎打成一个 `entry.mjs`，**纯 JS 依赖全部内联**（hono、LangGraph、docx、exceljs、pdf-lib、pptxgenjs、MCP SDK 等），只把 `better-sqlite3`（原生模块）与 `pdfjs-dist`（运行时要按路径读 worker / wasm / cmaps）留成外部依赖。第二步 `scripts/prune-runtime.mjs` 从 `server/runtime-dependencies.json` 的直接依赖出发解析实际安装闭包，只留下这两个包，并清掉 better-sqlite3 的编译期源码（`deps/sqlite3.c` 约 10 MB）、`prebuild-install` 依赖树、测试示例文档与 source map。

当前开发构建中 `node_modules` 由 532 MB 降至 16 MB，引擎入口 7.6 MB，`.app` 为 141 MiB，DMG 为 47 MiB；裁剪不改变 PDF、Office、MCP、SQLite 检查点等现有能力。PDF 只有 pdfjs-dist 一条链路（原先作为兜底的 pdf-parse 自带一份 14 MB 的 legacy pdf.js，已移除）。

### 音视频引擎（ffmpeg）

`视频处理`、`音频处理` 两个技能默认关闭，第一次启用时会先探测本机是否已有可用的 ffmpeg：

- 已有（Homebrew、`/usr/bin`、`C:\Program Files\ffmpeg` 等）就直接复用，不下载任何东西；
- 没有则弹确认框，说明下载量与占用空间（macOS 约 104 MB，Windows 约 180 MB 下载 / 320 MB 落地），用户同意后下载官方预编译包到 `server/data/tools/media/<platform>-<arch>/`，校验 SHA-256 并试运行一次再算安装完成；
- 用户拒绝时技能保持关闭，不会反复打扰，下次手动启用才会再问一次。

离线或内网环境可先用 `OAiX_MEDIA_PACK_DIR` 指向一个放好 `ffmpeg` 与 `ffprobe` 的目录，安装时会直接复制；排障时可用 `OAiX_MEDIA_IGNORE_SYSTEM=1` 忽略系统里的 ffmpeg，强制走应用内安装。

```bash
# macOS（需要 Node.js 20+、Rust stable、Xcode Command Line Tools）
git clone https://github.com/aihatch/OAiX.git
cd OAiX
npm install
npm run app:build
```

```powershell
# Windows（需要 Node.js 20+、Rust stable 与 Tauri 2 的 Windows 前置依赖）
git clone https://github.com/aihatch/OAiX.git
cd OAiX
npm install
npm run app:build
```

不要在 macOS 上交叉生成 Windows 安装包，也不要在 Windows 上交叉生成 macOS 安装包：运行时依赖和 Node 可执行文件都是平台相关的。macOS 当前 DMG 约 47 MB，安装后首次启动会在本机复制约 137 MB 运行时，属于正常现象。

macOS 打包前会自动执行 `npm run clean:dmg`，清理上次失败留下的 `rw.*.dmg` 读写镜像。如果终端报 `hdiutil: couldn't unmount ... 资源忙`，先运行 `npm run clean:dmg`，再重新执行 `npm run app:build`。

### Linux 构建

需要 Node.js 20+、Rust stable 与 Tauri 的 Linux 系统依赖（WebKitGTK、libappindicator、librsvg 等，具体以 Tauri 2 官方前置要求为准）。

```bash
git clone https://github.com/aihatch/OAiX.git
cd OAiX
npm install
npm run app:build
```

构建产物位于 `src-tauri/target/release/bundle/`；开发调试可直接运行 `npm run app:dev`。

## 快速开始

独立工程，前端通过 `npm install` 安装 `@auipage/react`，不做本地 link。

前端与 sidecar 共用仓库根目录的单一 npm 工程，不需要单独安装 `server` 依赖：

```bash
npm install
cp server/.env.default server/.env   # 可选，默认端口 4000
```

```bash
npm run dev        # 浏览器模式：server（4000）+ 前端（5173）
npm run app:dev    # 桌面模式：Tauri 自动拉起 sidecar 与 Vite
npm run build      # 类型检查 sidecar + 构建前端（输出根目录 dist/）
npm run app:build  # 打包桌面应用
```

### 前端 · `src`

前端源码位于根目录 `src/`，构建配置、`index.html` 与 `package.json` 都在仓库根目录：

```bash
npm run dev:ui    # http://localhost:5173，/api 代理到后端 4000 端口
npm run build:ui  # tsc --noEmit && vite build
```

### 后端 · `server`

```bash
cp server/.env.default server/.env   # 可选；不创建时默认端口 4000
npm run dev:server                   # 独立服务 http://localhost:4000
```

桌面模式下不需要手动启动 `server`：Tauri 会以 sidecar 方式拉起 `server/src/desktop/entry.ts`，端口随机且只监听回环地址。

## 架构概览

- **表现层** — React 18 负责页面与状态，`@auipage/react` 提供 ChatTransport、MessageHistory、ThreadList 适配器与 ReactTool 渲染协议，把流式事件映射成消息、工具卡与审批交互；Zustand 管理本地单实例状态，三端响应式布局。
- **桥接层** — `ChatTransport`、`MessageHistory`、`ThreadList` 适配器对齐编排器协议，本地 Provider 自建唯一 store，避免双实例。
- **智能体层** — LangGraph 状态图编排「模型 → 审批 → 工具 → 模型」循环；`interrupt()` 暂停等待用户确认，`Command(resume)` 恢复执行，SSE 将文本、工具卡与权限请求桥接为前端协议。检查点落在 `server/data/agent-checkpoints.sqlite`，进程重启后线程状态与待审批任务仍保留。
- **能力层** — 浏览器工具、Node 工具、内置 Skills 与 MCP 聚合工具；配置、会话、技能、MCP 以 JSON 文件持久化。

## 版权

MIT License

Copyright (c) [zxl20070701](https://zxl20070701.github.io/notebook/home.html) 走一步，再走一步