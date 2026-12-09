import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

/**
 * 音视频能力全部走随包内置的 ffmpeg/ffprobe。查找顺序：
 * 1. 显式环境变量（调试或企业内替换）
 * 2. 应用运行时目录 `bin/`（安装包首次启动时由 resources/runtime 复制过来）
 * 3. 系统常见路径（开发机兜底，发布包不依赖）
 */
function runtimeRoots(): string[] {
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
  source: "env" | "bundled" | "system" | "missing";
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
  const ffmpegEnv = process.env.FFMPEG_BIN?.trim();
  const ffprobeEnv = process.env.FFPROBE_BIN?.trim();
  if (ffmpegEnv && ffprobeEnv && existsSync(ffmpegEnv) && existsSync(ffprobeEnv)) {
    cached = { ffmpeg: ffmpegEnv, ffprobe: ffprobeEnv, source: "env" };
    return cached;
  }

  const exe = process.platform === "win32" ? ".exe" : "";
  const bundledFfmpeg = firstExecutable(runtimeRoots().map((root) => join(root, "bin", `ffmpeg${exe}`)));
  const bundledFfprobe = firstExecutable(runtimeRoots().map((root) => join(root, "bin", `ffprobe${exe}`)));
  if (bundledFfmpeg && bundledFfprobe) {
    cached = { ffmpeg: bundledFfmpeg, ffprobe: bundledFfprobe, source: "bundled" };
    return cached;
  }

  const systemFfmpeg =
    firstExecutable([
      "/opt/homebrew/bin/ffmpeg",
      "/usr/local/bin/ffmpeg",
      "/usr/bin/ffmpeg",
      "C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe",
    ]) ?? (ffmpegEnv && existsSync(ffmpegEnv) ? ffmpegEnv : null);
  const systemFfprobe =
    firstExecutable([
      "/opt/homebrew/bin/ffprobe",
      "/usr/local/bin/ffprobe",
      "/usr/bin/ffprobe",
      "C:\\Program Files\\ffmpeg\\bin\\ffprobe.exe",
    ]) ?? (ffprobeEnv && existsSync(ffprobeEnv) ? ffprobeEnv : null);
  if (systemFfmpeg && systemFfprobe) {
    cached = { ffmpeg: systemFfmpeg, ffprobe: systemFfprobe, source: "system" };
    return cached;
  }

  cached = { ffmpeg: "", ffprobe: "", source: "missing" };
  return cached;
}

export function mediaBinError(): { error: string; code: string; hint: string } {
  return {
    error: "内置音视频引擎不可用",
    code: "media_engine_missing",
    hint: "当前安装包缺少内置 ffmpeg。请重新安装最新版 OAiX；开发环境可执行 npm run fetch:media 后重启服务。",
  };
}
