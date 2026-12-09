import React, { useMemo, useState } from "react";
import type { ChatMessage, ToolCallPart } from "../runtime/store";
import { downloadWorkspaceFile } from "../config/workspace";
import Icon from "./icons";

const TOOL_LABEL: Record<string, string> = {
  list_directory: "查看文件夹",
  read_file: "读取文件",
  write_file: "写入文件",
  run_command: "执行命令",
  system_info: "读取系统信息",
  create_ppt: "生成 PPT",
  create_word: "生成 Word",
  analyze_excel: "分析 Excel",
  process_pdf: "处理 PDF",
  create_web_prototype: "生成网页原型",
  process_image: "处理图片",
  process_video: "处理视频",
  process_audio: "处理音频",
  record_screen: "屏幕录制",
  transcribe_recording: "转写字幕",
};

/** 只有这些工具的结果才视为“产物”；read_file 等只读工具不进入产物区 */
const ARTIFACT_TOOLS = new Set([
  "write_file",
  "create_ppt",
  "create_word",
  "analyze_excel",
  "process_pdf",
  "create_web_prototype",
  "process_image",
  "process_video",
  "process_audio",
  "record_screen",
  "transcribe_recording",
]);

interface Artifact {
  id: string;
  name: string;
  path: string;
  file?: string;
  workspace?: string;
  tool: string;
}

function label(name: string): string {
  return TOOL_LABEL[name] ?? name;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function basename(path: string): string {
  return path.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? path;
}

function collectFromValue(
  value: unknown,
  call: ToolCallPart,
  key: string,
  output: Artifact[]
): void {
  if (!isRecord(value)) return;

  if (typeof value.path === "string" && value.path.trim()) {
    const file = typeof value.file === "string" ? value.file : undefined;
    const workspace = typeof value.workspace === "string" ? value.workspace : undefined;
    output.push({
      id: `${call.id}-${key}`,
      name: basename(file ?? value.path),
      path: value.path,
      file,
      workspace,
      tool: call.name,
    });
  }

  for (const nested of ["report", "srt", "transcript"]) {
    if (value[nested]) collectFromValue(value[nested], call, `${key}-${nested}`, output);
  }
  if (Array.isArray(value.outputs)) {
    value.outputs.forEach((item, index) =>
      collectFromValue(item, call, `${key}-output-${index}`, output)
    );
  }
}

function relativeFile(artifact: Artifact): string | undefined {
  if (artifact.file) return artifact.file;
  if (!artifact.workspace) return undefined;
  const normalized = artifact.path.replace(/\\/g, "/");
  const root = artifact.workspace.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalized.startsWith(`${root}/`)) return normalized.slice(root.length + 1);
  return undefined;
}

export default function TaskPanel({
  messages,
  pending,
  onClose,
}: {
  messages: ChatMessage[];
  pending: number;
  onClose: () => void;
}) {
  const [downloadBusy, setDownloadBusy] = useState("");
  const [notice, setNotice] = useState("");

  const calls = useMemo(
    () =>
      messages.flatMap((message) =>
        message.parts.filter((part): part is ToolCallPart => part.type === "tool-call")
      ),
    [messages]
  );

  const artifacts = useMemo(() => {
    const list: Artifact[] = [];
    for (const call of calls) {
      if (call.phase !== "result" || call.status !== "success") continue;
      if (!ARTIFACT_TOOLS.has(call.name)) continue;
      collectFromValue(call.result, call, "result", list);
    }
    const seen = new Set<string>();
    return list.filter((item) => {
      const key = `${item.file ?? item.path}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [calls]);

  const download = async (artifact: Artifact) => {
    const file = relativeFile(artifact);
    if (!file) {
      setNotice("这个产物缺少工作区相对路径，暂时无法下载。");
      return;
    }
    setDownloadBusy(artifact.id);
    setNotice("");
    try {
      await downloadWorkspaceFile(file, artifact.name);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "下载失败");
    } finally {
      setDownloadBusy("");
    }
  };

  return (
    <aside className="oaix-task-panel">
      <div className="oaix-task-head">
        <span>
          <Icon name="panel" size={19} />
          任务进度
        </span>
        <button type="button" className="oaix-icon-btn tiny" onClick={onClose} aria-label="收起任务面板">
          <Icon name="chevron" size={16} />
        </button>
      </div>

      <div className="oaix-task-steps">
        {calls.map((call) => {
          const done = call.phase === "result";
          const failed = done && call.status === "error";
          return (
            <div key={call.id} className={`oaix-task-step${failed ? " is-error" : ""}`}>
              <span className={`oaix-step-mark${done ? (failed ? " error" : " done") : " running"}`}>
                {done ? <Icon name={failed ? "close" : "check"} size={13} /> : <span />}
              </span>
              <span className="oaix-step-label">{label(call.name)}</span>
            </div>
          );
        })}

        {pending > 0 && (
          <div className="oaix-task-step is-waiting">
            <span className="oaix-step-mark waiting" />
            <span className="oaix-step-label">等待确认</span>
          </div>
        )}

        {calls.length === 0 && pending === 0 && (
          <div className="oaix-task-empty">任务开始后，这里会显示每一步进度。</div>
        )}
      </div>

      <div className="oaix-task-divider" />

      <div className="oaix-task-section-title">
        <Icon name="folder" size={18} />
        产物
      </div>

      <div className="oaix-artifacts">
        {artifacts.map((artifact) => {
          const file = relativeFile(artifact);
          return (
            <div className="oaix-artifact" key={artifact.id}>
              <span className="oaix-artifact-icon">
                <Icon name="file" size={20} />
              </span>
              <div className="oaix-artifact-text">
                <b>{artifact.name}</b>
                <span>{artifact.path}</span>
              </div>
              <button
                type="button"
                className="oaix-artifact-action"
                title={file ? "下载产物" : "缺少工作区相对路径"}
                disabled={!file || downloadBusy === artifact.id}
                onClick={() => void download(artifact)}
              >
                {downloadBusy === artifact.id ? "下载中…" : "下载"}
              </button>
            </div>
          );
        })}
        {artifacts.length === 0 && <div className="oaix-task-empty">本次会话暂无可下载产物。</div>}
      </div>

      {notice && <div className="oaix-task-notice">{notice}</div>}

      <div className="oaix-task-foot">
        <Icon name="info" size={15} />
        本次会话 {calls.length} 个工具调用 · 全程可回溯
      </div>
    </aside>
  );
}
