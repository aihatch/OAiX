import { Hono } from "hono";
import {
  getModelConfig,
  resetModelConfig,
  updateModelConfig,
  type ModelConfig,
} from "../config/modelConfig";
import { testProviderConnection } from "../agent/modelClient";
import { getActiveProvider as getProvider } from "../persistence/providerStore";

/** 兼容旧客户端的单配置接口；新界面走 /api/providers */
export const configRoute = new Hono();

configRoute.get("/api/config", (c) => {
  const config = getModelConfig();
  if (!config) return c.json({ error: "还没有可用的模型服务" }, 404);
  return c.json(config);
});

configRoute.post("/api/config", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Partial<ModelConfig>;
  const next = updateModelConfig(body);
  if (!next) return c.json({ error: "还没有可用的模型服务" }, 404);
  return c.json(next);
});

configRoute.delete("/api/config", (c) => c.json(resetModelConfig()));

/**
 * 连接测试：用传入配置向模型端点发一条最小请求。
 * 不传 body 时使用当前生效配置。
 */
configRoute.post("/api/config/test", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Partial<ModelConfig>;
  const active = getProvider();
  if (!active) return c.json({ ok: false, message: "还没有可用的模型服务" });
  return c.json(await testProviderConnection({ ...active, ...body }));
});
