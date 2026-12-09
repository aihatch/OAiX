import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { mediaStatus, mediaToolHint } from "../../../media/installer";

/**
 * 音视频能力走「按需安装」的 ffmpeg/ffprobe。查找顺序：
 * 1. 显式环境变量（调试或企业内替换）
 * 2. 应用内安装目录 data/tools/media/<platform>-<arch>（技能中心下载）
 * 3. 旧版本随包内置的 runtime/bin（升级上来的安装目录里可能还留着，直接复用）
 * 4. 系统常见路径（brew / Program Files / /usr/bin）
 */
function legacyRuntimeRoots(): string[] {
  const roots: string[] = [];
  const explicit = process.env.OAiX_RUNTIME_ROOT?.trim();
  if (explicit) roots.push(explicit);
  // 运行时 Node 位于 runtime 根目录：process.execPath === <runtime>/node
  roots.push(dirname(process.execPath));
  if (process.platform === "darwin") {
    roots.push(join(homedir(), "Library", "Application Support", "OAiX", "runtime"));
  } else if (process.platform === "win32") {
    roots.push(join(process.env.APPDATA?.trim() || join(homedir(), "AppData", "Roaming"), "OAiX", "runtime"));
  } else {
    roots.push(join(process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share"), "OAiX", "runtime"));
  }
  return [...new Set(roots)];
}

export interface MediaBinPaths {
  ffmpeg: string;
  ffprobe: string;
  source: "env" | "app" | "legacy" | "system" | "missing";
}

let cached: MediaBinPaths | null = null;

function firstExecutable(candidates: string[]): string | null {
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      /* ignore */
    }
  }
  return null;
}

export function resolveMediaBin(): MediaBinPaths {
  if (cached) return cached;

  const status = mediaStatus();
  if (status.installed && status.paths) {
    const source = status.source === "env" ? "env" : status.source === "app" ? "app" : "system";
    cached = { ffmpeg: status.paths.ffmpeg, ffprobe: status.paths.ffprobe, source };
    return cached;
  }

  // 旧安装目录里可能还留着随包内置的引擎，避免用户升级后能力突然消失。
  const exe = process.platform === "win32" ? ".exe" : "";
  const legacyFfmpeg = firstExecutable(legacyRuntimeRoots().map((root) => join(root, "bin", `ffmpeg${exe}`)));
  const legacyFfprobe = firstExecutable(legacyRuntimeRoots().map((root) => join(root, "bin", `ffprobe${exe}`)));
  if (legacyFfmpeg && legacyFfprobe) {
    cached = { ffmpeg: legacyFfmpeg, ffprobe: legacyFfprobe, source: "legacy" };
    return cached;
  }

  cached = { ffmpeg: "", ffprobe: "", source: "missing" };
  return cached;
}

/** 安装完成后让下一次调用重新探测 */
export function resetMediaBinCache(): void {
  cached = null;
}

/** 统一给媒体工具用的缺失提示：引导到技能中心安装，不教用户敲命令。 */
export function mediaBinError(): { error: string; code: string; hint: string } {
  return mediaToolHint();
}