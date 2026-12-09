import React from "react";
import type { ToolCallPart as ToolCall } from "../../runtime/store";
import { formatBytes, formatDateTime } from "../../lib/format";
import Icon, { type IconName } from "../icons";

const TOOL_META: Record<string, { label: string; icon: IconName }> = {
  list_directory: { label: "查看文件夹", icon: "folder" },
  read_file: { label: "读取文件", icon: "file" },
  write_file: { label: "写入文件", icon: "file" },
  run_command: { label: "执行命令", icon: "terminal" },
  system_info: { label: "读取系统信息", icon: "panel" },
  oaix_save_skill: { label: "保存技能", icon: "spark" },
  fetch_webpage: { label: "抓取网页", icon: "network" },
  create_ppt: { label: "生成 PPT", icon: "presentation" },
  create_word: { label: "生成 Word", icon: "file" },
  analyze_excel: { label: "分析 Excel", icon: "grid" },
  process_pdf: { label: "处理 PDF", icon: "pdf" },
  create_web_prototype: { label: "生成网页原型", icon: "code" },
  media_info: { label: "读取媒体信息", icon: "info" },
  process_image: { label: "处理图片", icon: "image" },
  process_video: { label: "处理视频", icon: "record" },
  process_audio: { label: "处理音频", icon: "mic" },
  system_health: { label: "系统体检", icon: "panel" },
  record_screen: { label: "屏幕录制", icon: "record" },
  transcribe_recording: { label: "转写字幕", icon: "mic" },
  scan_junk: { label: "扫描电脑垃圾", icon: "search" },
  clean_junk: { label: "清理电脑垃圾", icon: "trash" },
  startup_items: { label: "查看启动项", icon: "power" },
  manage_startup: { label: "管理启动项", icon: "power" },
};

function text(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function argSummary(part: ToolCall): string {
  const args = part.args;
  if (!args || typeof args !== "object") return "无参数";
  const record = args as Record<string, unknown>;
  if (typeof record.command === "string") return record.command;
  if (typeof record.path === "string") return record.path;
  if (typeof record.query === "string") return record.query;
  const keys = Object.keys(record);
  return keys.length ? keys.map((key) => `${key}: ${text(record[key])}`).join(" · ") : "无参数";
}

function resultSummary(part: ToolCall): string {
  const result = part.result;
  if (!result || typeof result !== "object") return "";
  const record = result as Record<string, unknown>;
  if (record.error) return String(record.error);
  if (typeof record.totalMatched === "number") {
    return `${record.totalMatched} 个文件${record.truncated ? "（已截断）" : ""}`;
  }
  if (typeof record.count === "number") return `${record.count} 项`;
  if (typeof record.rows === "number" && typeof record.columns === "number") {
    return `${record.rows} 行 × ${record.columns} 列`;
  }
  if (typeof record.bytesRead === "number") return `读取 ${formatBytes(record.bytesRead)}`;
  if (typeof record.bytesWritten === "number") return `写入 ${formatBytes(record.bytesWritten)}`;
  if (typeof record.exitCode === "number") return `退出码 ${record.exitCode}`;
  if (typeof record.os === "string") return `${record.os} · ${record.arch ?? ""}`;
  if (typeof record.kind === "string" && typeof record.width === "number" && typeof record.height === "number") {
    return `${record.kind} · ${record.width}×${record.height}`;
  }
  if (typeof record.width === "number" && typeof record.height === "number") {
    return `${record.width}×${record.height}`;
  }
  if (typeof record.size === "string" && typeof record.beforeBytes === "number") {
    return `${record.size}`;
  }
  if (typeof record.durationSec === "number") {
    return `${record.durationSec} 秒${typeof record.width === "number" ? ` · ${record.width}×${record.height}` : ""}`;
  }
  if (typeof record.usedPercent === "number") return `磁盘已用 ${record.usedPercent}%`;
  if (typeof record.availablePercent === "number") return `内存可用 ${record.availablePercent}%`;
  if (Array.isArray(record.findings)) return `${record.findings.length} 项检查`;
  if (typeof record.content === "string") return `${record.content.length} 字符`;
  return "";
}

interface ResultFact {
  label: string;
  value: string;
}

function resultFacts(value: unknown): ResultFact[] {
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const facts: ResultFact[] = [];
  const push = (label: string, fact: unknown) => {
    if (typeof fact !== "string" && typeof fact !== "number") return;
    const text = String(fact).trim();
    if (text) facts.push({ label, value: text });
  };

  push("说明", record.message);
  push("工作区", record.root);
  push("路径", record.path);
  if (typeof record.sinceHours === "number") {
    facts.push({ label: "时间范围", value: `最近 ${record.sinceHours} 小时` });
  }
  if (typeof record.totalMatched === "number") {
    facts.push({
      label: "匹配文件",
      value: `${record.totalMatched} 个${record.truncated ? "（结果已截断）" : ""}`,
    });
  }
  push("来源", record.source);
  push("文件", record.file);
  push("工作表", record.sheet);
  if (typeof record.modifiedAt === "string" || typeof record.modifiedAt === "number") {
    const formatted = formatDateTime(record.modifiedAt);
    if (formatted) facts.push({ label: "修改时间", value: formatted });
  }
  if (typeof record.modified === "number") {
    const formatted = formatDateTime(record.modified);
    if (formatted) facts.push({ label: "修改时间", value: formatted });
  }
  if (typeof record.createdAt === "string" || typeof record.createdAt === "number") {
    const formatted = formatDateTime(record.createdAt);
    if (formatted) facts.push({ label: "创建时间", value: formatted });
  }
  if (typeof record.rows === "number" && typeof record.columns === "number") {
    facts.push({ label: "规模", value: `${record.rows} 行 × ${record.columns} 列` });
  }
  if (Array.isArray(record.headers)) {
    const headers = record.headers.filter((item): item is string => typeof item === "string");
    if (headers.length) facts.push({ label: "字段", value: headers.join("、") });
  }
  if (record.report && typeof record.report === "object") {
    const report = record.report as Record<string, unknown>;
    push("报告", report.path ?? report.file);
  }
  push("输出", record.output);
  if (typeof record.width === "number" && typeof record.height === "number") {
    facts.push({ label: "尺寸", value: `${record.width} × ${record.height}` });
  }
  if (typeof record.bytes === "number") facts.push({ label: "大小", value: formatBytes(record.bytes) });
  if (typeof record.bytesWritten === "number") {
    facts.push({ label: "写入", value: formatBytes(record.bytesWritten) });
  }
  if (typeof record.bytesRead === "number") {
    facts.push({ label: "读取", value: formatBytes(record.bytesRead) });
  }
  if (typeof record.totalBytes === "number") {
    facts.push({ label: "总大小", value: formatBytes(record.totalBytes) });
  }
  if (typeof record.reclaimableBytes === "number") {
    facts.push({ label: "可清理", value: formatBytes(record.reclaimableBytes) });
  }
  push("网址", record.url);
  push("标题", record.title);
  push("类型", record.kind);
  push("系统", record.os);
  push("架构", record.arch);
  push("处理器", record.cpu);
  push("内存", record.memory);
  if (typeof record.durationSec === "number") facts.push({ label: "时长", value: `${record.durationSec} 秒` });
  if (typeof record.count === "number") facts.push({ label: "数量", value: `${record.count} 项` });
  if (Array.isArray(record.findings)) {
    facts.push({ label: "检查项", value: `${record.findings.length} 项` });
  }
  if (typeof record.usedPercent === "number") {
    facts.push({ label: "磁盘使用", value: `${record.usedPercent}%` });
  }
  if (typeof record.availablePercent === "number") {
    facts.push({ label: "内存可用", value: `${record.availablePercent}%` });
  }
  return facts;
}

function textOutput(value: unknown): { label: string; text: string } | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const stdout = typeof record.stdout === "string" ? record.stdout.trim() : "";
  const stderr = typeof record.stderr === "string" ? record.stderr.trim() : "";
  if (stdout || stderr) {
    return {
      label: stderr && !stdout ? "错误输出" : "命令输出",
      text: [stdout, stderr].filter(Boolean).join("\n"),
    };
  }
  if (typeof record.content === "string" && record.content.trim()) {
    return { label: "内容", text: record.content };
  }
  return null;
}

function detailText(value: unknown, limit = 4000): string {
  const content = text(value);
  return content.length > limit ? `${content.slice(0, limit)}\n…（已截断）` : content;
}

const ERROR_CATEGORY: Record<string, string> = {
  desktop_unavailable: "环境限制",
  permission_denied: "权限不足",
  approval_missing: "审批缺失",
  not_found: "文件不存在",
  timeout: "执行超时",
  invalid_args: "参数不合法",
};

function errorCategory(code: string): string {
  return ERROR_CATEGORY[code] ?? "执行失败";
}

function errorInfo(value: unknown): { message: string; code: string } | null {
  if (typeof value === "string" && value.trim()) return { message: value.trim(), code: "" };
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const message = typeof record.error === "string" ? record.error.trim() : "";
  const code = typeof record.code === "string" ? record.code.trim() : "";
  if (message || code) return { message, code };
  if (record.ok === false) return { message: "操作没有成功完成，请查看运行状态后重试。", code: "" };
  return null;
}

export default function ToolCallPart({ part }: { part: ToolCall }) {
  const meta = TOOL_META[part.name] ?? { label: part.name, icon: "terminal" as IconName };
  const done = part.phase === "result";
  const failed = done && part.status === "error";
  const summary = done ? resultSummary(part) : "正在执行";
  const detail = done ? detailText(part.result) : detailText(part.args);
  const error = failed ? errorInfo(part.result) : null;
  const facts = done && !failed ? resultFacts(part.result) : [];
  const output = done && !failed ? textOutput(part.result) : null;

  return (
    <div className={`oaix-tool-card${failed ? " is-error" : ""}`} data-phase={part.phase}>
      <div className="oaix-tool-card-main">
        <span className={`oaix-tool-ico${failed ? " error" : ""}`}>
          <Icon name={meta.icon} size={21} />
        </span>
        <span className="oaix-tool-text">
          <b>{meta.label}</b>
          <span>
            {argSummary(part)}
            {summary && <em className={failed ? "is-error" : undefined}>{summary}</em>}
          </span>
        </span>
        <span className={`oaix-tool-state${done ? (failed ? " error" : " done") : " running"}`}>
          {done ? (
            <>
              <Icon name={failed ? "close" : "check"} size={14} />
              {failed ? "失败" : "完成"}
            </>
          ) : (
            <>
              <i />
              执行中
            </>
          )}
        </span>
      </div>

      {(part.phase === "result" || part.phase === "executing") && (
        <details className="oaix-tool-detail">
          <summary>查看详情</summary>
          {part.phase === "executing" && part.render ? (
            <part.render
              args={part.args}
              result={part.result}
              status={part.status}
              uiResult={part.uiResult}
              uiStatus={part.uiStatus}
              call={part.call}
            />
          ) : error ? (
            <div className="oaix-tool-error-detail">
              <div className="oaix-tool-error-head">
                <Icon name="warning" size={15} />
                <b>操作未完成</b>
                {error.code && <span title={error.code}>{errorCategory(error.code)}</span>}
              </div>
              {error.message && <p>{error.message}</p>}
            </div>
          ) : output ? (
            <div className="oaix-tool-output">
              <span className="oaix-tool-output-label">{output.label}</span>
              <pre>{detailText(output.text)}</pre>
            </div>
          ) : facts.length ? (
            <div className="oaix-tool-facts">
              {facts.map((fact, index) => (
                <div key={index} className="oaix-tool-fact">
                  <span>{fact.label}</span>
                  <b>{fact.value}</b>
                </div>
              ))}
              {detail.length > 0 && (
                <details className="oaix-tool-raw">
                  <summary>完整数据</summary>
                  <pre>{detail}</pre>
                </details>
              )}
            </div>
          ) : (
            <pre>{detail || "无返回内容"}</pre>
          )}
        </details>
      )}
    </div>
  );
}
