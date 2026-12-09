import { serve } from "@hono/node-server";
import { app } from "./app";
import { startAutomationScheduler } from "./automation/scheduler";

const port = Number(process.env.PORT ?? 4000);

startAutomationScheduler();

console.log(`[oaix-server] listening on http://localhost:${port}`);

// 独立 Web 模式入口：与桌面 sidecar 共用同一套 app 装配。
serve({ fetch: app.fetch, port });
