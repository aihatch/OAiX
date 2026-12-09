import { Hono } from "hono";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { transcribeAudioToText } from "../agent/tools/systemSkills";

export const speechRoute = new Hono();

const MAX_AUDIO_BYTES = 18 * 1024 * 1024;

/**
 * 输入框短录音的本地转写。
 *
 * 前端只在桌面端录音，把 16k 以内的音频以 base64 传到本地 sidecar；
 * sidecar 用系统 Speech.framework 做 on-device 转写，音频与文本都不离开本机。
 */
speechRoute.post("/api/speech/transcribe", async (c) => {
  if (process.platform !== "darwin") {
    return c.json({ error: "本地语音转写目前仅支持 macOS", code: "unsupported" }, 501);
  }
  const declared = Number(c.req.header("content-length") || 0);
  if (declared > MAX_AUDIO_BYTES * 1.6) {
    return c.json({ error: "录音太大，请缩短到 60 秒以内", code: "too_large" }, 413);
  }
  let body: { audio?: string; mime?: string; locale?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "录音数据格式不正确", code: "bad_request" }, 400);
  }
  const audio = typeof body.audio === "string" ? body.audio.replace(/^data:[^;]+;base64,/, "") : "";
  if (!audio) return c.json({ error: "没有收到录音", code: "bad_request" }, 400);

  const buffer = Buffer.from(audio, "base64");
  if (!buffer.length) return c.json({ error: "录音为空", code: "bad_request" }, 400);
  if (buffer.length > MAX_AUDIO_BYTES) {
    return c.json({ error: "录音太大，请缩短到 60 秒以内", code: "too_large" }, 413);
  }

  const mime = (body.mime || "audio/webm").split(";")[0].trim().toLowerCase();
  const ext =
    mime.includes("mp4") || mime.includes("aac") ? "m4a"
      : mime.includes("wav") ? "wav"
        : mime.includes("ogg") ? "ogg"
          : mime.includes("mp3") || mime.includes("mpeg") ? "mp3"
            : "webm";
  const dir = join(homedir(), "Library", "Caches", "OAiX", "speech", "uploads");
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
  await writeFile(file, buffer);

  try {
    const text = await transcribeAudioToText(file, body.locale?.trim() || "zh-CN");
    if (!text) {
      return c.json({ error: "没有识别到语音，再试一次", code: "empty" }, 422);
    }
    return c.json({
      text,
      characters: text.length,
      engine: "macOS Speech（本地）",
    });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : "本地语音转写失败", code: "speech_failed" },
      500
    );
  } finally {
    await unlink(file).catch(() => undefined);
  }
});
