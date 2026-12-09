import React, { useEffect, useMemo, useState } from "react";
import Icon from "./icons";
import MarkdownText from "./parts/MarkdownText";
import {
  createAutomation,
  deleteAutomation,
  fetchAutomations,
  nextRunText,
  runAutomation,
  scheduleText,
  updateAutomation,
  type AutomationRetryPolicy,
  type AutomationRunRecord,
  type AutomationSchedule,
  type AutomationTask,
} from "../config/automations";

interface AutomationCenterProps {
  onOpenThread?: (threadId: string) => void;
}

function plainExcerpt(text: string, max = 120): string {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, " 代码 ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#>*`|]/g, " ")
    .replace(/[-:]{3,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

interface Draft {
  id?: string;
  name: string;
  prompt: string;
  kind: "daily" | "weekly" | "monthly" | "once" | "event";
  eventKind: "app_start" | "file_change";
  filePath: string;
  time: string;
  weekday: number;
  monthDay: number;
  onceAt: string;
  enabled: boolean;
  retryEnabled: boolean;
  retryMax: number;
  retryDelay: number;
}

function defaultOnceAt(): string {
  const date = new Date(Date.now() + 60 * 60 * 1000);
  date.setSeconds(0, 0);
  date.setMinutes(Math.ceil(date.getMinutes() / 5) * 5);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const DEFAULT_DRAFT: Draft = {
  name: "每日工作摘要",
  prompt: [
    "/workspace 扫描 ~/OAiX-Workspace 最近 24 小时修改的文件。",
    "然后只输出下面这四段，标题必须原样保留；不要输出文件类型统计表，不要建议清理，不要提问：",
    "## 今日完成",
    "（按目录分组，逐条列出最近修改的文件和它可能完成的工作）",
    "## 待办",
    "（仍未完成或需要继续处理的事项；没有就写“暂无”）",
    "## 风险",
    "（重复文件、临时文件、可能误删或需要确认的内容；没有就写“暂无”）",
    "## 可直接执行的下一步",
    "（给出 1–3 条可以直接在 OAiX 里执行的操作，包含具体路径）",
    "没有新增文件时，在四段中明确说明“最近 24 小时没有新增或修改的文件”。只读，不修改或删除原文件。",
  ].join("\n"),
  kind: "daily",
  eventKind: "file_change",
  filePath: "",
  time: "18:00",
  weekday: 1,
  monthDay: 1,
  onceAt: "",
  enabled: true,
  retryEnabled: false,
  retryMax: 2,
  retryDelay: 5,
};

function scheduleFromDraft(draft: Draft): AutomationSchedule {
  if (draft.kind === "event") {
    return draft.eventKind === "file_change"
      ? { kind: "event", event: "file_change", path: draft.filePath.trim() }
      : { kind: "event", event: "app_start" };
  }
  if (draft.kind === "weekly") {
    return { kind: "weekly", time: draft.time, weekday: draft.weekday };
  }
  if (draft.kind === "monthly") {
    return { kind: "monthly", time: draft.time, day: draft.monthDay };
  }
  if (draft.kind === "once") {
    return { kind: "once", at: draft.onceAt };
  }
  return { kind: "daily", time: draft.time };
}

function draftFromTask(task: AutomationTask): Draft {
  const schedule = task.schedule;
  const timed = schedule.kind === "daily" || schedule.kind === "weekly" || schedule.kind === "monthly";
  return {
    id: task.id,
    name: task.name,
    prompt: task.prompt,
    kind: schedule.kind,
    eventKind: schedule.kind === "event" ? schedule.event : "file_change",
    filePath: schedule.kind === "event" && schedule.event === "file_change" ? schedule.path : "",
    time: timed ? schedule.time : "18:00",
    weekday: schedule.kind === "weekly" ? schedule.weekday : 1,
    monthDay: schedule.kind === "monthly" ? schedule.day : 1,
    onceAt: schedule.kind === "once" ? schedule.at : "",
    enabled: task.enabled,
    retryEnabled: task.retry?.enabled ?? false,
    retryMax: task.retry?.maxAttempts ?? 2,
    retryDelay: task.retry?.delayMinutes ?? 5,
  };
}

function relativeRun(value?: string): string {
  if (!value) return "尚未运行";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "尚未运行";
  const now = new Date();
  const elapsed = Math.max(0, Math.round((now.getTime() - date.getTime()) / 60_000));
  if (elapsed < 1) return "刚刚运行";
  if (elapsed < 60) return `${elapsed} 分钟前运行`;
  if (elapsed < 24 * 60) return `${Math.round(elapsed / 60)} 小时前运行`;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")} 运行`;
}

function runTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (number: number) => String(number).padStart(2, "0");
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const RUN_STATUS: Record<AutomationRunRecord["status"], string> = {
  success: "成功",
  partial: "部分完成",
  error: "失败",
};

function statusMeta(task: AutomationTask, running: boolean): { label: string; tone: string } {
  if (running) return { label: "执行中", tone: "running" };
  if (!task.enabled) {
    if (task.schedule.kind === "once" && task.lastStatus === "success") return { label: "已执行", tone: "ok" };
    return { label: "已暂停", tone: "muted" };
  }
  if (task.retryAt) return { label: "等待重试", tone: "warn" };
  if (task.lastStatus === "success") return { label: "最近成功", tone: "ok" };
  if (task.lastStatus === "partial") return { label: "部分跳过", tone: "warn" };
  if (task.lastStatus === "error") return { label: "最近失败", tone: "danger" };
  return { label: "等待首次运行", tone: "muted" };
}

export default function AutomationCenter({ onOpenThread }: AutomationCenterProps) {
  const [tasks, setTasks] = useState<AutomationTask[]>([]);
  const [runningIds, setRunningIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedRuns, setExpandedRuns] = useState<string | null>(null);

  const load = async () => {
    try {
      const data = await fetchAutomations();
      setTasks(data.tasks);
      setRunningIds(new Set(data.running));
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法读取自动化任务");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const sorted = useMemo(
    () =>
      [...tasks].sort((left, right) => {
        if (left.enabled !== right.enabled) return left.enabled ? -1 : 1;
        return (left.nextRunAt ?? "").localeCompare(right.nextRunAt ?? "");
      }),
    [tasks]
  );

  const openCreate = () => {
    setDraft({ ...DEFAULT_DRAFT, onceAt: defaultOnceAt() });
    setFormError("");
  };

  const openEdit = (task: AutomationTask) => {
    setDraft(draftFromTask(task));
    setFormError("");
  };

  const save = async () => {
    if (!draft) return;
    const name = draft.name.trim();
    const prompt = draft.prompt.trim();
    if (!name || !prompt) {
      setFormError("请填写任务名称和执行内容");
      return;
    }
    if (draft.kind === "once") {
      const at = new Date(draft.onceAt);
      if (!draft.onceAt || Number.isNaN(at.getTime()) || at.getTime() <= Date.now()) {
        setFormError("请选择未来的执行时间");
        return;
      }
    } else if (draft.kind === "event") {
      if (draft.eventKind === "file_change") {
        const path = draft.filePath.trim();
        const rooted = path.startsWith("/") || path.startsWith("~/") || /^[A-Za-z]:[\\/]/.test(path);
        if (!rooted) {
          setFormError("请填写绝对路径，例如 ~/OAiX-Workspace 或 /Users/name/report.md");
          return;
        }
      }
    } else if (!/^\d{2}:\d{2}$/.test(draft.time)) {
      setFormError("时间需为 HH:MM 格式");
      return;
    }
    if (
      draft.kind !== "once" &&
      draft.retryEnabled &&
      (!Number.isInteger(draft.retryMax) ||
        draft.retryMax < 1 ||
        draft.retryMax > 5 ||
        !Number.isInteger(draft.retryDelay) ||
        draft.retryDelay < 1 ||
        draft.retryDelay > 60)
    ) {
      setFormError("重试次数需为 1–5，间隔需为 1–60 分钟");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      const schedule = scheduleFromDraft(draft);
      const retry: AutomationRetryPolicy = {
        enabled: draft.kind !== "once" && draft.retryEnabled,
        maxAttempts: draft.retryMax,
        delayMinutes: draft.retryDelay,
      };
      if (draft.id) {
        const updated = await updateAutomation(draft.id, {
          name,
          prompt,
          schedule,
          enabled: draft.enabled,
          retry,
        });
        setTasks((current) => current.map((task) => (task.id === updated.id ? updated : task)));
      } else {
        const created = await createAutomation({
          name,
          prompt,
          schedule,
          enabled: draft.enabled,
          retry,
        });
        setTasks((current) => [created, ...current]);
      }
      setDraft(null);
      setNotice(draft.id ? "任务已更新" : "自动化任务已创建");
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (task: AutomationTask) => {
    setBusyId(task.id);
    try {
      const updated = await updateAutomation(task.id, { enabled: !task.enabled });
      setTasks((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setNotice(updated.enabled ? "任务已启用" : "任务已暂停");
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新任务失败");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (task: AutomationTask) => {
    if (!window.confirm(`删除自动化“${task.name}”？历史结果会话会保留。`)) return;
    setBusyId(task.id);
    try {
      await deleteAutomation(task.id);
      setTasks((current) => current.filter((item) => item.id !== task.id));
      setNotice("任务已删除");
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除任务失败");
    } finally {
      setBusyId(null);
    }
  };

  const runNow = async (task: AutomationTask) => {
    setBusyId(task.id);
    setRunningIds((current) => new Set(current).add(task.id));
    setNotice("正在执行，完成后会写入新的会话记录…");
    try {
      const result = await runAutomation(task.id);
      if (result.task) {
        setTasks((current) => current.map((item) => (item.id === task.id ? result.task! : item)));
      } else {
        await load();
      }
      setNotice(plainExcerpt(result.summary) || (result.ok ? "执行完成" : "执行失败"));
      if (!result.ok) setError(result.error ?? "执行失败");
    } catch (err) {
      setError(err instanceof Error ? err.message : "运行自动化失败");
    } finally {
      setRunningIds((current) => {
        const next = new Set(current);
        next.delete(task.id);
        return next;
      });
      setBusyId(null);
      await load();
    }
  };

  return (
    <div className="oaix-page oaix-automation-page">
      <div className="oaix-page-head">
        <div>
          <h1>自动化</h1>
          <p>按应用启动、文件变化、每天、每周、每月或单次时间执行指令；需保持 OAiX 运行，错过的时间不会补跑。后台无人值守时，需要人工确认的工具步骤不会执行，运行结果会逐条标出跳过原因。执行失败可按设置自动重试，每次运行都会保留记录。</p>
        </div>
        <div className="oaix-page-actions">
          <button type="button" className="oaix-settings-btn" onClick={() => void load()}>
            <Icon name="refresh" size={16} />
            刷新
          </button>
          <button type="button" className="oaix-settings-btn primary" onClick={openCreate}>
            <Icon name="plus" size={17} />
            新建自动化
          </button>
        </div>
      </div>

      {(error || notice) && (
        <div className={`oaix-automation-notice${error ? " is-error" : ""}`}>
          {error || notice}
        </div>
      )}

      {loading ? (
        <div className="oaix-page-placeholder">
          <span className="oaix-placeholder-icon">
            <Icon name="automation" size={38} />
          </span>
          <h2>正在读取任务…</h2>
        </div>
      ) : sorted.length === 0 ? (
        <div className="oaix-page-placeholder">
          <span className="oaix-placeholder-icon">
            <Icon name="automation" size={38} />
          </span>
          <h2>还没有自动化任务</h2>
          <p>创建一条按应用启动、文件变化、天、周、月或单次执行的指令，OAiX 到点后会在后台运行，并把结果写入会话记录。</p>
          <button type="button" className="oaix-settings-btn primary" onClick={openCreate}>
            <Icon name="plus" size={17} />
            创建第一条自动化
          </button>
        </div>
      ) : (
        <div className="oaix-automation-list">
          {sorted.map((task) => {
            const running = runningIds.has(task.id);
            const status = statusMeta(task, running);
            return (
              <div key={task.id} className={`oaix-automation-card${task.enabled ? "" : " is-paused"}`}>
                <div className="oaix-automation-card-head">
                  <div className="oaix-automation-title">
                    <span className="oaix-automation-icon">
                      <Icon name="automation" size={18} />
                    </span>
                    <div>
                      <b>{task.name}</b>
                      <span>{scheduleText(task.schedule)}</span>
                    </div>
                  </div>
                  <div className="oaix-automation-head-actions">
                    <span className={`oaix-automation-status is-${status.tone}`}>{status.label}</span>
                    <AutomationSwitch checked={task.enabled} disabled={busyId === task.id} onChange={() => void toggle(task)} />
                  </div>
                </div>

                <p className="oaix-automation-prompt">{plainExcerpt(task.prompt, 220)}</p>

                <div className="oaix-automation-meta">
                  <span>
                    <Icon name="clock" size={13} />
                    {task.schedule.kind === "event"
                      ? task.schedule.event === "file_change"
                        ? task.enabled
                          ? `监控 ${task.schedule.path}，文件变化后触发`
                          : "已暂停，不会监控文件变化"
                        : task.enabled
                          ? "启用后，下次启动 OAiX 时触发"
                          : "已暂停，不会在启动时运行"
                      : task.enabled
                        ? `下次 ${nextRunText(task.nextRunAt)}`
                        : "已暂停，不会自动运行"}
                  </span>
                  <span>{relativeRun(task.lastRunAt)}</span>
                  {task.retryAt && (
                    <span className="is-retry">
                      第 {task.retryAttempt} 次重试 · {nextRunText(task.retryAt)}
                    </span>
                  )}
                </div>

                {task.lastSummary && (
                  <div className={`oaix-automation-summary is-${task.lastStatus ?? "muted"}`}>
                    <span className="oaix-automation-summary-label">最近结果</span>
                    <MarkdownText text={task.lastSummary} />
                  </div>
                )}

                {task.lastSkipped && task.lastSkipped.length > 0 && (
                  <div className="oaix-automation-skipped">
                    <b>有 {task.lastSkipped.length} 个步骤因需要人工确认被跳过</b>
                    <p>后台无人值守时不会等待审批。以下工具没有执行，结果里保留跳过原因：</p>
                    <ul>
                      {task.lastSkipped.map((step, index) => (
                        <li key={`${step.name}-${index}`}>
                          <code>{step.name}</code>
                          <span>{step.reason}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {task.runs && task.runs.length > 0 && (
                  <div className="oaix-automation-runs">
                    <button
                      type="button"
                      className="oaix-automation-runs-toggle"
                      onClick={() => setExpandedRuns(expandedRuns === task.id ? null : task.id)}
                    >
                      <Icon name="chevron" size={13} />
                      执行记录 · {task.runs.length}
                    </button>
                    {expandedRuns === task.id && (
                      <div className="oaix-automation-run-list">
                        {task.runs.slice(0, 8).map((run) => (
                          <div key={run.id} className="oaix-automation-run-row">
                            <span className={`oaix-automation-run-status is-${run.status}`}>
                              {RUN_STATUS[run.status]}
                            </span>
                            <div>
                              <div className="oaix-automation-run-meta">
                                <span>{runTime(run.finishedAt)}</span>
                                <span>第 {run.attempt + 1} 次</span>
                              </div>
                              <div className="oaix-automation-run-summary">
                                <MarkdownText text={run.summary} />
                              </div>
                              {run.skipped && run.skipped.length > 0 && (
                                <div className="oaix-automation-run-skipped">
                                  跳过 {run.skipped.length} 步：
                                  {run.skipped.map((step, index) => (
                                    <div key={`${step.name}-${index}`}>
                                      <code>{step.name}</code>
                                      <span>{step.reason}</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                            {run.threadId && (
                              <button
                                type="button"
                                className="oaix-text-btn"
                                onClick={() => onOpenThread?.(run.threadId ?? "")}
                              >
                                查看
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="oaix-automation-actions">
                  <button
                    type="button"
                    className="oaix-text-btn"
                    disabled={running || busyId === task.id}
                    onClick={() => void runNow(task)}
                  >
                    <Icon name={running ? "pause" : "play"} size={14} />
                    {running ? "执行中" : "立即运行"}
                  </button>
                  {task.lastThreadId && (
                    <button
                      type="button"
                      className="oaix-text-btn"
                      onClick={() => onOpenThread?.(task.lastThreadId ?? "")}
                    >
                      查看结果
                    </button>
                  )}
                  <button type="button" className="oaix-text-btn" onClick={() => openEdit(task)}>
                    编辑
                  </button>
                  <button
                    type="button"
                    className="oaix-text-btn danger"
                    disabled={busyId === task.id}
                    onClick={() => void remove(task)}
                  >
                    <Icon name="trash" size={14} />
                    删除
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {draft && (
        <div className="oaix-drawer-mask" onClick={() => setDraft(null)}>
          <aside
            className="oaix-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={draft.id ? "编辑自动化" : "新建自动化"}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="oaix-drawer-head">
              <div>
                <h2>{draft.id ? "编辑自动化" : "新建自动化"}</h2>
                <p>到点、文件变化或应用启动后由本地引擎执行；需要确认的操作不会阻塞后台任务。</p>
              </div>
              <button type="button" aria-label="关闭" onClick={() => setDraft(null)}>
                <Icon name="close" size={17} />
              </button>
            </div>
            <div className="oaix-drawer-body">
              <div className="oaix-field">
                <span>任务名称</span>
                <input
                  value={draft.name}
                  maxLength={40}
                  placeholder="例如：每日工作摘要"
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </div>
              <div className="oaix-field">
                <span>执行内容</span>
                <textarea
                  value={draft.prompt}
                  rows={5}
                  maxLength={4000}
                  placeholder="写清楚希望 OAiX 在到点时做什么，例如读取哪些目录、输出什么结果。"
                  onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
                />
                <em className="oaix-field-counter">{draft.prompt.length}/4000</em>
              </div>
              <div className="oaix-field">
                <span>运行频率</span>
                <select
                  value={draft.kind}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      kind: event.target.value as Draft["kind"],
                    })
                  }
                >
                  <option value="daily">每天</option>
                  <option value="weekly">每周</option>
                  <option value="monthly">每月</option>
                  <option value="once">单次</option>
              <option value="event">事件触发</option>
                </select>
              </div>
              {draft.kind === "weekly" && (
                <div className="oaix-field">
                  <span>星期</span>
                  <select
                    value={draft.weekday}
                    onChange={(event) => setDraft({ ...draft, weekday: Number(event.target.value) })}
                  >
                    <option value={1}>周一</option>
                    <option value={2}>周二</option>
                    <option value={3}>周三</option>
                    <option value={4}>周四</option>
                    <option value={5}>周五</option>
                    <option value={6}>周六</option>
                    <option value={7}>周日</option>
                  </select>
                </div>
              )}
              {draft.kind === "monthly" && (
                <div className="oaix-field">
                  <span>每月日期</span>
                  <select
                    value={draft.monthDay}
                    onChange={(event) => setDraft({ ...draft, monthDay: Number(event.target.value) })}
                  >
                    {Array.from({ length: 28 }, (_, index) => index + 1).map((day) => (
                      <option key={day} value={day}>
                        {day} 日
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {draft.kind === "once" ? (
                <div className="oaix-field">
                  <span>执行时间</span>
                  <input
                    type="datetime-local"
                    value={draft.onceAt}
                    onChange={(event) => setDraft({ ...draft, onceAt: event.target.value })}
                  />
                  <em className="oaix-field-counter">只执行一次，运行后自动暂停</em>
                </div>
              ) : draft.kind === "event" ? (
                <>
                  <div className="oaix-field">
                    <span>触发事件</span>
                    <select
                      value={draft.eventKind}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          eventKind: event.target.value as Draft["eventKind"],
                        })
                      }
                    >
                      <option value="file_change">文件发生变化</option>
                      <option value="app_start">应用启动时</option>
                    </select>
                  </div>
                  {draft.eventKind === "file_change" ? (
                    <div className="oaix-field">
                      <span>监控路径</span>
                      <input
                        value={draft.filePath}
                        maxLength={500}
                        placeholder="~/OAiX-Workspace/report.md"
                        onChange={(event) => setDraft({ ...draft, filePath: event.target.value })}
                      />
                      <em className="oaix-field-counter">
                        支持文件或文件夹，绝对路径或 ~/ 开头；每 30 秒检查一次，创建任务时先建立基线。
                      </em>
                    </div>
                  ) : (
                    <div className="oaix-event-note">
                      <Icon name="automation" size={16} />
                      <div>
                        <b>应用启动时触发</b>
                        <span>OAiX 启动完成后执行一次；同一进程内不会重复触发。</span>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="oaix-field">
                  <span>执行时间（24 小时制）</span>
                  <input
                    type="time"
                    value={draft.time}
                    onChange={(event) => setDraft({ ...draft, time: event.target.value })}
                  />
                </div>
              )}
              <label className="oaix-automation-enable-row">
                <AutomationSwitch
                  checked={draft.enabled}
                  onChange={() => setDraft({ ...draft, enabled: !draft.enabled })}
                />
                <div>
                  <b>创建后立即启用</b>
                  <span>关闭后任务只保存配置，不会自动运行</span>
                </div>
              </label>
              {draft.kind !== "once" && (
                <div className="oaix-automation-retry-box">
                  <label className="oaix-automation-enable-row">
                    <AutomationSwitch
                      checked={draft.retryEnabled}
                      onChange={() => setDraft({ ...draft, retryEnabled: !draft.retryEnabled })}
                    />
                    <div>
                      <b>失败后自动重试</b>
                      <span>仅在执行失败时触发；成功、部分完成或已暂停不再重试。</span>
                    </div>
                  </label>
                  {draft.retryEnabled && (
                    <div className="oaix-automation-retry-grid">
                      <label>
                        <span>最多重试</span>
                        <select
                          value={draft.retryMax}
                          onChange={(event) =>
                            setDraft({ ...draft, retryMax: Number(event.target.value) })
                          }
                        >
                          {[1, 2, 3, 4, 5].map((count) => (
                            <option key={count} value={count}>
                              {count} 次
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        <span>重试间隔</span>
                        <div className="oaix-automation-retry-delay">
                          <input
                            type="number"
                            min={1}
                            max={60}
                            value={draft.retryDelay}
                            onChange={(event) =>
                              setDraft({ ...draft, retryDelay: Number(event.target.value) })
                            }
                          />
                          <em>分钟</em>
                        </div>
                      </label>
                    </div>
                  )}
                </div>
              )}
              {formError && <div className="oaix-drawer-error">{formError}</div>}
            </div>
            <div className="oaix-drawer-foot">
              <button type="button" className="oaix-settings-btn" onClick={() => setDraft(null)}>
                取消
              </button>
              <button type="button" className="oaix-settings-btn primary" disabled={saving} onClick={() => void save()}>
                {saving ? "保存中…" : draft.id ? "保存修改" : "创建任务"}
              </button>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}

function AutomationSwitch({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
}) {
  return (
    <label className="oaix-switch">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={onChange} />
      <span style={{ background: checked ? "var(--oaix-teal)" : "var(--oaix-line)" }}>
        <i
          className="oaix-switch-dot"
          style={{ transform: checked ? "translateX(17px)" : "none" }}
        />
      </span>
    </label>
  );
}
