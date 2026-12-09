import { Hono } from "hono";
import { cors } from "hono/cors";
import { configRoute } from "./routes/config";
import { providersRoute } from "./routes/providers";
import { chatRoute } from "./routes/chat";
import { threadsRoute } from "./routes/threads";
import { skillsRoute } from "./routes/skills";
import { mcpRoute } from "./routes/mcp";
import { desktopRoute } from "./routes/desktop";
import { workspaceRoute } from "./routes/workspace";
import { profileRoute } from "./routes/profile";
import { systemRoute } from "./routes/system";
import { automationsRoute } from "./routes/automations";
import { attachmentsRoute } from "./routes/attachments";
import { speechRoute } from "./routes/speech";
import { toolsRoute } from "./routes/media";

/**
 * 应用装配：只负责路由与横切中间件，不负责监听端口。
 * - 独立运行：index.ts 调用 serve()
 * - 桌面 sidecar：desktop/entry.ts 调用 serve() 并回传端口
 */
export const app = new Hono();

// 桌面 WebView 与本地服务不同源，需要 CORS；访问仍受 token 保护。
app.use(
  "*",
  cors({
    origin: "*",
    allowHeaders: ["Content-Type", "X-Oaix-Token"],
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  })
);

// 桌面模式下由 Rust 注入一次性 token；独立 Web 模式不设置该环境变量。
app.use("/api/*", async (c, next) => {
  const expected = process.env.OAiX_TOKEN;
  if (!expected) return next();
  const provided = c.req.header("x-oaix-token");
  if (provided !== expected) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return next();
});

app.get("/api/health", (c) =>
  c.json({ ok: true, desktop: Boolean(process.env.OAiX_TOKEN) })
);

app.route("/", configRoute);
app.route("/", providersRoute);
app.route("/", chatRoute);
app.route("/", threadsRoute);
app.route("/", skillsRoute);
app.route("/", mcpRoute);
app.route("/", desktopRoute);
app.route("/", workspaceRoute);
app.route("/", profileRoute);
app.route("/", systemRoute);
app.route("/", automationsRoute);
app.route("/", attachmentsRoute);
app.route("/", speechRoute);
app.route("/", toolsRoute);
