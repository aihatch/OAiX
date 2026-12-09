import { Hono } from "hono";
import {
  createAutomation,
  deleteAutomation,
  getAutomation,
  isValidRetryPolicy,
  isValidSchedule,
  listAutomations,
  updateAutomation,
  type AutomationRetryPolicy,
} from "../persistence/automationStore";
import {
  isAutomationRunning,
  runAutomationNow,
  runningAutomationIds,
} from "../automation/scheduler";

/** 自动化任务 CRUD 与手动执行。定时运行由 automation/scheduler.ts 负责。 */
export const automationsRoute = new Hono();

automationsRoute.get("/api/automations", (c) =>
  c.json({ tasks: listAutomations(), running: runningAutomationIds() })
);

automationsRoute.post("/api/automations", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  const schedule = body.schedule;
  const enabled = body.enabled !== false;

  if (!name) return c.json({ error: "请填写任务名称" }, 400);
  if (name.length > 40) return c.json({ error: "任务名称不能超过 40 个字符" }, 400);
  if (!prompt) return c.json({ error: "请填写执行内容" }, 400);
  if (prompt.length > 4000) return c.json({ error: "执行内容不能超过 4000 个字符" }, 400);
  if (!isValidSchedule(schedule)) return c.json({ error: "运行时间格式无效" }, 400);
  if (body.retry !== undefined && !isValidRetryPolicy(body.retry)) {
    return c.json({ error: "重试设置无效" }, 400);
  }

  return c.json(
    createAutomation({
      name,
      prompt,
      schedule,
      enabled,
      retry: body.retry as Partial<AutomationRetryPolicy> | undefined,
    })
  );
});

automationsRoute.patch("/api/automations/:id", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const task = getAutomation(id);
  if (!task) return c.json({ error: "自动化任务不存在" }, 404);

  const patch: {
    name?: string;
    prompt?: string;
    schedule?: typeof task.schedule;
    enabled?: boolean;
    retry?: AutomationRetryPolicy;
  } = {};
  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 40) return c.json({ error: "任务名称需为 1–40 个字符" }, 400);
    patch.name = name;
  }
  if (body.prompt !== undefined) {
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt || prompt.length > 4000) return c.json({ error: "执行内容需为 1–4000 个字符" }, 400);
    patch.prompt = prompt;
  }
  if (body.schedule !== undefined) {
    if (!isValidSchedule(body.schedule)) return c.json({ error: "运行时间格式无效" }, 400);
    patch.schedule = body.schedule;
  }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") return c.json({ error: "enabled 必须是布尔值" }, 400);
    patch.enabled = body.enabled;
  }
  if (body.retry !== undefined) {
    if (!isValidRetryPolicy(body.retry)) return c.json({ error: "重试设置无效" }, 400);
    patch.retry = body.retry;
  }

  return c.json(updateAutomation(id, patch));
});

automationsRoute.delete("/api/automations/:id", (c) => {
  const id = c.req.param("id");
  if (isAutomationRunning(id)) return c.json({ error: "任务正在执行，完成后再删除" }, 409);
  if (!deleteAutomation(id)) return c.json({ error: "自动化任务不存在" }, 404);
  return c.json({ ok: true });
});

automationsRoute.post("/api/automations/:id/run", async (c) => {
  const id = c.req.param("id");
  const task = getAutomation(id);
  if (!task) return c.json({ error: "自动化任务不存在" }, 404);
  if (isAutomationRunning(id)) return c.json({ error: "任务正在执行" }, 409);
  const result = await runAutomationNow(id);
  if (!result) return c.json({ error: "任务未能启动" }, 409);
  return c.json({ ...result, task: getAutomation(id) });
});
