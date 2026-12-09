import { apiFetch } from "../desktop/endpoint";

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      resolve(result.replace(/^data:[^;]+;base64,/, ""));
    };
    reader.onerror = () => reject(new Error("无法读取录音"));
    reader.readAsDataURL(blob);
  });
}

/**
 * 把输入框短录音交给本地 sidecar 转写。
 * 桌面端 macOS 使用系统 Speech.framework 的 on-device 识别，音频不出本机。
 */
export async function transcribeSpeechLocally(blob: Blob): Promise<string> {
  const audio = await blobToBase64(blob);
  const response = await apiFetch("/api/speech/transcribe", {
    method: "POST",
    body: JSON.stringify({
      audio,
      mime: blob.type || "audio/webm",
      locale: "zh-CN",
    }),
  });
  const data = (await response.json().catch(() => ({}))) as {
    text?: string;
    error?: string;
  };
  if (!response.ok) {
    throw new Error(data.error || "本地语音转写失败");
  }
  return (data.text || "").trim();
}
