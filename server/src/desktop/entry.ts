import { serve } from "@hono/node-server";
import { app } from "../app";
import { gateway } from "./gateway";
import { startAutomationScheduler } from "../automation/scheduler";

/**
 * 桌面 sidecar 入口。
 * 由 Tauri 启动：安装包里执行构建期打好的 `dist/entry.mjs`，源码运行时走 tsx。
 * 启动参数：
 *  - 监听 127.0.0.1 随机端口（不对外暴露）
 *  - 将端口通过 stdout 的 OAiX_AGENT_READY 行回传给 Rust
 *  - 通过回环 WebSocket 向 Rust 网关报到，后续能力调用复用该连接
 */
const token = process.env.OAiX_TOKEN ?? "";
const gatewayUrl = process.env.OAiX_GATEWAY_URL ?? "";
const parentPid = process.ppid;

// Tauri 被强制退出时 RunEvent::Exit 不会触发；sidecar 不能因此变成孤儿进程，
// 否则后台调度器会继续存活并与下一次启动的实例重复执行自动化任务。
const parentWatchdog = setInterval(() => {
  if (process.ppid !== parentPid || process.ppid === 1) {
    shutdown("parent exited");
  }
}, 2000);
parentWatchdog.unref();

const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => {
  const endpoint = {
    port: info.port,
    baseUrl: `http://127.0.0.1:${info.port}`,
  };
  console.log(`OAiX_AGENT_READY ${JSON.stringify(endpoint)}`);
  gateway.connect(gatewayUrl, token);
  // 等桌面网关连接后再启动调度，避免到点任务在能力未就绪时执行。
  startAutomationScheduler();
});

function shutdown(signal: string): void {
  console.log(`[oaix-agent] ${signal} received, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("uncaughtException", (err) => {
  console.error("[oaix-agent] uncaughtException", err);
});
process.on("unhandledRejection", (err) => {
  console.error("[oaix-agent] unhandledRejection", err);
});
