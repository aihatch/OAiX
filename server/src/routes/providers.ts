import { Hono } from "hono";
import {
  activateProvider,
  createProvider,
  deleteProvider,
  getActiveProvider,
  getProvider,
  getProviderRegistry,
  updateProvider,
  type ProviderConfig,
} from "../persistence/providerStore";
import { testProviderConnection } from "../agent/modelClient";

export const providersRoute = new Hono();

function validate(body: Partial<ProviderConfig>): string | null {
  if (!String(body.name ?? "").trim()) return "请填写服务名称";
  if (!String(body.baseURL ?? "").trim()) return "请填写服务地址";
  if (!/^https?:\/\/.+/.test(String(body.baseURL ?? "").trim())) {
    return "服务地址需以 http:// 或 https:// 开头";
  }
  if (!String(body.model ?? "").trim()) return "请填写模型名";
  const temperature = Number(body.temperature ?? 0.7);
  if (!(temperature >= 0 && temperature <= 2)) return "温度需在 0 ~ 2 之间";
  const topP = Number(body.topP ?? 1);
  if (!(topP > 0 && topP <= 1)) return "topP 需在 0 ~ 1 之间";
  const maxTokens = Number(body.maxTokens ?? 2048);
  if (!Number.isFinite(maxTokens) || maxTokens <= 0) return "最大 token 数需为正整数";
  const timeoutMs = Number(body.timeoutMs ?? 60000);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return "超时时间需为正数";
  return null;
}

function normalizeBody(body: Record<string, unknown>): Partial<ProviderConfig> {
  return {
    id: body.id === undefined ? undefined : String(body.id),
    name: body.name === undefined ? undefined : String(body.name),
    vendor: body.vendor === undefined ? undefined : String(body.vendor),
    protocol:
      body.protocol === undefined
        ? undefined
        : body.protocol === "anthropic"
          ? "anthropic"
          : "openai",
    baseURL: body.baseURL === undefined ? undefined : String(body.baseURL),
    model: body.model === undefined ? undefined : String(body.model),
    apiKey: body.apiKey === undefined ? undefined : String(body.apiKey),
    temperature: body.temperature === undefined ? undefined : Number(body.temperature),
    topP: body.topP === undefined ? undefined : Number(body.topP),
    maxTokens: body.maxTokens === undefined ? undefined : Number(body.maxTokens),
    timeoutMs: body.timeoutMs === undefined ? undefined : Number(body.timeoutMs),
    systemPrompt: body.systemPrompt === undefined ? undefined : String(body.systemPrompt),
  };
}

function compact(body: Partial<ProviderConfig>): Partial<ProviderConfig> {
  return Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined)
  ) as Partial<ProviderConfig>;
}

providersRoute.get("/api/providers", (c) => c.json(getProviderRegistry()));

providersRoute.post("/api/providers", async (c) => {
  const body = compact(
    normalizeBody((await c.req.json().catch(() => ({}))) as Record<string, unknown>)
  );
  const error = validate(body);
  if (error) return c.json({ error }, 400);
  return c.json(createProvider(body), 201);
});

// 固定路径放在动态路径之前，避免 test 被 :id 捕获
providersRoute.post("/api/providers/test", async (c) => {
  const body = compact(
    normalizeBody((await c.req.json().catch(() => ({}))) as Record<string, unknown>)
  );
  const existing = body.id ? getProvider(String(body.id)) : null;
  const provider: ProviderConfig = {
    ...(existing ?? getActiveProvider() ?? {
      id: "",
      name: "临时服务",
      vendor: "custom",
      protocol: "openai" as const,
      baseURL: "",
      model: "",
      apiKey: "",
      temperature: 0.7,
      topP: 1,
      maxTokens: 2048,
      timeoutMs: 60000,
      systemPrompt: "",
      createdAt: "",
      updatedAt: "",
    }),
    ...body,
  } as ProviderConfig;
  return c.json(await testProviderConnection(provider));
});

providersRoute.patch("/api/providers/:id", async (c) => {
  const id = c.req.param("id");
  const body = compact(
    normalizeBody((await c.req.json().catch(() => ({}))) as Record<string, unknown>)
  );
  const error = validate({ ...(getProvider(id) ?? {}), ...body });
  if (error) return c.json({ error }, 400);
  const updated = updateProvider(id, body);
  if (!updated) return c.json({ error: "服务不存在" }, 404);
  return c.json(updated);
});

providersRoute.delete("/api/providers/:id", (c) => {
  const id = c.req.param("id");
  const next = deleteProvider(id);
  if (!next) return c.json({ error: "服务不存在" }, 404);
  return c.json(next);
});

providersRoute.post("/api/providers/:id/activate", (c) => {
  const id = c.req.param("id");
  const next = activateProvider(id);
  if (!next) return c.json({ error: "服务不存在" }, 404);
  return c.json(next);
});

providersRoute.post("/api/providers/:id/test", async (c) => {
  const provider = getProvider(c.req.param("id"));
  if (!provider) return c.json({ error: "服务不存在" }, 404);
  return c.json(await testProviderConnection(provider));
});
