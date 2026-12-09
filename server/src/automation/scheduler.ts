import { statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import {
  advanceSchedule,
  getAutomation,
  listAutomations,
  rebaseSchedules,
} from "../persistence/automationStore";
import { runAutomationTask, type AutomationRunResult } from "./runner";

const running = new Set<string>();
let timer: NodeJS.Timeout | null = null;

interface FileSnapshot {
  exists: boolean;
  mtimeMs: number;
  size: number;
  directory: boolean;
}

interface FileWatcher {
  path: string;
  snapshot: FileSnapshot;
}

const watchers = new Map<string, FileWatcher>();

function expandHome(raw: string): string {
  const value = raw.trim();
  if (value === "~") return homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) return resolve(homedir(), value.slice(2));
  return resolve(value);
}

function snapshot(path: string): FileSnapshot {
  try {
    const stat = statSync(path);
    return {
      exists: true,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      directory: stat.isDirectory(),
    };
  } catch {
    return { exists: false, mtimeMs: 0, size: 0, directory: false };
  }
}

async function checkFileChanges(): Promise<void> {
  const tasks = listAutomations().filter(
    (task) => task.enabled && task.schedule.kind === "event" && task.schedule.event === "file_change"
  );

  const active = new Set<string>();
  for (const task of tasks) {
    if (task.schedule.kind !== "event" || task.schedule.event !== "file_change") continue;
    active.add(task.id);
    const path = expandHome(task.schedule.path);
    const current = snapshot(path);
    const previous = watchers.get(task.id);
    watchers.set(task.id, { path, snapshot: current });
    // 第一次只建立基线，避免把“任务刚创建”误判成文件变化。
    if (!previous || previous.path !== path) continue;
    const changed =
      previous.snapshot.exists !== current.exists ||
      (current.exists &&
        (previous.snapshot.mtimeMs !== current.mtimeMs || previous.snapshot.size !== current.size));
    if (!changed) continue;
    console.log(`[oaix] file change detected for ${task.id}: ${path}`);
    await execute(task.id);
  }

  for (const id of watchers.keys()) {
    if (!active.has(id)) watchers.delete(id);
  }
}

export function isAutomationRunning(id: string): boolean {
  return running.has(id);
}

export function runningAutomationIds(): string[] {
  return [...running];
}

async function execute(id: string): Promise<AutomationRunResult | null> {
  if (running.has(id)) return null;
  const task = getAutomation(id);
  if (!task) return null;

  running.add(id);
  // 先推进下一次时间，避免模型耗时较长时被同一轮调度重复触发。
  advanceSchedule(id);
  const attempt = task.retryAttempt ?? 0;
  try {
    return await runAutomationTask(task, attempt);
  } finally {
    running.delete(id);
  }
}

export async function runAutomationNow(id: string): Promise<AutomationRunResult | null> {
  return execute(id);
}

export async function triggerStartupAutomations(): Promise<void> {
  const tasks = listAutomations().filter(
    (task) =>
      task.enabled &&
      task.schedule.kind === "event" &&
      task.schedule.event === "app_start" &&
      !running.has(task.id)
  );
  for (const task of tasks) {
    await execute(task.id);
  }
}

async function tick(): Promise<void> {
  await checkFileChanges();
  const now = Date.now();
  const due = listAutomations().filter((task) => {
    if (!task.enabled || running.has(task.id)) return false;
    if (task.retryAt) {
      const retry = new Date(task.retryAt).getTime();
      return Number.isFinite(retry) && retry <= now;
    }
    const next = task.nextRunAt ? new Date(task.nextRunAt).getTime() : 0;
    return Number.isFinite(next) && next <= now;
  });
  for (const task of due) {
    await execute(task.id);
  }
}

export function startAutomationScheduler(): void {
  if (timer) return;
  rebaseSchedules();
  void checkFileChanges();
  timer = setInterval(() => void tick(), 30_000);
  timer.unref();
  const startup = setTimeout(() => void triggerStartupAutomations(), 8_000);
  startup.unref();
  console.log("[oaix] automation scheduler started");
}

export function stopAutomationScheduler(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
