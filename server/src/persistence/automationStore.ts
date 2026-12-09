import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

/**
 * 自动化任务持久化与时间计算。
 * 只保存声明式配置与最近一次执行摘要；执行结果写入普通会话历史。
 */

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

interface AutomationFile {
  tasks: AutomationTask[];
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const FILE = join(__dirname, "..", "..", "data", "automations.json");

function read(): AutomationFile {
  try {
    if (!existsSync(FILE)) return { tasks: [] };
    const parsed = JSON.parse(readFileSync(FILE, "utf-8")) as AutomationFile;
    return { tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [] };
  } catch {
    return { tasks: [] };
  }
}

let cache: AutomationFile = read();

function persist(): void {
  try {
    mkdirSync(dirname(FILE), { recursive: true });
    writeFileSync(FILE, JSON.stringify(cache, null, 2), "utf-8");
  } catch {
    /* 写入失败不影响当前进程 */
  }
}

function parseTime(value: string): { hour: number; minute: number } | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

export function isValidSchedule(value: unknown, now = new Date()): value is AutomationSchedule {
  if (!value || typeof value !== "object") return false;
  const schedule = value as Record<string, unknown> & { kind?: string };
  if (schedule.kind === "event") {
    if (schedule.event === "app_start") return true;
    if (schedule.event === "file_change") {
      const path = typeof schedule.path === "string" ? schedule.path.trim() : "";
      const rooted = path.startsWith("/") || path.startsWith("~/") || /^[A-Za-z]:[\\/]/.test(path);
      return rooted && path.length <= 500 && !path.includes("\0");
    }
    return false;
  }
  if (schedule.kind === "once") {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(schedule.at ?? ""))) return false;
    const at = new Date(String(schedule.at));
    return !Number.isNaN(at.getTime()) && at.getTime() > now.getTime();
  }
  if (!parseTime(String(schedule.time ?? ""))) return false;
  if (schedule.kind === "daily") return true;
  if (schedule.kind === "weekly") {
    const weekday = Number(schedule.weekday);
    return Number.isInteger(weekday) && weekday >= 1 && weekday <= 7;
  }
  if (schedule.kind === "monthly") {
    const day = Number(schedule.day);
    return Number.isInteger(day) && day >= 1 && day <= 28;
  }
  return false;
}

export function isValidRetryPolicy(value: unknown): value is AutomationRetryPolicy {
  if (!value || typeof value !== "object") return false;
  const retry = value as Record<string, unknown>;
  if (retry.enabled !== undefined && typeof retry.enabled !== "boolean") return false;
  const maxAttempts = Number(retry.maxAttempts ?? 2);
  const delayMinutes = Number(retry.delayMinutes ?? 5);
  return (
    Number.isInteger(maxAttempts) &&
    maxAttempts >= 1 &&
    maxAttempts <= 5 &&
    Number.isInteger(delayMinutes) &&
    delayMinutes >= 1 &&
    delayMinutes <= 60
  );
}

export function normalizeRetryPolicy(value?: Partial<AutomationRetryPolicy> | null): AutomationRetryPolicy {
  return {
    enabled: value?.enabled === true,
    maxAttempts: Math.min(5, Math.max(1, Math.round(value?.maxAttempts ?? 2))),
    delayMinutes: Math.min(60, Math.max(1, Math.round(value?.delayMinutes ?? 5))),
  };
}

/** 计算严格晚于 from 的下一次本地时间。 */
export function computeNextRun(schedule: AutomationSchedule, from = new Date()): Date {
  if (schedule.kind === "event") {
    return new Date(from.getTime() + 24 * 60 * 60 * 1000);
  }
  if (schedule.kind === "once") {
    const at = new Date(schedule.at);
    return Number.isNaN(at.getTime()) ? new Date(from.getTime() + 24 * 60 * 60 * 1000) : at;
  }
  const time = parseTime(schedule.time);
  if (!time) return new Date(from.getTime() + 24 * 60 * 60 * 1000);

  const base = new Date(from);
  base.setSeconds(0, 0);
  const candidate = new Date(base);
  candidate.setHours(time.hour, time.minute, 0, 0);

  if (schedule.kind === "daily") {
    if (candidate.getTime() <= from.getTime()) candidate.setDate(candidate.getDate() + 1);
    return candidate;
  }

  if (schedule.kind === "monthly") {
    candidate.setDate(schedule.day);
    if (candidate.getTime() <= from.getTime()) {
      candidate.setMonth(candidate.getMonth() + 1, schedule.day);
    }
    return candidate;
  }

  const weekday = schedule.weekday;
  const current = candidate.getDay() === 0 ? 7 : candidate.getDay();
  let offset = (weekday - current + 7) % 7;
  if (offset === 0 && candidate.getTime() <= from.getTime()) offset = 7;
  candidate.setDate(candidate.getDate() + offset);
  return candidate;
}

export function scheduleLabel(schedule: AutomationSchedule): string {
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
  const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  return `每${weekdays[(schedule.weekday - 1 + 7) % 7]} ${schedule.time}`;
}

export function listAutomations(): AutomationTask[] {
  return cache.tasks.map((task) => ({ ...task, schedule: { ...task.schedule } }));
}

export function getAutomation(id: string): AutomationTask | null {
  const task = cache.tasks.find((item) => item.id === id);
  return task ? { ...task, schedule: { ...task.schedule } } : null;
}

export function createAutomation(input: {
  name: string;
  prompt: string;
  schedule: AutomationSchedule;
  enabled?: boolean;
  retry?: Partial<AutomationRetryPolicy>;
}): AutomationTask {
  const now = new Date();
  const task: AutomationTask = {
    id: `auto-${randomUUID().slice(0, 8)}`,
    name: input.name,
    prompt: input.prompt,
    schedule: input.schedule,
    enabled: input.enabled !== false,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    retry: normalizeRetryPolicy(input.retry),
    runs: [],
    nextRunAt:
      input.schedule.kind === "event"
        ? undefined
        : computeNextRun(input.schedule, now).toISOString(),
  };
  cache.tasks.unshift(task);
  persist();
  return { ...task, schedule: { ...task.schedule } };
}

export function updateAutomation(
  id: string,
  patch: Partial<
    Pick<AutomationTask, "name" | "prompt" | "schedule" | "enabled"> & {
      retry: AutomationRetryPolicy;
    }
  >
): AutomationTask | null {
  const task = cache.tasks.find((item) => item.id === id);
  if (!task) return null;
  const now = new Date();
  Object.assign(task, patch, { updatedAt: now.toISOString() });
  if (patch.retry) task.retry = normalizeRetryPolicy(patch.retry);
  if (patch.schedule) {
    task.retryAt = undefined;
    task.retryAttempt = undefined;
    task.nextRunAt =
      task.schedule.kind === "event"
        ? undefined
        : computeNextRun(task.schedule, now).toISOString();
  } else if (patch.enabled === true) {
    task.retryAt = undefined;
    task.retryAttempt = undefined;
    task.nextRunAt =
      task.schedule.kind === "event"
        ? undefined
        : computeNextRun(task.schedule, now).toISOString();
  }
  persist();
  return { ...task, schedule: { ...task.schedule } };
}

export function deleteAutomation(id: string): boolean {
  const before = cache.tasks.length;
  cache.tasks = cache.tasks.filter((task) => task.id !== id);
  if (cache.tasks.length === before) return false;
  persist();
  return true;
}

export function advanceSchedule(id: string): void {
  const task = cache.tasks.find((item) => item.id === id);
  if (!task) return;
  if (task.schedule.kind === "once") {
    task.enabled = false;
    delete task.nextRunAt;
    persist();
    return;
  }
  if (task.schedule.kind === "event") {
    delete task.nextRunAt;
    persist();
    return;
  }
  task.nextRunAt = computeNextRun(task.schedule, new Date(Date.now() + 30_000)).toISOString();
  persist();
}

export function recordAutomationRun(
  id: string,
  result: {
    status: AutomationRunStatus;
    summary: string;
    threadId?: string;
    ranAt?: string;
    startedAt?: string;
    attempt?: number;
    skipped?: AutomationSkippedStep[];
  }
): AutomationTask | null {
  const task = cache.tasks.find((item) => item.id === id);
  if (!task) return null;
  const now = new Date();
  const attempt = Math.max(0, Math.floor(result.attempt ?? 0));
  const finishedAt = result.ranAt ?? now.toISOString();
  const startedAt = result.startedAt ?? finishedAt;
  const run: AutomationRunRecord = {
    id: `run-${randomUUID().slice(0, 8)}`,
    startedAt,
    finishedAt,
    status: result.status,
    summary: result.summary.slice(0, 8000),
    threadId: result.threadId,
    attempt,
    ...(result.skipped?.length ? { skipped: result.skipped.slice(0, 20) } : {}),
  };
  task.runs = [run, ...(task.runs ?? [])].slice(0, 20);
  task.lastStatus = result.status;
  task.lastSummary = result.summary.slice(0, 4000);
  task.lastRunAt = finishedAt;
  task.lastThreadId = result.threadId;
  if (result.skipped?.length) task.lastSkipped = result.skipped.slice(0, 20);
  else delete task.lastSkipped;

  const retry = normalizeRetryPolicy(task.retry);
  const canRetry =
    result.status === "error" &&
    retry.enabled &&
    task.schedule.kind !== "once" &&
    attempt < retry.maxAttempts;

  if (canRetry) {
    const next = new Date(now.getTime() + retry.delayMinutes * 60_000);
    task.retryAttempt = attempt + 1;
    task.retryAt = next.toISOString();
  } else {
    delete task.retryAt;
    delete task.retryAttempt;
    if (task.schedule.kind === "once") {
      task.enabled = false;
      delete task.nextRunAt;
    } else if (task.schedule.kind === "event") {
      delete task.nextRunAt;
    } else {
      task.nextRunAt = computeNextRun(task.schedule, now).toISOString();
    }
  }
  task.updatedAt = now.toISOString();
  persist();
  return { ...task, schedule: { ...task.schedule } };
}

/** 服务启动时把过去/缺失的下次时间推到未来，避免一次性补跑所有错过任务。 */
export function rebaseSchedules(): void {
  const now = new Date();
  for (const task of cache.tasks) {
    if (task.schedule.kind === "event") {
      delete task.nextRunAt;
      continue;
    }
    if (task.schedule.kind === "once") {
      const at = new Date(task.schedule.at);
      if (Number.isNaN(at.getTime()) || at.getTime() <= now.getTime()) {
        task.enabled = false;
        delete task.nextRunAt;
      }
      continue;
    }
    const next = task.nextRunAt ? new Date(task.nextRunAt) : null;
    if (!next || Number.isNaN(next.getTime()) || next.getTime() <= now.getTime()) {
      task.nextRunAt = computeNextRun(task.schedule, now).toISOString();
    }
  }
  persist();
}
