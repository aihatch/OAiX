import { invokeCapability, DesktopUnavailableError } from "../../desktop/capability";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import type { AgentTool } from "./types";

async function runCapability(
  capability: string,
  risk: "R0" | "R1" | "R2" | "R3" | "R4",
  params: Record<string, unknown>
): Promise<any> {
  try {
    return await invokeCapability(capability, params, risk);
  } catch (err) {
    if (err instanceof DesktopUnavailableError) {
      return { error: err.message, code: "desktop_unavailable" };
    }
    return {
      error: err instanceof Error ? err.message : "本机能力执行失败",
      code: "capability_failed",
    };
  }
}

function resolveWorkspacePath(path: string): string {
  if (path.startsWith("~") || path.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(path)) return path;
  return `~/OAiX-Workspace/${path}`;
}

function formatSizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function formatTimeLabel(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "未知";
  const date = new Date(seconds * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

/**
 * 桌面本机工具（M1）：读取类 R0，项目文件写入 R2，命令执行 R3。
 * 审批由 LangGraph approval 节点完成；这里只负责执行已批准的调用。
 */
export const desktopTools: AgentTool[] = [
  {
    name: "scan_workspace",
    description:
      "扫描 OAiX 工作区（默认 ~/OAiX-Workspace）最近修改的文件，按顶层目录分组返回路径、大小和修改时间。生成工作摘要、日报或查看最近产物时优先使用；只读，最多三层，跳过隐藏目录和 node_modules。大小已格式化为 sizeLabel，时间已格式化为 modifiedAt；表格直接使用这两个字段，不要换算原始字节或输出 Unix 时间戳。",
    risk: "R0",
    permissionTool: "fs.list",
    permissionTitle: "扫描工作区文件",
    permissionDetail: (input) => `扫描工作区最近 ${String(input.sinceHours ?? 24)} 小时的文件`,
    parameters: {
      type: "object",
      properties: {
        sinceHours: {
          type: "number",
          description: "只看最近多少小时内修改的文件，默认 24，范围 1–720",
        },
        limit: {
          type: "number",
          description: "最多返回多少个文件，默认 120，范围 1–300",
        },
      },
      required: [],
    },
    run: async (input) => {
      const sinceHours = Math.max(1, Math.min(720, Number(input?.sinceHours ?? 24)));
      const limit = Math.max(1, Math.min(300, Number(input?.limit ?? 120)));
      const since = Math.floor(Date.now() / 1000) - sinceHours * 3600;
      const root = resolveWorkspacePath("");
      const fsRoot = root.startsWith("~/") ? join(homedir(), root.slice(2)) : root;
      const skip = new Set([".oaix", "node_modules", ".git", "Library"]);
      const files: Array<{ path: string; size: number; modified: number }> = [];
      let scannedDirs = 0;
      let truncated = false;

      const walk = async (dir: string, depth: number): Promise<void> => {
        if (files.length >= limit * 3 || scannedDirs >= 120) {
          truncated = true;
          return;
        }
        scannedDirs += 1;
        const result = await runCapability("fs.list", "R0", { path: dir });
        if (!result || result.error || !Array.isArray(result.entries)) return;
        for (const entry of result.entries) {
          const name = String(entry?.name ?? "");
          const entryPath = String(entry?.path ?? "");
          if (!name || !entryPath) continue;
          if (entry?.kind === "dir") {
            if (depth < 3 && !skip.has(name) && !name.startsWith(".")) {
              await walk(entryPath, depth + 1);
            }
            continue;
          }
          if (entry?.kind !== "file") continue;
          const modified = Number(entry?.modified ?? 0);
          if (modified && modified < since) continue;
          files.push({ path: entryPath, size: Number(entry?.size ?? 0), modified });
          if (files.length >= limit * 3) {
            truncated = true;
            return;
          }
        }
      };

      await walk(root, 0);
      files.sort((a, b) => b.modified - a.modified);
      const groups: Record<string, Array<{ path: string; sizeLabel: string; modifiedAt: string }>> = {};
      const rows: Array<{ path: string; sizeLabel: string; modifiedAt: string }> = [];
      for (const file of files.slice(0, limit)) {
        const displayRoot = "~/OAiX-Workspace";
        const rel = file.path.startsWith(`${displayRoot}/`)
          ? file.path.slice(displayRoot.length + 1)
          : isAbsolute(file.path)
            ? relative(fsRoot, file.path) || file.path
            : relative(root, file.path) || file.path;
        const top = rel.split(/[/\\]/)[0] || "根目录";
        const bytes = Number(file.size ?? 0);
        const sizeLabel = formatSizeLabel(bytes);
        const modifiedAt = formatTimeLabel(file.modified);
        const row = { path: `~/OAiX-Workspace/${rel}`, sizeLabel, modifiedAt };
        (groups[top] ??= []).push(row);
        rows.push(row);
      }
      return {
        root: "~/OAiX-Workspace",
        sinceHours,
        scannedDirs,
        totalMatched: files.length,
        truncated,
        groups,
        table: {
          columns: ["路径", "大小", "修改时间"],
          rows,
        },
      };
    },
  },
  {
    name: "list_directory",
    description:
      "列出本机某个文件夹下的文件与子目录（只读）。用于用户要求查看桌面、下载、项目目录等内容时。",
    risk: "R0",
    permissionTool: "fs.list",
    permissionTitle: "查看文件夹内容",
    permissionDetail: (input) => `读取目录：${String(input.path ?? "")}`,
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "绝对路径，支持 ~ 开头，例如 ~/Desktop 或 /Users/name/project",
        },
      },
      required: ["path"],
    },
    run: async (input) => {
      const path = String(input?.path ?? "").trim();
      if (!path) return { error: "缺少 path", code: "bad_request" };
      const result = await runCapability("fs.list", "R0", { path: resolveWorkspacePath(path) });
      if (!result || result.error || !Array.isArray(result.entries)) return result;
      return {
        ...result,
        entries: result.entries.map((entry: Record<string, unknown>) => ({
          ...entry,
          sizeLabel: formatSizeLabel(Number(entry.size ?? 0)),
          modifiedAt: formatTimeLabel(Number(entry.modified ?? 0)),
        })),
      };
    },
  },
  {
    name: "read_file",
    description:
      "读取本机一个文本文件的内容（只读，默认最多 256KB）。适合读取代码、配置、日志、Markdown、JSON 等。",
    risk: "R0",
    permissionTool: "fs.read",
    permissionTitle: "读取文件内容",
    permissionDetail: (input) => `读取文件：${String(input.path ?? "")}`,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "文件的绝对路径，支持 ~ 开头" },
        maxBytes: {
          type: "number",
          description: "最多读取的字节数，默认 262144，上限 1048576",
        },
      },
      required: ["path"],
    },
    run: async (input) => {
      const path = String(input?.path ?? "").trim();
      if (!path) return { error: "缺少 path", code: "bad_request" };
      const maxBytes = Math.max(1024, Math.min(1_048_576, Number(input?.maxBytes ?? 262_144)));
      return runCapability("fs.read", "R0", { path: resolveWorkspacePath(path), maxBytes });
    },
  },
  {
    name: "system_info",
    description:
      "读取当前电脑的基础信息：系统、架构、用户名、主目录、CPU 核数、当前目录。只读，不修改任何设置。",
    risk: "R0",
    permissionTool: "system.info",
    permissionTitle: "读取系统信息",
    permissionDetail: () => "读取操作系统、架构与基础硬件信息，不修改任何设置",
    parameters: { type: "object", properties: {} },
    run: async () => runCapability("system.info", "R0", {}),
  },
  {
    name: "write_file",
    description:
      "把一段文本写入项目文件。支持 ~/OAiX-Workspace 内的相对路径，也支持用户主目录内的绝对路径或 ~/ 路径，例如 ~/Desktop/snake/index.html、~/test/src/main.py。覆盖已有文件前会自动备份到工作区历史记录；系统目录、~/.ssh、~/Library 等敏感目录会被拒绝。",
    risk: "R2",
    permissionTool: "fs.write",
    permissionTitle: "写入项目文件",
    permissionDetail: (input) => `写入文件：${String(input.path ?? "")}`,
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "项目文件的绝对路径或 ~/ 路径；相对路径默认相对于 ~/OAiX-Workspace",
        },
        content: { type: "string", description: "要写入的完整 UTF-8 文本，最多 1MB" },
      },
      required: ["path", "content"],
    },
    run: async (input) => {
      const path = String(input?.path ?? "").trim();
      const content = String(input?.content ?? "");
      if (!path) return { error: "缺少 path", code: "bad_request" };
      return runCapability("fs.write", "R2", { path, content });
    },
  },
  {
    name: "write_files",
    description:
      "一次写入多个项目文件，适合新建项目骨架或批量修改。支持用户主目录内的绝对路径与 ~/ 路径，每个文件覆盖前都会备份；比逐个调用 write_file 少占上下文、少一次审批。单个文件最多 1MB，一次最多 20 个文件、合计 4MB。",
    risk: "R2",
    permissionTool: "fs.write",
    permissionTitle: "批量写入项目文件",
    permissionDetail: (input) => {
      const files = Array.isArray(input?.files) ? input.files : [];
      const paths = files.map((item) => String((item as { path?: unknown })?.path ?? "")).filter(Boolean);
      return `写入 ${paths.length} 个文件：${paths.slice(0, 8).join("、")}${paths.length > 8 ? "…" : ""}`;
    },
    parameters: {
      type: "object",
      properties: {
        files: {
          type: "array",
          description: "要写入的文件列表",
          items: {
            type: "object",
            properties: {
              path: { type: "string", description: "绝对路径或 ~/ 路径" },
              content: { type: "string", description: "完整 UTF-8 文本，最多 1MB" },
            },
            required: ["path", "content"],
          },
        },
      },
      required: ["files"],
    },
    run: async (input) => {
      const files = Array.isArray(input?.files) ? input.files : [];
      if (!files.length) return { error: "缺少 files", code: "bad_request" };
      if (files.length > 20) return { error: "一次最多写入 20 个文件", code: "too_many_files" };
      const normalized = files.map((item) => ({
        path: String((item as { path?: unknown })?.path ?? "").trim(),
        content: String((item as { content?: unknown })?.content ?? ""),
      }));
      const missing = normalized.find((item) => !item.path);
      if (missing) return { error: "文件缺少 path", code: "bad_request" };
      const total = normalized.reduce((sum, item) => sum + Buffer.byteLength(item.content, "utf8"), 0);
      if (total > 4 * 1024 * 1024) return { error: "批量写入合计不能超过 4MB", code: "too_large" };
      const results: Array<Record<string, unknown>> = [];
      for (const file of normalized) {
        const result = await runCapability("fs.write", "R2", file);
        results.push({ path: file.path, ...(result ?? {}) });
        if (result?.error) {
          return { ok: false, error: result.error, code: result.code ?? "write_failed", files: results };
        }
      }
      return { ok: true, count: normalized.length, files: results };
    },
  },
  {
    name: "run_command",
    description:
      "在本机执行一条 shell 命令并返回输出（风险 R3，默认需要用户确认）。适合查看进程、版本、git 状态等；不要用于删除或系统级危险操作。",
    risk: "R3",
    permissionTool: "shell.exec",
    permissionTitle: "执行本机命令",
    permissionDetail: (input) => String(input.command ?? ""),
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "要执行的命令，例如 git status --short" },
        cwd: { type: "string", description: "工作目录，默认用户主目录，支持 ~ 开头" },
      },
      required: ["command"],
    },
    run: async (input) => {
      const command = String(input?.command ?? "").trim();
      if (!command) return { error: "缺少 command", code: "bad_request" };
      const cwd = String(input?.cwd ?? "").trim();
      return runCapability("shell.exec", "R3", cwd ? { command, cwd } : { command });
    },
  },
];
