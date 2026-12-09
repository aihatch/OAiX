import { mkdir, stat } from "node:fs/promises";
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
  formatBytes,
  formatDuration,
  mediaKind,
  mediaPaths,
  mediaRuntime,
  numberValue,
  parseTime,
  probeMedia,
  runFfmpeg,
  safeFormat,
  text,
  type MediaRuntime,
  type ProbeResult,
} from "./mediaShared";

const AUDIO_ACTIONS = [
  "trim",
  "concat",
  "convert",
  "mix",
  "volume",
  "normalize",
  "fade",
  "speed",
  "sample_rate",
  "channels",
  "compress",
  "denoise",
] as const;

type AudioAction = (typeof AUDIO_ACTIONS)[number];

const ACTION_ALIASES: Record<string, AudioAction> = {
  cut: "trim",
  clip: "trim",
  join: "concat",
  merge: "concat",
  append: "concat",
  combine: "concat",
  format: "convert",
  convert_format: "convert",
  transcode: "convert",
  gain: "volume",
  loudness: "normalize",
  loudnorm: "normalize",
  fade_in_out: "fade",
  resample: "sample_rate",
  samplerate: "sample_rate",
  mono: "channels",
  stereo: "channels",
  compress_audio: "compress",
  noise_reduction: "denoise",
  reduce_noise: "denoise",
}

const FORMATS = new Set(["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "aiff"]);

function normalizeAction(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function actionFrom(input: Record<string, unknown>): string {
  const raw = text(input.action ?? input.operation ?? input.mode, "convert");
  const normalized = normalizeAction(raw);
  return ACTION_ALIASES[normalized] ?? normalized;
}

function mediaPath(input: Record<string, unknown>): string {
  for (const key of ["path", "file", "source", "input", "file_path", "audio_path"]) {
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

function audioFormat(input: Record<string, unknown>, probe: ProbeResult, required = false): string {
  const requested = text(input.format).toLowerCase().replace(/^\./, "");
  if (requested) return safeFormat(requested, FORMATS, "m4a");
  if (required) return "m4a";
  const source = extname(text(input.path ?? input.file ?? input.source ?? input.input ?? input.audio_path)).slice(1).toLowerCase();
  if (FORMATS.has(source)) return source;
  return "m4a";
}

function codecArgs(format: string, bitrate: number): string[] {
  if (format === "mp3") return ["-c:a", "libmp3lame", "-b:a", `${Math.round(bitrate)}k`];
  if (format === "wav") return ["-c:a", "pcm_s16le"];
  if (format === "flac") return ["-c:a", "flac"];
  if (format === "ogg") return ["-c:a", "libvorbis", "-q:a", "5"];
  if (format === "opus") return ["-c:a", "libopus", "-b:a", `${Math.round(bitrate)}k`];
  if (format === "aiff") return ["-c:a", "pcm_s16be"];
  return ["-c:a", "aac", "-b:a", `${Math.round(bitrate)}k`];
}

async function ensureAudioSource(input: Record<string, unknown>): Promise<{ abs: string; rel: string }> {
  const path = mediaPath(input);
  if (!path) {
    throw Object.assign(new Error("缺少音频路径 path；请传工作区相对路径，例如 media-test/voice.mp3"), {
      code: "bad_request",
    });
  }
  const source = workspaceFilePath(path, true);
  if (mediaKind(source.abs) === "image" || mediaKind(source.abs) === "other") {
    throw Object.assign(new Error(`这不是支持的音频格式：${source.rel}`), { code: "unsupported" });
  }
  return source;
}

function trimRange(input: Record<string, unknown>, probe: ProbeResult): { start: number; duration: number } {
  const start = parseTime(input.startSec ?? input.start ?? input.from, 0);
  const endRaw = input.endSec ?? input.end ?? input.to;
  const durationRaw = input.durationSec ?? input.duration ?? input.length;
  let duration: number;
  if (endRaw !== undefined && endRaw !== "") duration = parseTime(endRaw, 0) - start;
  else if (durationRaw !== undefined && durationRaw !== "") duration = parseTime(durationRaw, 0);
  else duration = probe.duration > 0 ? probe.duration - start : 0;
  if (duration <= 0) {
    throw Object.assign(new Error("trim 需要有效时长：durationSec/endSec，且终点必须大于起点"), {
      code: "bad_request",
    });
  }
  return { start, duration: Math.min(duration, 24 * 3600) };
}

function outputLabel(action: string): string {
  return (
    {
      trim: "裁剪音频",
      concat: "拼接音频",
      convert: "转码音频",
      mix: "混合音频",
      volume: "调整音量",
      normalize: "音量标准化",
      fade: "淡化音频",
      speed: "调整音频速度",
      sample_rate: "修改采样率",
      channels: "修改声道",
      compress: "压缩音频",
      denoise: "降噪处理",
    } as Record<string, string>
  )[action] ?? "处理音频";
}

function errorResult(err: unknown, action: string): Record<string, unknown> {
  const message = err instanceof Error ? err.message : String(err);
  const detail = err instanceof MediaCommandError ? err.detail : "";
  return {
    error: `音频处理失败：${message}`,
    code: (err as { code?: string })?.code ?? "audio_failed",
    action,
    detail: detail || undefined,
    hint: "请确认源文件没有损坏，参数在音频时长范围内；可先用 media_info 查看实际参数。",
  };
}

async function processAudioConcat(runtime: MediaRuntime, input: Record<string, unknown>) {
  const paths = mediaPaths(input);
  if (paths.length < 2) {
    throw Object.assign(new Error("concat 至少需要两个音频路径，使用 paths 数组传入"), { code: "bad_request" });
  }
  const sources = await Promise.all(
    paths.map(async (path) => {
      const file = workspaceFilePath(path, true);
      if (mediaKind(file.abs) === "image" || mediaKind(file.abs) === "other") {
        throw Object.assign(new Error(`不是音频文件：${file.rel}`), { code: "bad_request" });
      }
      return { ...file, probe: await probeMedia(runtime, file.abs) };
    })
  );
  const withoutAudio = sources.find((source) => !source.probe.hasAudio);
  if (withoutAudio) throw Object.assign(new Error(`缺少音频流：${withoutAudio.rel}`), { code: "no_audio" });
  const requestedExt = extname(mediaOutput(input)).toLowerCase();
  const format = FORMATS.has(requestedExt.slice(1)) ? requestedExt.slice(1) : audioFormat(input, sources[0].probe);
  const ext = `.${format}`;
  const requested = withExtension(mediaOutput(input), ext);
  const target = uniqueMediaOutput("拼接音频", ext, requested || undefined, "oaix-audio");
  for (const source of sources) assertNotSameSource(source.abs, target.abs);
  assertWritableTarget(target.abs);
  await mkdir(dirname(target.abs), { recursive: true });

  const filters: string[] = [];
  sources.forEach((source, index) => {
    filters.push(
      `[${index}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${index}]`
    );
  });
  filters.push(`${sources.map((_, index) => `[a${index}]`).join("")}concat=n=${sources.length}:v=0:a=1[aout]`);
  const args: string[] = [];
  for (const source of sources) args.push("-i", source.abs);
  args.push(
    "-filter_complex", filters.join(";"),
    "-map", "[aout]",
    ...codecArgs(format, 192),
    target.abs
  );
  await runFfmpeg(runtime, args, { timeout: 600_000 });
  let after = 0;
  try { after = (await stat(target.abs)).size; } catch { /* ignore */ }
  if (!after) throw new Error("拼接没有生成有效文件");
  const duration = sources.reduce((sum, source) => sum + source.probe.duration, 0);
  return {
    ok: true,
    skill: "audio",
    action: "concat",
    file: target.rel,
    path: displayPath(target.abs),
    download: downloadUrl(target.rel),
    bytes: after,
    size: formatBytes(after),
    inputs: sources.map((source) => source.rel),
    message: `已拼接 ${sources.length} 段音频，共 ${formatDuration(duration)}，保存在 outputs/。`,
  };
}

async function processAudioMix(runtime: MediaRuntime, input: Record<string, unknown>) {
  const paths = mediaPaths(input);
  if (paths.length < 2) {
    throw Object.assign(new Error("mix 至少需要两个音频路径，使用 paths 数组传入"), { code: "bad_request" });
  }
  const sources = await Promise.all(
    paths.map(async (path) => {
      const file = workspaceFilePath(path, true);
      if (mediaKind(file.abs) === "image" || mediaKind(file.abs) === "other") {
        throw Object.assign(new Error(`不是音频文件：${file.rel}`), { code: "bad_request" });
      }
      return { ...file, probe: await probeMedia(runtime, file.abs) };
    })
  );
  const withoutAudio = sources.find((source) => !source.probe.hasAudio);
  if (withoutAudio) throw Object.assign(new Error(`缺少音频流：${withoutAudio.rel}`), { code: "no_audio" });
  const requestedExt = extname(mediaOutput(input)).toLowerCase();
  const format = FORMATS.has(requestedExt.slice(1)) ? requestedExt.slice(1) : audioFormat(input, sources[0].probe);
  const ext = `.${format}`;
  const requested = withExtension(mediaOutput(input), ext);
  const target = uniqueMediaOutput("混合音频", ext, requested || undefined, "oaix-audio");
  for (const source of sources) assertNotSameSource(source.abs, target.abs);
  assertWritableTarget(target.abs);
  await mkdir(dirname(target.abs), { recursive: true });

  const args: string[] = [];
  for (const source of sources) args.push("-i", source.abs);
  const graph = `${sources.map((_, index) => `[${index}:a]`).join("")}amix=inputs=${sources.length}:duration=longest:dropout_transition=2:normalize=0[aout]`;
  args.push(
    "-filter_complex", graph,
    "-map", "[aout]",
    ...codecArgs(format, 192),
    target.abs
  );
  await runFfmpeg(runtime, args, { timeout: 600_000 });
  let after = 0;
  try { after = (await stat(target.abs)).size; } catch { /* ignore */ }
  if (!after) throw new Error("混合没有生成有效文件");
  return {
    ok: true,
    skill: "audio",
    action: "mix",
    file: target.rel,
    path: displayPath(target.abs),
    download: downloadUrl(target.rel),
    bytes: after,
    size: formatBytes(after),
    inputs: sources.map((source) => source.rel),
    message: `已混合 ${sources.length} 段音频，按最长轨对齐，保存在 outputs/。`,
  };
}

export async function processAudio(input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const runtime = mediaRuntime();
  if ("error" in runtime) return runtime;
  const action = actionFrom(input) as AudioAction;
  if (!AUDIO_ACTIONS.includes(action)) {
    return { error: `不支持的音频操作：${action}`, code: "bad_request" };
  }
  try {
    if (action === "concat") return await processAudioConcat(runtime, input);
    if (action === "mix") return await processAudioMix(runtime, input);

    const source = await ensureAudioSource(input);
    const probe = await probeMedia(runtime, source.abs);
    if (!probe.hasAudio) {
      return {
        error: "源文件没有音频流；若是视频，可先用 process_video extract_audio 提取音频。",
        code: "no_audio",
      };
    }

    const requestedExt = extname(mediaOutput(input)).toLowerCase();
    let ext = `.${audioFormat(input, probe)}`;
    let defaultName = outputLabel(action);
    if (action === "convert") {
      const requested = text(input.format).toLowerCase().replace(/^\./, "");
      const inferred = FORMATS.has(requestedExt.slice(1)) ? requestedExt.slice(1) : "";
      const format = requested || inferred;
      if (!format) return { error: "convert 需要指定目标 format，例如 mp3 / wav / m4a / flac", code: "bad_request" };
      if (!FORMATS.has(format)) return { error: `不支持的音频格式：${format}`, code: "bad_request" };
      ext = `.${format}`;
    } else if (!text(input.format) && FORMATS.has(requestedExt.slice(1))) {
      ext = requestedExt;
    }

    const requestedOutput = withExtension(mediaOutput(input), ext);
    const target = uniqueMediaOutput(defaultName, ext, requestedOutput || undefined, "oaix-audio");
    assertNotSameSource(source.abs, target.abs);
    assertWritableTarget(target.abs);
    await mkdir(dirname(target.abs), { recursive: true });

    {
      const format = ext.slice(1);
      const bitrate = numberValue(input.bitrate ?? input.kbps, 192, 16, 512);
      const args: string[] = [];

      if (action === "trim") {
        const range = trimRange(input, probe);
        args.push("-ss", String(range.start), "-i", source.abs, "-t", String(range.duration), ...codecArgs(format, bitrate));
      } else if (action === "convert") {
        args.push("-i", source.abs, ...codecArgs(format, bitrate));
      } else if (action === "volume") {
        const gainRaw = input.gainDb ?? input.gain_db ?? input.db;
        const multiplierRaw = input.volume ?? input.gain;
        if (gainRaw === undefined && multiplierRaw === undefined) {
          return { error: "volume 需要 volume（倍数，如 1.5）或 gainDb（分贝，如 6）", code: "bad_request" };
        }
        const filter = gainRaw !== undefined
          ? `volume=${numberValue(gainRaw, 0, -60, 60)}dB`
          : `volume=${numberValue(multiplierRaw, 1, 0, 20)}`;
        args.push("-i", source.abs, "-af", filter, ...codecArgs(format, bitrate));
      } else if (action === "normalize") {
        args.push("-i", source.abs, "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", ...codecArgs(format, bitrate));
      } else if (action === "fade") {
        const fadeIn = numberValue(input.fadeIn ?? input.inSec, 0, 0, 3600);
        const fadeOut = numberValue(input.fadeOut ?? input.outSec, 0, 0, 3600);
        if (!fadeIn && !fadeOut) return { error: "fade 需要 fadeIn 或 fadeOut 秒数", code: "bad_request" };
        const filters: string[] = [];
        if (fadeIn > 0) filters.push(`afade=t=in:st=0:d=${fadeIn}`);
        if (fadeOut > 0) filters.push(`afade=t=out:st=${Math.max(0, probe.duration - fadeOut)}:d=${fadeOut}`);
        args.push("-i", source.abs, "-af", filters.join(","), ...codecArgs(format, bitrate));
      } else if (action === "speed") {
        const speed = numberValue(input.speed ?? input.rate, 1.5, 0.25, 4);
        args.push("-i", source.abs, "-af", atempoChain(speed), ...codecArgs(format, bitrate));
      } else if (action === "sample_rate") {
        const rateRaw = input.sampleRate ?? input.sample_rate ?? input.rate_hz;
        const rate = Math.round(numberValue(rateRaw, 44100, 8000, 192000));
        args.push("-i", source.abs, "-ar", String(rate), ...codecArgs(format, bitrate));
      } else if (action === "channels") {
        const raw = text(input.channels ?? input.channel ?? input.mode, "stereo").toLowerCase();
        const channels = raw === "mono" || raw === "1" ? 1 : raw === "stereo" || raw === "2" ? 2 : Number(raw);
        if (channels !== 1 && channels !== 2) return { error: "channels 仅支持 mono(1) 或 stereo(2)", code: "bad_request" };
        args.push("-i", source.abs, "-ac", String(channels), ...codecArgs(format, bitrate));
      } else if (action === "compress") {
        args.push("-i", source.abs, ...codecArgs(format, bitrate));
      } else if (action === "denoise") {
        const nf = numberValue(input.nf ?? input.noiseFloor, -25, -80, -5);
        args.push("-i", source.abs, "-af", `afftdn=nf=${nf}`, ...codecArgs(format, bitrate));
      } else {
        return { error: `不支持的音频操作：${action}`, code: "bad_request" };
      }

      args.push(target.abs);
      const result = await runFfmpeg(runtime, args, { timeout: 600_000 });
      let after = 0;
      try { after = (await stat(target.abs)).size; } catch { /* ignore */ }
      if (!after) {
        return {
          error: "音频处理没有生成有效文件",
          code: "empty_output",
          detail: (result.stderr || "").slice(-500) || undefined,
        };
      }
      const before = (await stat(source.abs)).size;
      let outputDuration = probe.duration;
      try { outputDuration = (await probeMedia(runtime, target.abs)).duration || probe.duration; } catch { /* ignore */ }
      return {
        ok: true,
        skill: "audio",
        action,
        file: target.rel,
        path: displayPath(target.abs),
        download: downloadUrl(target.rel),
        bytes: after,
        beforeBytes: before,
        size: formatBytes(after),
        durationSec: outputDuration ? Math.round(outputDuration * 10) / 10 : undefined,
        message: `已${outputLabel(action)}：${formatBytes(before)} → ${formatBytes(after)}${outputDuration ? `，时长 ${formatDuration(Math.round(outputDuration * 10) / 10)}` : ""}，保存在 outputs/。`,
      };
    }
  } catch (err) {
    return errorResult(err, action);
  }
}
