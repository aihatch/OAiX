import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import { displayPath } from "../../../config/paths";
import { downloadUrl, workspaceFilePath } from "./workspaceFiles";
import {
  assertNotSameSource,
  assertWritableTarget,
  uniqueMediaOutput,
  withExtension,
} from "./mediaOutput";
import {
  MediaCommandError,
  atempoChain,
  boolValue,
  cleanTempDir,
  escapeFilterPath,
  even,
  formatBytes,
  formatDuration,
  makeTempDir,
  mediaKind,
  mediaPaths,
  mediaRuntime,
  numberValue,
  parseTime,
  probeMedia,
  runFfmpeg,
  safeFormat,
  srtTime,
  text,
  type MediaRuntime,
  type ProbeResult,
} from "./mediaShared";

const VIDEO_ACTIONS = [
  "extract_audio",
  "compress",
  "trim",
  "thumbnail",
  "concat",
  "convert",
  "resize",
  "crop",
  "rotate",
  "flip",
  "speed",
  "reverse",
  "remove_audio",
  "replace_audio",
  "mix_audio",
  "subtitles",
  "extract_subtitles",
  "overlay_image",
  "gif",
] as const;

type VideoAction = (typeof VIDEO_ACTIONS)[number];

const ACTION_ALIASES: Record<string, VideoAction> = {
  cut: "trim",
  clip: "trim",
  join: "concat",
  merge: "concat",
  append: "concat",
  combine: "concat",
  subtitle: "subtitles",
  captions: "subtitles",
  caption: "subtitles",
  hardsub: "subtitles",
  burn_subtitles: "subtitles",
  add_subtitles: "subtitles",
  extract_subtitle: "extract_subtitles",
  extract_subtitles_file: "extract_subtitles",
  watermark: "overlay_image",
  logo: "overlay_image",
  watermark_image: "overlay_image",
  mute: "remove_audio",
  strip_audio: "remove_audio",
  delete_audio: "remove_audio",
  audio_replace: "replace_audio",
  dubbing: "replace_audio",
  dub: "replace_audio",
  audio_mix: "mix_audio",
  background_music: "mix_audio",
  bgm: "mix_audio",
  extract_frame: "thumbnail",
  extract_frames: "thumbnail",
  frame: "thumbnail",
  cover: "thumbnail",
  poster: "thumbnail",
  to_gif: "gif",
  convert_format: "convert",
  transcode: "convert",
  format: "convert",
  scale: "resize",
  compress_video: "compress",
  cut_audio: "extract_audio",
  audio: "extract_audio",
}

function normalizeAction(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function actionFrom(input: Record<string, unknown>): string {
  const raw = text(input.action ?? input.operation ?? input.mode, "compress");
  const normalized = normalizeAction(raw);
  return ACTION_ALIASES[normalized] ?? normalized;
}

function mediaPath(input: Record<string, unknown>): string {
  for (const key of ["path", "file", "source", "input", "file_path", "video_path", "audio_path"]) {
    const value = text(input[key]);
    if (value) return value;
  }
  return "";
}

function mediaOutput(input: Record<string, unknown>): string {
  for (const key of ["output", "output_name", "output_path", "target", "target_path"]) {
    const value = text(input[key]);
    if (value) return value;
  }
  return "";
}

function errorResult(err: unknown, action: string): Record<string, unknown> {
  const message = err instanceof Error ? err.message : String(err);
  const detail = err instanceof MediaCommandError ? err.detail : "";
  return {
    error: `视频处理失败：${message}`,
    code: (err as { code?: string })?.code ?? "video_failed",
    action,
    detail: detail || undefined,
    hint: "请确认源文件没有损坏、参数在媒体时长和尺寸范围内；也可先用 media_info 查看实际参数。",
  };
}

function codecArgs(format: string, crf: number, preset: string): string[] {
  if (format === "webm") {
    return [
      "-c:v", "libvpx-vp9",
      "-crf", String(crf),
      "-b:v", "0",
      "-row-mt", "1",
      "-c:a", "libopus",
      "-b:a", "128k",
    ];
  }
  if (format === "avi") {
    return ["-c:v", "mpeg4", "-q:v", "5", "-c:a", "libmp3lame", "-b:a", "160k"];
  }
  return [
    "-c:v", "libx264",
    "-crf", String(crf),
    "-preset", preset,
    "-pix_fmt", "yuv420p",
    "-c:a", "aac",
    "-b:a", "160k",
    ...(format === "mp4" || format === "mov" || format === "m4v" ? ["-movflags", "+faststart"] : []),
  ];
}

function audioArgs(format: string): string[] {
  if (format === "mp3") return ["-c:a", "libmp3lame", "-q:a", "2"];
  if (format === "wav") return ["-c:a", "pcm_s16le"];
  if (format === "flac") return ["-c:a", "flac"];
  if (format === "ogg") return ["-c:a", "libvorbis", "-q:a", "5"];
  return ["-c:a", "aac", "-b:a", "192k"];
}

function formatForAudio(format: string): string {
  if (["mp3", "wav", "flac", "ogg", "aac"].includes(format)) return format;
  return "m4a";
}

function targetFormat(input: Record<string, unknown>, _probe: ProbeResult, required = false): string {
  const requested = text(input.format).toLowerCase().replace(/^\./, "");
  const allowed = new Set(["mp4", "mov", "m4v", "webm", "mkv", "avi"]);
  if (requested) return safeFormat(requested, allowed, "mp4");
  if (required) return "mp4";
  // 默认沿用常见容器，避免用户只裁剪一段却被动换了封装。
  const fromPath = extname(text(input.path ?? input.file ?? input.source ?? input.input ?? input.video_path)).slice(1).toLowerCase();
  if (["mp4", "mov", "m4v", "webm", "mkv"].includes(fromPath)) return fromPath;
  return "mp4";
}

async function ensureMediaSource(input: Record<string, unknown>, kind: "video" | "audio"): Promise<{ abs: string; rel: string }> {
  const path = mediaPath(input);
  if (!path) {
    throw Object.assign(
      new Error(
        kind === "video"
          ? "缺少音视频路径 path；请传工作区相对路径，例如 media-test/oaix-test-video.mp4"
          : "缺少音频路径 path；请传工作区相对路径，例如 media-test/voice.mp3"
      ),
      { code: "bad_request" }
    );
  }
  const source = workspaceFilePath(path, true);
  const actual = mediaKind(source.abs);
  if (actual === "image" || actual === "other") {
    throw Object.assign(new Error(`这不是支持的${kind === "video" ? "音视频" : "音频"}格式：${source.rel}`), {
      code: "unsupported",
    });
  }
  return source;
}

function trimRange(input: Record<string, unknown>, probe: ProbeResult): { start: number; duration: number } {
  const start = parseTime(input.startSec ?? input.start ?? input.from, 0);
  const endRaw = input.endSec ?? input.end ?? input.to;
  const durationRaw = input.durationSec ?? input.duration ?? input.length;
  let duration: number;
  if (endRaw !== undefined && endRaw !== "") {
    duration = parseTime(endRaw, 0) - start;
  } else if (durationRaw !== undefined && durationRaw !== "") {
    duration = parseTime(durationRaw, 0);
  } else {
    duration = probe.duration > 0 ? probe.duration - start : 0;
  }
  if (duration <= 0) {
    throw Object.assign(new Error("trim 需要有效的时长：durationSec/endSec，且终点必须大于起点"), {
      code: "bad_request",
    });
  }
  return { start, duration: Math.min(duration, 24 * 3600) };
}

async function buildSingleInputArgs(
  runtime: MediaRuntime,
  action: VideoAction,
  input: Record<string, unknown>,
  sourceAbs: string,
  targetAbs: string,
  targetExt: string,
  probe: ProbeResult,
  tempDir: string
): Promise<string[]> {
  const base: string[] = [];
  const format = targetExt.slice(1);

  if (action === "extract_audio") {
    const audioFormat = formatForAudio(safeFormat(input.format, new Set(["m4a", "mp3", "wav", "aac", "flac", "ogg"]), "m4a"));
    base.push("-i", sourceAbs, "-vn", "-map", "0:a:0", ...audioArgs(audioFormat));
    return base;
  }

  if (action === "compress") {
    const height = numberValue(input.height ?? input.target_height, 720, 144, 4320);
    const crf = numberValue(input.crf, 27, 12, 50);
    const preset = text(input.preset, "medium");
    const filters: string[] = [];
    if (probe.height > height) filters.push(`scale=-2:${even(height)}:flags=lanczos`);
    base.push("-i", sourceAbs);
    if (filters.length) base.push("-vf", filters.join(","));
    base.push(...codecArgs(format, crf, preset));
    if (!probe.hasAudio) base.push("-an");
    return base;
  }

  if (action === "trim") {
    const range = trimRange(input, probe);
    base.push("-ss", String(range.start), "-i", sourceAbs, "-t", String(range.duration));
    base.push(...codecArgs(format, numberValue(input.crf, 23, 12, 50), text(input.preset, "veryfast")));
    if (!probe.hasAudio) base.push("-an");
    return base;
  }

  if (action === "thumbnail") {
    const at = numberValue(input.atSec ?? input.time ?? input.at, Math.min(1, Math.max(0, probe.duration / 2)), 0, Math.max(probe.duration, 0));
    const width = numberValue(input.width, 1280, 64, 8192);
    base.push("-ss", String(at), "-i", sourceAbs, "-frames:v", "1");
    if (width > 0) base.push("-vf", `scale=${even(width)}:-2:flags=lanczos`);
    return base;
  }

  if (action === "convert") {
    base.push("-i", sourceAbs, ...codecArgs(format, numberValue(input.crf, 20, 12, 50), text(input.preset, "veryfast")));
    if (!probe.hasAudio) base.push("-an");
    return base;
  }

  if (action === "resize") {
    const widthRaw = input.width ?? input.target_width;
    const heightRaw = input.height ?? input.target_height;
    const width = widthRaw === undefined || widthRaw === "" || widthRaw === null ? 0 : Math.round(numberValue(widthRaw, 0, 2, 8192));
    const height = heightRaw === undefined || heightRaw === "" || heightRaw === null ? 0 : Math.round(numberValue(heightRaw, 0, 2, 8192));
    if (!width && !height) throw Object.assign(new Error("resize 需要 width 或 height"), { code: "bad_request" });
    base.push("-i", sourceAbs);
    if (width && height) {
      const w = even(width);
      const h = even(height);
      base.push("-vf", `scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black`);
    } else if (width) {
      base.push("-vf", `scale=${even(width)}:-2:flags=lanczos`);
    } else {
      base.push("-vf", `scale=-2:${even(height)}:flags=lanczos`);
    }
    base.push(...codecArgs(format, numberValue(input.crf, 20, 12, 50), text(input.preset, "veryfast")));
    if (!probe.hasAudio) base.push("-an");
    return base;
  }

  if (action === "crop") {
    const width = Math.round(numberValue(input.width, 0, 2, 8192));
    const height = Math.round(numberValue(input.height, 0, 2, 8192));
    if (!width || !height) throw Object.assign(new Error("crop 需要 width 与 height"), { code: "bad_request" });
    if (width > probe.width || height > probe.height) {
      throw Object.assign(new Error(`裁切区域 ${width}×${height} 超出源视频 ${probe.width}×${probe.height}`), {
        code: "bad_request",
      });
    }
    const xRaw = input.x ?? input.left;
    const yRaw = input.y ?? input.top;
    const x = xRaw === undefined || text(xRaw) === "" ? "(in_w-out_w)/2" : String(Math.round(numberValue(xRaw, 0, 0, probe.width - width)));
    const y = yRaw === undefined || text(yRaw) === "" ? "(in_h-out_h)/2" : String(Math.round(numberValue(yRaw, 0, 0, probe.height - height)));
    base.push("-i", sourceAbs, "-vf", `crop=${even(width)}:${even(height)}:${x}:${y}`);
    base.push(...codecArgs(format, numberValue(input.crf, 20, 12, 50), text(input.preset, "veryfast")));
    if (!probe.hasAudio) base.push("-an");
    return base;
  }

  if (action === "rotate") {
    const raw = numberValue(input.degrees ?? input.angle, 90, -360, 360);
    const degrees = ((raw % 360) + 360) % 360;
    if (degrees === 0) throw Object.assign(new Error("rotate 需要非零角度，常用 90 / 180 / 270"), { code: "bad_request" });
    let filter: string;
    if (degrees === 90) filter = "transpose=1";
    else if (degrees === 180) filter = "transpose=1,transpose=1";
    else if (degrees === 270) filter = "transpose=2";
    else throw Object.assign(new Error("rotate 目前支持 90 / 180 / 270 度"), { code: "bad_request" });
    base.push("-i", sourceAbs, "-vf", filter);
    base.push(...codecArgs(format, numberValue(input.crf, 20, 12, 50), text(input.preset, "veryfast")));
    if (!probe.hasAudio) base.push("-an");
    return base;
  }

  if (action === "flip") {
    const direction = normalizeAction(text(input.direction, "horizontal"));
    const filter =
      direction === "vertical" || direction === "v" ? "vflip"
        : direction === "both" ? "hflip,vflip"
          : "hflip";
    base.push("-i", sourceAbs, "-vf", filter);
    base.push(...codecArgs(format, numberValue(input.crf, 20, 12, 50), text(input.preset, "veryfast")));
    if (!probe.hasAudio) base.push("-an");
    return base;
  }

  if (action === "speed") {
    const speed = numberValue(input.speed ?? input.rate, 2, 0.25, 4);
    base.push("-i", sourceAbs, "-vf", `setpts=PTS/${speed}`);
    if (probe.hasAudio) base.push("-af", atempoChain(speed));
    else base.push("-an");
    base.push(...codecArgs(format, numberValue(input.crf, 20, 12, 50), text(input.preset, "veryfast")));
    return base;
  }

  if (action === "reverse") {
    if (probe.duration > 180) {
      throw Object.assign(new Error("reverse 需要把整段视频读入内存，目前限制 3 分钟以内；可先 trim 再反转"), {
        code: "too_long",
      });
    }
    base.push("-i", sourceAbs, "-vf", "reverse");
    if (probe.hasAudio) base.push("-af", "areverse");
    else base.push("-an");
    base.push(...codecArgs(format, numberValue(input.crf, 20, 12, 50), text(input.preset, "veryfast")));
    return base;
  }

  if (action === "remove_audio") {
    if (format === "webm") {
      base.push("-i", sourceAbs, "-map", "0:v:0", "-an", "-c:v", "libvpx-vp9", "-crf", "28", "-b:v", "0");
    } else {
      base.push("-i", sourceAbs, "-map", "0:v:0", "-c:v", "copy", "-an");
    }
    return base;
  }

  if (action === "replace_audio") {
    const audioPath = text(input.audioPath ?? input.audio ?? input.audio_path ?? input.music);
    if (!audioPath) throw Object.assign(new Error("replace_audio 需要 audioPath（工作区内的音频路径）"), { code: "bad_request" });
    const audio = workspaceFilePath(audioPath, true);
    if (mediaKind(audio.abs) === "image") throw Object.assign(new Error("audioPath 指向的不是音频文件"), { code: "bad_request" });
    const volume = numberValue(input.volume ?? input.audioVolume, 1, 0, 20);
    base.push("-i", sourceAbs, "-stream_loop", "-1", "-i", audio.abs);
    if (volume !== 1) base.push("-filter_complex", `[1:a]volume=${volume}[aout]`, "-map", "0:v:0", "-map", "[aout]");
    else base.push("-map", "0:v:0", "-map", "1:a:0");
    base.push("-c:v", "copy", ...audioArgs(format === "webm" ? "ogg" : "m4a"));
    if (format === "webm") base.push("-c:v", "libvpx-vp9", "-crf", "28", "-b:v", "0");
    base.push("-shortest");
    return base;
  }

  if (action === "mix_audio") {
    const audioPath = text(input.audioPath ?? input.audio ?? input.audio_path ?? input.music);
    if (!audioPath) throw Object.assign(new Error("mix_audio 需要 audioPath（要混入的音频路径）"), { code: "bad_request" });
    const audio = workspaceFilePath(audioPath, true);
    if (mediaKind(audio.abs) === "image") throw Object.assign(new Error("audioPath 指向的不是音频文件"), { code: "bad_request" });
    const volume = numberValue(input.volume ?? input.audioVolume, 0.5, 0, 1);
    base.push("-i", sourceAbs, "-stream_loop", "-1", "-i", audio.abs);
    const graph = probe.hasAudio
      ? `[0:a]volume=1[base];[1:a]volume=${volume}[add];[base][add]amix=inputs=2:duration=first:dropout_transition=2[aout]`
      : `[1:a]volume=${volume}[aout]`;
    base.push("-filter_complex", graph, "-map", "0:v:0", "-map", "[aout]");
    if (format === "webm") base.push("-c:v", "libvpx-vp9", "-crf", "28", "-b:v", "0", "-c:a", "libvorbis", "-q:a", "5", "-shortest");
    else base.push("-c:v", "copy", ...audioArgs("m4a"), "-shortest");
    return base;
  }

  if (action === "subtitles") {
    const subtitleRaw = text(input.subtitlePath ?? input.subtitle ?? input.srt ?? input.subtitle_path);
    let subtitleAbs = "";
    let generated = false;
    if (subtitleRaw) {
      const subtitle = workspaceFilePath(subtitleRaw, true);
      if (![".srt", ".ass", ".ssa", ".vtt"].includes(extname(subtitle.abs).toLowerCase())) {
        throw Object.assign(new Error("字幕文件仅支持 SRT、ASS/SSA、VTT"), { code: "bad_request" });
      }
      subtitleAbs = subtitle.abs;
    } else {
      const caption = text(input.text ?? input.caption ?? input.content);
      if (!caption) {
        throw Object.assign(new Error("subtitles 需要 subtitlePath，或 text 提供单条字幕文本"), { code: "bad_request" });
      }
      const start = parseTime(input.startSec ?? input.start, 0);
      const endRaw = input.endSec ?? input.end;
      const durationRaw = input.durationSec ?? input.duration;
      const end = endRaw !== undefined && text(endRaw) !== ""
        ? parseTime(endRaw, 0)
        : durationRaw !== undefined && text(durationRaw) !== ""
          ? start + parseTime(durationRaw, 0)
          : probe.duration || start + 10;
      if (end <= start) throw Object.assign(new Error("字幕结束时间必须大于开始时间"), { code: "bad_request" });
      subtitleAbs = `${tempDir}/caption.srt`;
      await writeFile(
        subtitleAbs,
        `1\n${srtTime(start)} --> ${srtTime(end)}\n${caption}\n`,
        "utf8"
      );
      generated = true;
    }
    const mode = normalizeAction(text(input.mode, "burn"));
    if ((mode === "soft" || mode === "copy") && format === "webm") {
      throw Object.assign(new Error("WebM 不支持软字幕轨，请改用 mp4 或 mkv，或设置 mode=burn"), {
        code: "unsupported",
      });
    }
    if (mode === "soft" || mode === "copy") {
      base.push("-i", sourceAbs, "-i", subtitleAbs, "-map", "0:v:0", "-map", "0:a?");
      base.push("-map", "1:s:0", "-c:v", "copy");
      if (probe.hasAudio) base.push("-c:a", "copy");
      base.push("-c:s", format === "mkv" ? "srt" : "mov_text", "-metadata:s:s:0", "language=chi");
      return base;
    }
    const fontSize = numberValue(input.fontSize, 24, 8, 96);
    const style = `FontSize=${Math.round(fontSize)},PrimaryColour=&H00FFFFFF,OutlineColour=&H000000,BorderStyle=1,Outline=1,Shadow=0,MarginV=24`;
    base.push(
      "-i", sourceAbs,
      "-vf", `subtitles=${escapeFilterPath(subtitleAbs)}:force_style='${style}'`
    );
    base.push(...codecArgs(format, numberValue(input.crf, 20, 12, 50), text(input.preset, "veryfast")));
    if (!probe.hasAudio) base.push("-an");
    void generated;
    return base;
  }

  if (action === "extract_subtitles") {
    const hasSubtitle = probe.streams.some((stream) => stream.codec_type === "subtitle");
    if (!hasSubtitle) {
      throw Object.assign(new Error("源视频没有内嵌字幕轨，无法提取；可用 subtitles 直接压制外部字幕"), {
        code: "no_subtitle",
      });
    }
    base.push("-i", sourceAbs, "-map", "0:s:0", "-c:s", "srt");
    return base;
  }

  if (action === "overlay_image") {
    const imagePath = text(input.imagePath ?? input.watermark ?? input.logo ?? input.image);
    if (!imagePath) throw Object.assign(new Error("overlay_image 需要 imagePath（工作区内的水印图片）"), { code: "bad_request" });
    const image = workspaceFilePath(imagePath, true);
    if (mediaKind(image.abs) !== "image") throw Object.assign(new Error("imagePath 指向的不是图片文件"), { code: "bad_request" });
    const width = numberValue(input.width ?? input.watermarkWidth, 180, 0, 4096);
    const opacity = numberValue(input.opacity, 1, 0, 1);
    const margin = numberValue(input.margin, 24, 0, 500);
    const position = normalizeAction(text(input.position, "bottom_right"));
    const xRaw = text(input.x);
    const yRaw = text(input.y);
    let x = xRaw || `${margin}`;
    let y = yRaw || `${margin}`;
    if (!xRaw && !yRaw) {
      if (position === "top_right") x = `main_w-overlay_w-${margin}`;
      else if (position === "bottom_left") y = `main_h-overlay_h-${margin}`;
      else if (position === "bottom_right") {
        x = `main_w-overlay_w-${margin}`;
        y = `main_h-overlay_h-${margin}`;
      } else if (position === "center") {
        x = "(main_w-overlay_w)/2";
        y = "(main_h-overlay_h)/2";
      } else if (position === "top_left") {
        x = `${margin}`;
        y = `${margin}`;
      }
    }
    const imageFilter = [
      width > 0 ? `scale=${even(width)}:-1` : "null",
      "format=rgba",
      `colorchannelmixer=aa=${opacity}`,
    ].join(",");
    base.push("-i", sourceAbs, "-loop", "1", "-i", image.abs);
    base.push(
      "-filter_complex",
      `[1:v]${imageFilter}[wm];[0:v][wm]overlay=${x}:${y}:format=auto[vout]`,
      "-map", "[vout]"
    );
    if (probe.hasAudio) {
      base.push("-map", "0:a:0");
      if (format === "webm") base.push("-c:a", "libvorbis", "-q:a", "5");
      else base.push("-c:a", "copy");
    } else base.push("-an");
    base.push("-c:v", format === "webm" ? "libvpx-vp9" : "libx264");
    if (format === "webm") base.push("-crf", "28", "-b:v", "0");
    else base.push("-crf", String(numberValue(input.crf, 20, 12, 50)), "-preset", text(input.preset, "veryfast"), "-pix_fmt", "yuv420p");
    if (format === "webm") base.push("-pix_fmt", "yuv420p");
    if (format === "mp4" || format === "mov" || format === "m4v") base.push("-movflags", "+faststart");
    base.push("-shortest");
    return base;
  }

  if (action === "gif") {
    const fps = numberValue(input.fps, 12, 4, 30);
    const width = numberValue(input.width, 480, 64, 1920);
    const start = parseTime(input.startSec ?? input.start, 0);
    const durationRaw = input.durationSec ?? input.duration;
    if (start > 0) base.push("-ss", String(start));
    base.push("-i", sourceAbs);
    if (durationRaw !== undefined && text(durationRaw) !== "") base.push("-t", String(parseTime(durationRaw, 0)));
    base.push(
      "-vf",
      `fps=${Math.round(fps)},scale=${even(width)}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`,
      "-loop", String(numberValue(input.loop, 0, 0, 10))
    );
    return base;
  }

  throw Object.assign(new Error(`不支持的视频操作：${action}`), { code: "bad_request" });
}

async function processConcat(runtime: MediaRuntime, input: Record<string, unknown>) {
  const paths = mediaPaths(input);
  if (paths.length < 2) {
    throw Object.assign(new Error("concat 至少需要两个视频路径，使用 paths 数组传入"), { code: "bad_request" });
  }
  const sources = await Promise.all(
    paths.map(async (path) => {
      const file = workspaceFilePath(path, true);
      if (mediaKind(file.abs) !== "video") throw Object.assign(new Error(`不是视频文件：${file.rel}`), { code: "bad_request" });
      return { ...file, probe: await probeMedia(runtime, file.abs) };
    })
  );
  const withoutVideo = sources.find((source) => !source.probe.hasVideo);
  if (withoutVideo) throw Object.assign(new Error(`缺少视频流：${withoutVideo.rel}`), { code: "no_video" });
  const format = targetFormat(input, sources[0].probe);
  const ext = `.${format}`;
  const requested = withExtension(mediaOutput(input), ext);
  const target = uniqueMediaOutput("拼接视频", ext, requested || undefined, "oaix-video");
  for (const source of sources) assertNotSameSource(source.abs, target.abs);
  assertWritableTarget(target.abs);
  await mkdir(dirname(target.abs), { recursive: true });

  const width = even(Math.min(3840, Math.max(...sources.map((source) => source.probe.width || 1280))));
  const height = even(Math.min(2160, Math.max(...sources.map((source) => source.probe.height || 720))));
  const args: string[] = [];
  for (const source of sources) args.push("-i", source.abs);
  const filters: string[] = [];
  const concatInputs: string[] = [];
  sources.forEach((source, index) => {
    filters.push(
      `[${index}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=30[v${index}]`
    );
    if (source.probe.hasAudio) {
      filters.push(`[${index}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${index}]`);
    } else {
      filters.push(`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${Math.max(source.probe.duration, 0.1)}[a${index}]`);
    }
    concatInputs.push(`[v${index}][a${index}]`);
  });
  filters.push(`${concatInputs.join("")}concat=n=${sources.length}:v=1:a=1[vout][aout]`);
  args.push(
    "-filter_complex", filters.join(";"),
    "-map", "[vout]",
    "-map", "[aout]",
    "-c:v", format === "webm" ? "libvpx-vp9" : "libx264",
    "-crf", String(numberValue(input.crf, 20, 12, 50)),
    "-preset", text(input.preset, "veryfast"),
    "-c:a", format === "webm" ? "libopus" : "aac",
    "-b:a", "192k",
    ...(format === "mp4" || format === "mov" || format === "m4v" ? ["-movflags", "+faststart"] : []),
    "-t", String(sources.reduce((sum, source) => sum + source.probe.duration, 0))
  );
  if (format === "webm") args.push("-b:v", "0");
  args.push(target.abs);
  await runFfmpeg(runtime, args, { timeout: 900_000 });

  let after = 0;
  try { after = (await stat(target.abs)).size; } catch { /* ignore */ }
  if (!after) throw new Error("拼接没有生成有效文件");
  return {
    ok: true,
    skill: "video",
    action: "concat",
    file: target.rel,
    path: displayPath(target.abs),
    download: downloadUrl(target.rel),
    bytes: after,
    size: formatBytes(after),
    inputs: sources.map((source) => source.rel),
    message: `已拼接 ${sources.length} 段视频，共 ${formatDuration(sources.reduce((sum, source) => sum + source.probe.duration, 0))}，保存在 outputs/。`,
  };
}

export async function processVideo(input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const runtime = mediaRuntime();
  if ("error" in runtime) return runtime;
  const action = actionFrom(input) as VideoAction;
  if (!VIDEO_ACTIONS.includes(action)) {
    return { error: `不支持的视频操作：${action}`, code: "bad_request" };
  }
  try {
    if (action === "concat") return await processConcat(runtime, input);
    const source = await ensureMediaSource(input, "video");
    const probe = await probeMedia(runtime, source.abs);
    if (!probe.hasVideo) {
      return {
        error: "源文件没有视频流，无法执行视频操作；若只处理声音请改用 process_audio。",
        code: "no_video",
      };
    }

    const requestedExt = extname(mediaOutput(input)).toLowerCase();
    let ext = `.${targetFormat(input, probe)}`;
    let defaultName = "处理视频";
    if (action === "extract_audio") {
      const requestedAudio = text(input.format).toLowerCase().replace(/^\./, "");
      const inferredAudio = [".m4a", ".mp3", ".wav", ".aac", ".flac", ".ogg"].includes(requestedExt)
        ? requestedExt.slice(1)
        : "";
      const audioFormat = formatForAudio(requestedAudio || inferredAudio || "m4a");
      ext = `.${audioFormat}`;
      defaultName = "提取音频";
      if (!probe.hasAudio) {
        return { error: "源文件没有音轨，无法提取音频", code: "no_audio", hint: "可用 media_info 先确认 audio 字段。" };
      }
    } else if (action === "thumbnail") {
      const requestedImage = text(input.format).toLowerCase().replace(/^\./, "");
      ext = requestedImage === "jpg" || requestedImage === "jpeg" || requestedExt === ".jpg" || requestedExt === ".jpeg"
        ? ".jpg"
        : ".png";
      defaultName = "视频封面";
    } else if (action === "extract_subtitles") {
      ext = ".srt";
      defaultName = "提取字幕";
    } else if (action === "gif") {
      ext = ".gif";
      defaultName = "视频转GIF";
    } else if (action === "compress") {
      defaultName = "压缩视频";
    } else if (action === "trim") {
      defaultName = "裁剪视频";
    } else if (action === "subtitles") {
      defaultName = "添加字幕";
    } else if (action === "overlay_image") {
      defaultName = "添加水印";
    } else if (action === "replace_audio") {
      defaultName = "替换音轨";
    } else if (action === "mix_audio") {
      defaultName = "混合音轨";
    } else if (action === "remove_audio") {
      defaultName = "静音视频";
    } else if (action === "convert") {
      const requested = text(input.format).toLowerCase().replace(/^\./, "");
      const inferred = [".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".gif"].includes(requestedExt)
        ? requestedExt.slice(1)
        : "";
      const format = requested || inferred;
      if (!format) return { error: "convert 需要指定目标 format，例如 mp4 / webm / mkv / mov", code: "bad_request" };
      if (format === "gif") {
        ext = ".gif";
        defaultName = "视频转GIF";
      } else {
        ext = `.${safeFormat(format, new Set(["mp4", "mov", "m4v", "webm", "mkv", "avi"]), "mp4")}`;
        defaultName = "视频转码";
      }
    } else if (action === "resize") defaultName = "缩放视频";
    else if (action === "crop") defaultName = "裁切视频";
    else if (action === "rotate") defaultName = "旋转视频";
    else if (action === "flip") defaultName = "翻转视频";
    else if (action === "speed") defaultName = "变速视频";
    else if (action === "reverse") defaultName = "倒放视频";

    if (!text(input.format) && [".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"].includes(requestedExt)) {
      ext = requestedExt;
    }
    const requested = withExtension(mediaOutput(input), ext);
    const target = uniqueMediaOutput(defaultName, ext, requested || undefined, "oaix-video");
    assertNotSameSource(source.abs, target.abs);
    assertWritableTarget(target.abs);
    await mkdir(dirname(target.abs), { recursive: true });

    const tempDir = await makeTempDir();
    try {
      const effectiveInput = action === "extract_audio" ? { ...input, format: ext.slice(1) } : input;
      const args = await buildSingleInputArgs(
        runtime,
        action === "convert" && ext === ".gif" ? "gif" : action,
        effectiveInput,
        source.abs,
        target.abs,
        ext,
        probe,
        tempDir
      );
      args.push(target.abs);
      const result = await runFfmpeg(runtime, args, { timeout: 900_000 });
      let after = 0;
      try { after = (await stat(target.abs)).size; } catch { /* ignore */ }
      if (!after) {
        return {
          error: "视频处理没有生成有效文件",
          code: "empty_output",
          detail: (result.stderr || "").slice(-500) || undefined,
        };
      }
      const before = (await stat(source.abs)).size;
      let outputProbe: ProbeResult | null = null;
      try {
        outputProbe = await probeMedia(runtime, target.abs);
      } catch {
        /* 图片、SRT 等非音视频产物没有 duration，忽略 */
      }
      const showDuration = action !== "thumbnail" && action !== "extract_subtitles";
      const outputDuration = showDuration ? outputProbe?.duration || probe.duration : 0;
      const roundedDuration = outputDuration ? Math.round(outputDuration * 10) / 10 : 0;
      return {
        ok: true,
        skill: "video",
        action,
        file: target.rel,
        path: displayPath(target.abs),
        download: downloadUrl(target.rel),
        bytes: after,
        beforeBytes: before,
        size: formatBytes(after),
        durationSec: roundedDuration || undefined,
        width: outputProbe?.width || undefined,
        height: outputProbe?.height || undefined,
        message: `已${labelForAction(action)}：${formatBytes(before)} → ${formatBytes(after)}${roundedDuration ? `，时长 ${formatDuration(roundedDuration)}` : ""}，保存在 outputs/。`,
      };
    } finally {
      await cleanTempDir(tempDir);
    }
  } catch (err) {
    return errorResult(err, action);
  }
}

function labelForAction(action: string): string {
  return (
    {
      extract_audio: "提取音频",
      compress: "压缩视频",
      trim: "裁剪视频",
      thumbnail: "截取封面",
      concat: "拼接视频",
      convert: "转码视频",
      resize: "缩放视频",
      crop: "裁切视频",
      rotate: "旋转视频",
      flip: "翻转视频",
      speed: "调整视频速度",
      reverse: "倒放视频",
      remove_audio: "移除音轨",
      replace_audio: "替换音轨",
      mix_audio: "混合音轨",
      subtitles: "添加字幕",
      extract_subtitles: "提取字幕",
      overlay_image: "添加水印",
      gif: "转换为 GIF",
    } as Record<string, string>
  )[action] ?? action;
}
