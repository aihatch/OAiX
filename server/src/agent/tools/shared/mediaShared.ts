import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveMediaBin, mediaBinError, type MediaBinPaths } from "./mediaBin";

const runFile = promisify(execFile);

export const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "m4v", "webm", "mkv", "avi", "mpg", "mpeg", "ts", "flv", "wmv"]);
export const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "aiff", "aif", "wma", "amr"]);
export const MEDIA_EXTENSIONS = new Set([...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS]);

export type MediaKind = "video" | "audio" | "image" | "other";

export function mediaKind(path: string): MediaKind {
  const ext = extname(path).slice(1).toLowerCase();
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  if (["jpg", "jpeg", "png", "webp", "heic", "tiff", "bmp", "gif"].includes(ext)) return "image";
  return "other";
}

export function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback;
}

export function numberValue(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function boolValue(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "yes", "on", "是"].includes(normalized)) return true;
    if (["false", "0", "no", "off", "否"].includes(normalized)) return false;
  }
  return fallback;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0 秒";
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const seconds = Math.floor(sec % 60);
  const ms = Math.round((sec - Math.floor(sec)) * 1000);
  const base = hours
    ? `${hours} 小时 ${minutes} 分 ${seconds} 秒`
    : minutes
      ? `${minutes} 分 ${seconds} 秒`
      : `${seconds} 秒${ms ? ` ${ms} 毫秒` : ""}`;
  return base;
}

export function mediaPaths(input: Record<string, unknown>): string[] {
  const raw = input.paths ?? input.files ?? input.inputs ?? input.sources;
  const values: string[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const value = text(item);
      if (value) values.push(value);
    }
  } else if (typeof raw === "string") {
    for (const line of raw.split(/\r?\n|\s*\|\s*/)) {
      const value = line.trim();
      if (value) values.push(value);
    }
  }
  if (!values.length) {
    const single = text(input.path ?? input.file ?? input.source ?? input.input);
    if (single) values.push(single);
  }
  return values;
}

export interface ProbeStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  sample_rate?: string;
  channels?: number;
  bit_rate?: string;
  r_frame_rate?: string;
  duration?: string;
  tags?: Record<string, string>;
}

export interface ProbeResult {
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  hasVideo: boolean;
  videoCodec: string;
  audioCodec: string;
  fps: number;
  bitrate: number;
  formatName: string;
  streams: ProbeStream[];
}

export interface MediaRuntime {
  bin: MediaBinPaths;
  ffmpeg: string;
  ffprobe: string;
}

/** 统一入口：没有内置引擎时返回结构化错误，不再提示 brew install。 */
export function mediaRuntime(): MediaRuntime | { error: string; code: string; hint: string } {
  const bin = resolveMediaBin();
  if (!bin.ffmpeg || !bin.ffprobe) return mediaBinError();
  return { bin, ffmpeg: bin.ffmpeg, ffprobe: bin.ffprobe };
}

export class MediaCommandError extends Error {
  detail: string;
  constructor(message: string, detail: string) {
    super(message);
    this.detail = detail;
  }
}

function commandDetail(err: unknown): string {
  const candidate = err as { stderr?: string; message?: string };
  const raw = String(candidate?.stderr || candidate?.message || err || "");
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.slice(-6).join("\n").slice(0, 600);
}

export async function execMedia(
  file: string,
  args: string[],
  options: { timeout?: number } = {}
): Promise<{ stdout: string; stderr: string }> {
  try {
    return await runFile(file, args, {
      timeout: options.timeout ?? 600_000,
      maxBuffer: 12 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (err) {
    throw new MediaCommandError("音视频处理失败", commandDetail(err));
  }
}

export async function runFfmpeg(
  runtime: MediaRuntime,
  args: string[],
  options: { timeout?: number } = {}
): Promise<{ stdout: string; stderr: string }> {
  return execMedia(runtime.ffmpeg, ["-hide_banner", "-y", ...args], options);
}

export async function probeMedia(runtime: MediaRuntime, abs: string): Promise<ProbeResult> {
  const { stdout } = await execMedia(
    runtime.ffprobe,
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", abs],
    { timeout: 30_000 }
  );
  let parsed: {
    format?: { duration?: string; bit_rate?: string; format_name?: string };
    streams?: ProbeStream[];
  };
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new MediaCommandError("无法读取媒体信息", stdout.slice(0, 300));
  }
  const streams = parsed.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  const audio = streams.find((stream) => stream.codec_type === "audio");
  return {
    duration: Number(parsed.format?.duration ?? video?.duration ?? audio?.duration ?? 0) || 0,
    width: Number(video?.width ?? 0) || 0,
    height: Number(video?.height ?? 0) || 0,
    hasAudio: Boolean(audio),
    hasVideo: Boolean(video),
    videoCodec: text(video?.codec_name, "无"),
    audioCodec: text(audio?.codec_name, "无"),
    fps: parseFps((video as ProbeStream & { r_frame_rate?: string })?.r_frame_rate),
    bitrate: Number(parsed.format?.bit_rate ?? 0) || 0,
    formatName: text(parsed.format?.format_name, "未知"),
    streams,
  };
}

function parseFps(rate?: string): number {
  if (!rate) return 0;
  const [a, b] = rate.split("/").map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return 0;
  return Number((a / b).toFixed(2));
}

export function parseTime(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    if (trimmed.includes(":")) {
      const parts = trimmed.split(":").map(Number);
      if (parts.some((part) => !Number.isFinite(part))) return fallback;
      return parts.reduce((acc, part) => acc * 60 + part, 0);
    }
    const parsed = Number(trimmed.replace(/s$/i, ""));
    return Number.isFinite(parsed) ? Math.max(0, parsed) : fallback;
  }
  return fallback;
}

export function srtTime(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const ms = Math.round((clamped - Math.floor(clamped)) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

export function escapeFilterPath(abs: string): string {
  return abs
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'")
    .replace(/,/g, "\\,")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

/** 临时目录统一放在系统 tmp，处理完由调用方清理。 */
export async function makeTempDir(prefix = "oaix-media-"): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

export async function cleanTempDir(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true });
  } catch {
    /* 清理失败不影响产物 */
  }
}

export function atempoChain(speed: number): string {
  let remaining = speed;
  const filters: string[] = [];
  while (remaining > 2) {
    filters.push("atempo=2");
    remaining /= 2;
  }
  while (remaining < 0.5) {
    filters.push("atempo=0.5");
    remaining /= 0.5;
  }
  filters.push(`atempo=${Number(remaining.toFixed(4))}`);
  return filters.join(",");
}

export function even(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2);
}

export function safeFormat(value: unknown, allowed: Set<string>, fallback: string): string {
  const normalized = text(value).toLowerCase().replace(/^\./, "");
  return allowed.has(normalized) ? normalized : fallback;
}
