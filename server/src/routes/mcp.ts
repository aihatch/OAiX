import { Hono } from "hono";
import {
  listServers,
  addServer,
  updateServer,
  removeServer,
  type McpServerConfig,
  type McpTransport,
} from "../persistence/mcpStore";
import { invalidateMcpCache, testServer } from "../agent/tools/mcpTools";

/** MCP server 管理：配置登记、启停、删除与连通测试；工具聚合在 chat 路由完成 */
export const mcpRoute = new Hono();

mcpRoute.get("/api/mcp", (c) => c.json(listServers()));

function validate(body: any): string | null {
  const transport = body?.transport as McpTransport;
  if (transport !== "stdio" && transport !== "http") return "传输类型必须是 stdio 或 http";
  if (!body?.name?.trim()) return "请填写 server 名称";
  if (transport === "stdio" && !body?.command?.trim()) return "stdio 类型需填写命令";
  if (transport === "http" && !/^https?:\/\/.+/.test(body?.url ?? "")) return "http 类型需填写合法 URL";
  return null;
}

mcpRoute.post("/api/mcp", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const err = validate(body);
  if (err) return c.json({ ok: false, message: err }, { status: 400 });

  const server = addServer({
    name: String(body.name).trim(),
    transport: body.transport as McpTransport,
    command: body.transport === "stdio" ? String(body.command).trim() : undefined,
    args: Array.isArray(body.args) ? body.args.map(String) : [],
    env: body.env && typeof body.env === "object" ? body.env : {},
    url: body.transport === "http" ? String(body.url).trim() : undefined,
    headers: body.headers && typeof body.headers === "object" ? body.headers : {},
    enabled: body.enabled !== false,
  });
  await invalidateMcpCache();
  return c.json(server);
});

mcpRoute.patch("/api/mcp/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const patch: Partial<McpServerConfig> = {};
  if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
  if (typeof body.name === "string") patch.name = body.name.trim();
  if (body.args !== undefined) patch.args = Array.isArray(body.args) ? body.args.map(String) : [];
  if (body.env !== undefined) patch.env = body.env ?? {};
  if (body.headers !== undefined) patch.headers = body.headers ?? {};
  if (body.command !== undefined) patch.command = String(body.command).trim();
  if (body.url !== undefined) patch.url = String(body.url).trim();

  const server = updateServer(id, patch);
  if (!server) return c.json({ ok: false, message: "server 不存在" }, { status: 404 });
  await invalidateMcpCache();
  return c.json(server);
});

mcpRoute.delete("/api/mcp/:id", async (c) => {
  const id = c.req.param("id");
  removeServer(id);
  await invalidateMcpCache();
  return c.json({ success: true });
});

mcpRoute.post("/api/mcp/:id/test", async (c) => {
  const id = c.req.param("id");
  const result = await testServer(id);
  return c.json(result);
});
