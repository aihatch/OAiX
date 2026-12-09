import { apiFetch } from "../desktop/endpoint";

export type AutomationEventName = "app_start" | "file_change";

export type AutomationSchedule =
  | { kind: "daily"; time: string }
  | { kind: "weekly"; time: string; weekday: number }
  | { kind: "monthly"; time: string; day: number }
  | { kind: "once"; at: string }
  | { kind: "event"; event: "app_start" }
  | { kind: "event"; event: "file_change"; path: string };

export type AutomationRunStatus = "success" | "partial" | "error";

export interface AutomationRetryPolicy {
  enabled: boolean;
  maxAttempts: number;
  delayMinutes: number;
}

export interface AutomationSkippedStep {
  name: string;
  reason: string;
}

export interface AutomationRunRecord {
  id: string;
  startedAt: string;
  finishedAt: string;
  status: AutomationRunStatus;
  summary: string;
  threadId?: string;
  attempt: number;
  skipped?: AutomationSkippedStep[];
}

export interface AutomationTask {
  id: string;
  name: string;
  prompt: string;
  schedule: AutomationSchedule;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  retry?: AutomationRetryPolicy;
  retryAttempt?: number;
  retryAt?: string;
  nextRunAt?: string;
  lastRunAt?: string;
  lastStatus?: AutomationRunStatus;
  lastSummary?: string;
  lastThreadId?: string;
  lastSkipped?: AutomationSkippedStep[];
  runs?: AutomationRunRecord[];
}

export interface AutomationRunResult {
  ok: boolean;
  status: AutomationRunStatus;
  threadId?: string;
  summary: string;
  error?: string;
  task?: AutomationTask;
}

export function scheduleText(schedule: AutomationSchedule): string {
  if (schedule.kind === "event") {
    return schedule.event === "app_start" ? "应用启动时" : `文件变化：${schedule.path}`;
  }
  if (schedule.kind === "daily") return `每天 ${schedule.time}`;
  if (schedule.kind === "monthly") return `每月 ${schedule.day} 日 ${schedule.time}`;
  if (schedule.kind === "once") {
    const at = new Date(schedule.at);
    if (Number.isNaN(at.getTime())) return "单次执行";
    const pad = (value: number) => String(value).padStart(2, "0");
    return `单次 ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  }
  const names = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  return `每${names[Math.max(0, Math.min(6, schedule.weekday - 1))]} ${schedule.time}`;
}

export function nextRunText(value?: string): string {
  if (!value) return "尚未安排";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "尚未安排";
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const hour = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (sameDay) return `今天 ${hour}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (date.toDateString() === tomorrow.toDateString()) return `明天 ${hour}`;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${hour}`;
}

export async function fetchAutomations(): Promise<{
  tasks: AutomationTask[];
  running: string[];
}> {
  const res = await apiFetch("/api/automations");
  if (!res.ok) throw new Error(`automations ${res.status}`);
  return (await res.json()) as { tasks: AutomationTask[]; running: string[] };
}

export async function createAutomation(input: {
  name: string;
  prompt: string;
  schedule: AutomationSchedule;
  enabled: boolean;
  retry?: AutomationRetryPolicy;
}): Promise<AutomationTask> {
  const res = await apiFetch("/api/automations", {
    method: "POST",
    body: JSON.stringify(input),
  });
  const data = (await res.json()) as AutomationTask & { error?: string };
  if (!res.ok) throw new Error(data.error ?? "创建自动化失败");
  return data;
}

export async function updateAutomation(
  id: string,
  patch: Partial<
    Pick<AutomationTask, "name" | "prompt" | "schedule" | "enabled"> & {
      retry: AutomationRetryPolicy;
    }
  >
): Promise<AutomationTask> {
  const res = await apiFetch(`/api/automations/${id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  const data = (await res.json()) as AutomationTask & { error?: string };
  if (!res.ok) throw new Error(data.error ?? "更新自动化失败");
  return data;
}

export async function deleteAutomation(id: string): Promise<void> {
  const res = await apiFetch(`/api/automations/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? "删除自动化失败");
  }
}

export async function runAutomation(id: string): Promise<AutomationRunResult> {
  const res = await apiFetch(`/api/automations/${id}/run`, { method: "POST" });
  const data = (await res.json()) as AutomationRunResult & { error?: string };
  if (!res.ok) throw new Error(data.error ?? "运行自动化失败");
  return data;
}
