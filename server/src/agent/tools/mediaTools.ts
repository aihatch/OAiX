import { mkdir, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, extname } from "node:path";
import { displayPath } from "../../config/paths";
import type { AgentTool } from "./types";
import { downloadUrl, workspaceFilePath } from "./shared/workspaceFiles";
import { assertNotSameSource, assertWritableTarget, uniqueMediaOutput, withExtension } from "./shared/mediaOutput";
import { mediaKind, mediaRuntime, probeMedia, formatBytes, formatDuration } from "./shared/mediaShared";
import { isSkillEnabled } from "../../persistence/skillStore";
import { processVideo } from "./shared/mediaVideo";
import { processAudio } from "./shared/mediaAudio";

const runFile = promisify(execFile);

/** 图片仍走 macOS 自带 sips；音视频走按需安装的 ffmpeg/ffprobe。 */
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".heic", ".tif", ".tiff", ".bmp", ".gif"]);

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback;
}

/** 本地模型偶尔换用同义参数名；在 schema 之外做一层兼容，但不推断缺失的文件路径。 */
function firstText(input: Record<string, unknown>, keys: string[], fallback = ""): string {
  for (const key of keys) {
    const value = text(input[key]);
    if (value) return value;
  }
  return fallback;
}


/** 技能被停用时直接拒绝执行，避免模型绕过技能开关调用工具。 */
function skillDisabled(skill: "video" | "audio"): { error: string; code: string; hint: string } | null {
  if (isSkillEnabled(skill)) return null;
  const title = skill === "video" ? "视频处理" : "音频处理";
  return {
    error: `「${title}」技能当前是关闭状态`,
    code: "skill_disabled",
    hint: `请在技能中心的「${title}」卡片上启用该技能。音视频处理还需要音视频引擎（ffmpeg），首次启用时会提示安装；不要自行下载或让用户敲命令。`,
  };
}

function mediaPath(input: Record<string, unknown>): string {
  return firstText(input, ["path", "file", "source", "input", "file_path", "image_path", "video_path", "audio_path"]);
}

function mediaAction(input: Record<string, unknown>, fallback = "compress"): string {
  return firstText(input, ["action", "operation", "mode"], fallback);
}

function mediaOutput(input: Record<string, unknown>): string {
  return firstText(input, ["output", "output_name", "output_path", "target", "target_path"]);
}

function integer(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

function bytesLabel(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function sipsBin(): string | null {
  const configured = process.env.SIPS_BIN?.trim();
  if (configured) return configured;
  return "/usr/bin/sips";
}

function normalizeImageFormat(value: string, fallback: string): string {
  const raw = value.toLowerCase().replace(/^\./, "");
  if (raw === "jpg" || raw === "jpeg") return "jpeg";
  if (["png", "tiff", "heic", "bmp", "gif"].includes(raw)) return raw;
  return fallback;
}

function outputExtension(format: string, sourceExt: string): string {
  if (format === "jpeg") return ".jpg";
  if (format === "tiff") return ".tif";
  if (format) return `.${format}`;
  return sourceExt || ".png";
}

function parseSipsInfo(stdout: string): Record<string, string> {
  const info: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9]+):\s*(.*)$/.exec(line);
    if (match) info[match[1]] = match[2].trim();
  }
  return info;
}

async function imageInfo(input: string) {
  const binary = sipsBin();
  if (!binary) return { error: "当前系统缺少 sips，无法读取图片信息", code: "unsupported" };
  const source = workspaceFilePath(input, true);
  const { stdout } = await runFile(
    binary,
    ["-g", "pixelWidth", "-g", "pixelHeight", "-g", "format", "-g", "space", "-g", "dpiWidth", "-g", "dpiHeight", source.abs],
    { timeout: 15_000, maxBuffer: 1024 * 1024 }
  );
  const info = parseSipsInfo(stdout);
  const size = (await stat(source.abs)).size;
  return {
    ok: true,
    skill: "image",
    action: "info",
    kind: "image",
    file: source.rel,
    path: displayPath(source.abs),
    bytes: size,
    size: bytesLabel(size),
    width: Number(info.pixelWidth),
    height: Number(info.pixelHeight),
    format: info.format,
    colorSpace: info.space,
    dpi: info.dpiWidth ? `${info.dpiWidth} × ${info.dpiHeight}` : undefined,
    message: `图片 ${info.pixelWidth} × ${info.pixelHeight}，${info.format}，${bytesLabel(size)}。`,
    next: "若用户要压缩、缩放、转换、裁切或旋转，继续调用 process_image；不要停在信息汇报。",
  };
}

async function processImage(input: Record<string, unknown>) {
  if (process.platform !== "darwin") {
    return { error: "当前版本的图片处理依赖 macOS sips；其他系统将在后续接入", code: "unsupported" };
  }
  const binary = sipsBin();
  if (!binary) return { error: "当前系统缺少 sips，无法处理图片", code: "unsupported" };

  const action = mediaAction(input, "compress");
  if (!["resize", "convert", "compress", "crop", "rotate"].includes(action)) {
    return { error: `不支持的图片操作：${action}`, code: "bad_request" };
  }
  const path = mediaPath(input);
  if (!path) {
    return {
      error: "缺少图片路径 path；请传工作区相对路径，例如 media-test/oaix-test-logo.png",
      code: "bad_request",
    };
  }
  const source = workspaceFilePath(path, true);
  if (!IMAGE_EXTENSIONS.has(extname(source.abs).toLowerCase())) {
    return { error: "这不是支持的图片格式；支持 PNG、JPEG、HEIC、TIFF、BMP、GIF", code: "unsupported" };
  }

  const sourceExt = extname(source.abs).toLowerCase();
  const sourceFormat = normalizeImageFormat(sourceExt, "png");
  const requestedFormat = text(input.format);
  if (action === "convert" && !requestedFormat) {
    return { error: "convert 需要指定目标 format", code: "bad_request" };
  }
  let format = requestedFormat ? normalizeImageFormat(requestedFormat, sourceFormat) : sourceFormat;
  if (action === "compress" && !requestedFormat && sourceFormat === "png") format = "jpeg";
  const ext = outputExtension(format, sourceExt);

  const requested = withExtension(mediaOutput(input), ext);
  const target = uniqueMediaOutput(
    action === "compress" ? "压缩图片" : "处理图片",
    ext,
    requested || undefined,
    "oaix-image"
  );
  assertNotSameSource(source.abs, target.abs);
  assertWritableTarget(target.abs);
  await mkdir(dirname(target.abs), { recursive: true });

  const args = ["-s", "format", format];
  if (input.quality !== undefined) {
    args.push("-s", "formatOptions", String(integer(input.quality, 80, 1, 100)));
  }
  const widthInput = input.width ?? input.max_width ?? input.target_width;
  const heightInput = input.height ?? input.target_height;

  if (action === "resize") {
    const width = widthInput === undefined ? 0 : integer(widthInput, 0, 1, 20000);
    const height = heightInput === undefined ? 0 : integer(heightInput, 0, 1, 20000);
    if (!width && !height) return { error: "resize 需要 width 或 height", code: "bad_request" };
    if (width && height) args.push("--resampleHeightWidth", String(height), String(width));
    else if (width) args.push("--resampleWidth", String(width));
    else args.push("--resampleHeight", String(height));
  }

  if (action === "crop") {
    const width = integer(widthInput, 0, 1, 20000);
    const height = integer(heightInput, 0, 1, 20000);
    if (!width || !height) return { error: "crop 需要 width 与 height", code: "bad_request" };
    args.push("-c", String(height), String(width));
  }

  if (action === "rotate") {
    const degrees = integer(input.degrees, 0, -360, 360);
    if (!degrees) return { error: "rotate 需要非零 degrees，常用 90 / 180 / 270", code: "bad_request" };
    args.push("-r", String(degrees));
  }

  if (action === "compress") {
    const maxWidth = integer(widthInput, 1600, 160, 12000);
    args.push("--resampleHeightWidthMax", String(maxWidth));
  }

  args.push(source.abs, "--out", target.abs);
  try {
    await runFile(binary, args, { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
  } catch (err) {
    return {
      error: `图片处理失败：${err instanceof Error ? err.message : String(err)}`,
      code: "image_failed",
      hint: "请确认图片没有损坏，且输出格式受 sips 支持（PNG / JPEG / HEIC / TIFF / BMP / GIF）。",
    };
  }

  const before = (await stat(source.abs)).size;
  const after = (await stat(target.abs)).size;
  const info = parseSipsInfo(
    (await runFile(binary, ["-g", "pixelWidth", "-g", "pixelHeight", target.abs], { timeout: 10_000 }).catch(() => ({ stdout: "" }))).stdout
  );
  const note = action === "compress" && sourceFormat === "png" && format === "jpeg" && !requestedFormat
    ? "原图是 PNG，默认输出 JPEG；透明区域会变成白色。"
    : after > before
      ? "输出比原图更大，说明原图已经较小或格式不占优势，可按需换 format 或降低质量。"
      : undefined;
  return {
    ok: true,
    skill: "image",
    action,
    file: target.rel,
    path: displayPath(target.abs),
    download: downloadUrl(target.rel),
    bytes: after,
    beforeBytes: before,
    size: bytesLabel(after),
    width: Number(info.pixelWidth) || undefined,
    height: Number(info.pixelHeight) || undefined,
    note,
    message: after <= before
      ? `已处理图片：${bytesLabel(before)} → ${bytesLabel(after)}，保存在 outputs/。`
      : `图片已处理：${bytesLabel(before)} → ${bytesLabel(after)}，体积没有变小；${note ?? ""}保存在 outputs/。`,
  };
}

async function mediaInfo(input: string, kindHint: string) {
  const runtime = mediaRuntime();
  if ("error" in runtime) return runtime;
  const source = workspaceFilePath(input, true);
  const kind = mediaKind(source.abs);
  if (kindHint === "image" || (kind === "image" && kindHint !== "video")) {
    return imageInfo(input);
  }
  if (kind === "other") {
    return { error: `无法识别媒体格式：${source.rel}`, code: "unsupported" };
  }
  const probe = await probeMedia(runtime, source.abs);
  const bytes = (await stat(source.abs)).size;
  const duration = `${Math.floor(probe.duration / 60)}:${String(Math.round(probe.duration % 60)).padStart(2, "0")}`;
  return {
    ok: true,
    skill: kind === "audio" ? "audio" : "video",
    action: "info",
    kind,
    file: source.rel,
    path: displayPath(source.abs),
    bytes,
    size: formatBytes(bytes),
    durationSec: Math.round(probe.duration * 10) / 10,
    duration,
    durationLabel: formatDuration(probe.duration),
    bitRate: probe.bitrate ? Math.round(probe.bitrate / 1000) : undefined,
    video: probe.hasVideo
      ? { codec: probe.videoCodec, width: probe.width, height: probe.height, fps: probe.fps || undefined }
      : undefined,
    audio: probe.hasAudio
      ? { codec: probe.audioCodec, sampleRate: Number(probe.streams.find((stream) => stream.codec_type === "audio")?.sample_rate) || undefined }
      : undefined,
    message: probe.hasVideo
      ? `视频 ${probe.width}×${probe.height}，${probe.duration.toFixed(1)} 秒，编码 ${probe.videoCodec}。`
      : `音频 ${probe.duration.toFixed(1)} 秒，编码 ${probe.audioCodec}。`,
    next: "若用户要剪切、拼接、加字幕、转码、提取音频或截封面，继续调用 process_video；只处理声音时用 process_audio；不要停在信息汇报。",
  };
}

export const mediaTools: AgentTool[] = [
  {
    name: "media_info",
    description:
      "读取工作区内图片、视频或音频的尺寸、格式、时长、编码、码率与音轨参数，只读不改文件。它只是处理前的辅助查询：用户已经给出路径并要求剪切、拼接、加字幕、压缩、提音频时，不要先调用它，直接调用 process_video 或 process_audio；万不得已查了信息，也必须继续处理。",
    risk: "R0",
    permissionTool: "fs.read",
    permissionTitle: "读取媒体信息",
    permissionDetail: (input) => `读取媒体信息：${String(input.path ?? "")}`,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "工作区内的图片、视频或音频相对路径" },
        kind: { type: "string", enum: ["auto", "image", "video", "audio"], description: "默认按扩展名自动判断" },
      },
      required: ["path"],
    },
    run: async (input) => {
      const path = mediaPath(input);
      if (!path) {
        return {
          error: "缺少媒体文件路径 path；请传工作区相对路径，例如 media-test/oaix-test-video.mp4",
          code: "bad_request",
        };
      }
      try {
        return await mediaInfo(path, text(input.kind, "auto"));
      } catch (err) {
        return { error: err instanceof Error ? err.message : "读取媒体失败", code: "media_info_failed" };
      }
    },
  },
  {
    name: "process_image",
    description:
      "用 macOS sips 处理工作区图片：resize 等比或指定宽高、convert 换格式、compress 限宽并降质量、crop 居中裁切、rotate 旋转。产物写入 outputs/，绝不覆盖源文件。用户说 /image、压缩图片、转换格式、裁剪头像、旋转照片时使用。输入必须是图片源文件；视频封面、视频压缩、提取音频不属于本工具，必须用 process_video。",
    risk: "R1",
    permissionTool: "fs.write",
    permissionTitle: "处理图片",
    permissionDetail: (input) => `${String(input.action ?? "compress")} 图片：${String(input.path ?? "")}`,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "工作区内的图片路径" },
        action: { type: "string", enum: ["resize", "convert", "compress", "crop", "rotate"], description: "默认 compress" },
        width: { type: "number", description: "resize 目标宽 / crop 裁切宽 / compress 最大宽（默认 1600）" },
        height: { type: "number", description: "resize 目标高 / crop 裁切高；只给一边时等比缩放" },
        quality: { type: "number", description: "JPEG / HEIC 质量 1-100，默认 80" },
        format: { type: "string", enum: ["jpeg", "png", "heic", "tiff", "bmp", "gif"], description: "convert 目标格式" },
        degrees: { type: "number", description: "rotate 角度，常用 90 / 180 / 270" },
        output: { type: "string", description: "可选输出相对路径，省略自动命名到 outputs/" },
      },
      required: ["path", "action"],
    },
    run: async (input) => {
      try {
        return await processImage(input);
      } catch (err) {
        const code = typeof err === "object" && err && "code" in err ? String((err as { code?: unknown }).code) : "image_failed";
        return { error: err instanceof Error ? err.message : "图片处理失败", code };
      }
    },
  },
  {
    name: "process_video",
    description:
      "用 ffmpeg 处理工作区视频（引擎未安装时引导到技能中心安装）：trim 剪切、concat 拼接多段、subtitles 添加字幕（burn 压制或 soft 软字幕）、extract_subtitles 提取内嵌字幕、compress 压缩、convert 转码、resize 缩放、crop 裁切、rotate 旋转、flip 翻转、speed 变速、reverse 倒放、remove_audio 去音轨、replace_audio 换音轨、mix_audio 混音、overlay_image 加图片水印、gif 转 GIF、thumbnail 截封面、extract_audio 提取音频。产物写入 outputs/，绝不覆盖源文件。用户说 /video、剪一段、拼接视频、加字幕、加水印、压缩视频、提取音频、截封面时使用。",
    risk: "R1",
    permissionTool: "fs.write",
    permissionTitle: "处理视频",
    permissionDetail: (input) => `${String(input.action ?? "compress")} 视频：${String(input.path ?? input.paths ?? "")}`,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "单个视频路径；concat 时改用 paths" },
        paths: { type: "array", items: { type: "string" }, description: "concat 的多段视频路径，按顺序拼接，至少 2 个" },
        action: {
          type: "string",
          enum: [
            "trim", "concat", "subtitles", "extract_subtitles", "compress", "convert", "resize", "crop",
            "rotate", "flip", "speed", "reverse", "remove_audio", "replace_audio", "mix_audio",
            "overlay_image", "gif", "thumbnail", "extract_audio",
          ],
          description: "要执行的操作；默认 compress。trim 剪切，concat 拼接，subtitles 加字幕",
        },
        format: {
          type: "string",
          enum: ["mp4", "mov", "m4v", "webm", "mkv", "avi", "gif", "m4a", "mp3", "wav", "aac", "flac", "ogg", "png", "jpg"],
          description: "输出格式；extract_audio 用音频格式，thumbnail 用 png/jpg，convert/gif 用视频格式",
        },
        width: { type: "number", description: "resize/crop 宽；overlay_image 水印宽；gif 宽；thumbnail 宽" },
        height: { type: "number", description: "resize/crop 高；compress 目标高度，默认 720" },
        x: { type: "number", description: "crop 起点 X；overlay_image 水印位置 X" },
        y: { type: "number", description: "crop 起点 Y；overlay_image 水印位置 Y" },
        crf: { type: "number", description: "画质 12-50，越大文件越小；默认压缩 27、其他 20" },
        preset: { type: "string", description: "x264 预设，默认 veryfast" },
        startSec: { type: "number", description: "trim/gif/字幕 起点秒数，默认 0；也接受 00:01:30" },
        endSec: { type: "number", description: "trim 终点秒数；与 durationSec 二选一" },
        durationSec: { type: "number", description: "trim 裁剪时长 / gif 时长 / 单条字幕持续时长" },
        atSec: { type: "number", description: "thumbnail 截取时间点，默认 1 秒" },
        degrees: { type: "number", description: "rotate 角度，支持 90 / 180 / 270" },
        direction: { type: "string", enum: ["horizontal", "vertical", "both"], description: "flip 翻转方向" },
        speed: { type: "number", description: "speed 倍速 0.25-4，例如 1.5 加速、0.5 慢放" },
        subtitlePath: { type: "string", description: "subtitles 的字幕文件路径，支持 SRT/ASS/VTT" },
        text: { type: "string", description: "subtitles 的单条字幕文本；与 subtitlePath 二选一" },
        mode: { type: "string", enum: ["burn", "soft"], description: "subtitles 模式：burn 压制进画面，soft 软字幕轨" },
        fontSize: { type: "number", description: "burn 字幕字号，默认 24" },
        imagePath: { type: "string", description: "overlay_image 的水印图片路径" },
        position: { type: "string", enum: ["top-left", "top-right", "bottom-left", "bottom-right", "center"], description: "水印位置" },
        opacity: { type: "number", description: "水印透明度 0-1，默认 1" },
        margin: { type: "number", description: "水印边距，默认 24" },
        audioPath: { type: "string", description: "replace_audio / mix_audio 的音频路径" },
        volume: { type: "number", description: "mix_audio 混入音量 0-1，默认 0.5；replace_audio 音量倍数" },
        fps: { type: "number", description: "gif 帧率 4-30，默认 12" },
        loop: { type: "number", description: "gif 循环次数，0 表示无限，默认 0" },
        output: { type: "string", description: "可选输出相对路径，省略自动命名到 outputs/" },
      },
      required: ["action"],
    },
    run: async (input) => {
      const blocked = skillDisabled("video");
      if (blocked) return blocked;
      try {
        return await processVideo(input);
      } catch (err) {
        const code = typeof err === "object" && err && "code" in err ? String((err as { code?: unknown }).code) : "video_failed";
        return { error: err instanceof Error ? err.message : "视频处理失败", code };
      }
    },
  },
  {
    name: "process_audio",
    description:
      "用 ffmpeg 处理工作区音频（引擎未安装时引导到技能中心安装）：trim 切割、concat 拼接多段、mix 混合多轨、convert 转码、volume 调音量、normalize 音量标准化、fade 淡入淡出、speed 变速、sample_rate 改采样率、channels 单声道/立体声、compress 压缩码率、denoise 降噪。产物写入 outputs/，绝不覆盖源文件。用户说 /audio、拼接录音、剪一段音频、混音、调音量、转 MP3 时使用；视频画面操作不要用本工具。",
    risk: "R1",
    permissionTool: "fs.write",
    permissionTitle: "处理音频",
    permissionDetail: (input) => `${String(input.action ?? "convert")} 音频：${String(input.path ?? input.paths ?? "")}`,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "单个音频路径；concat/mix 时改用 paths" },
        paths: { type: "array", items: { type: "string" }, description: "concat/mix 的多段音频路径，按顺序或同时处理，至少 2 个" },
        action: {
          type: "string",
          enum: ["trim", "concat", "mix", "convert", "volume", "normalize", "fade", "speed", "sample_rate", "channels", "compress", "denoise"],
          description: "要执行的操作；默认 convert",
        },
        format: {
          type: "string",
          enum: ["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "aiff"],
          description: "输出音频格式",
        },
        bitrate: { type: "number", description: "压缩/转码码率 kbps，默认 192" },
        volume: { type: "number", description: "volume 音量倍数，例如 1.5 放大、0.8 降低" },
        gainDb: { type: "number", description: "volume 按分贝调整，例如 6 或 -3" },
        fadeIn: { type: "number", description: "fade 淡入秒数" },
        fadeOut: { type: "number", description: "fade 淡出秒数" },
        speed: { type: "number", description: "speed 倍速 0.25-4" },
        sampleRate: { type: "number", description: "sample_rate 目标采样率，如 44100 / 48000" },
        channels: { type: "string", enum: ["mono", "stereo"], description: "channels 输出声道" },
        nf: { type: "number", description: "denoise 噪声底 -80 到 -5，默认 -25" },
        startSec: { type: "number", description: "trim 起点秒数，默认 0" },
        endSec: { type: "number", description: "trim 终点秒数" },
        durationSec: { type: "number", description: "trim 剪切时长秒数" },
        output: { type: "string", description: "可选输出相对路径，省略自动命名到 outputs/" },
      },
      required: ["action"],
    },
    run: async (input) => {
      const blocked = skillDisabled("audio");
      if (blocked) return blocked;
      try {
        return await processAudio(input);
      } catch (err) {
        const code = typeof err === "object" && err && "code" in err ? String((err as { code?: unknown }).code) : "audio_failed";
        return { error: err instanceof Error ? err.message : "音频处理失败", code };
      }
    },
  },
];
