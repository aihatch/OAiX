import React, { useEffect, useRef, useState } from "react";
import { useImeGuard } from "../lib/ime";
import { useRuntimeBridge } from "../runtime/bridge";
import { fetchRemoteConfig } from "../config/modelConfig";
import { transcribeSpeechLocally } from "../config/speech";
import {
  attachmentPrompt,
  formatAttachmentSize,
  uploadAttachments,
  type AttachmentView,
} from "../config/attachments";
import {
  getEngineState,
  isDesktop,
  resetAgentEndpoint,
  subscribeEngineState,
  type EngineState,
} from "../desktop/endpoint";
import {
  DESKTOP_DEFAULTS,
  fetchDesktopSettings,
  patchDesktopSettings,
  type DesktopSettings,
} from "../config/desktopSettings";
import Icon from "./icons";
import SkillPanel from "./SkillPanel";
import type { SettingsFocus, SettingsTab } from "../settings/SettingsPanel";

interface ComposerProps {
  onOpenSettings?: (tab?: SettingsTab, focus?: SettingsFocus) => void;
}

interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onresult: ((event: any) => void) | null;
}

type BrowserSpeechCtor = new () => BrowserSpeechRecognition;

function speechRecognitionCtor(): BrowserSpeechCtor | undefined {
  const scope = window as unknown as {
    SpeechRecognition?: BrowserSpeechCtor;
    webkitSpeechRecognition?: BrowserSpeechCtor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

export default function Composer({ onOpenSettings }: ComposerProps) {
  const {
    sendText,
    fillInput,
    store,
    isExecuting,
    cancelGeneration,
    removeQueued,
    clearQueue,
    resumeQueue,
  } = useRuntimeBridge();
  const value = store((s) => s.composerValue);
  const queue = store((s) => s.queue);
  const isCancelling = store((s) => s.isCancelling);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { compositionHandlers, isImeKey } = useImeGuard();
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [toast, setToast] = useState("");
  const [modelName, setModelName] = useState("本地模型");
  const [attachments, setAttachments] = useState<AttachmentView[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const [engine, setEngine] = useState<EngineState>(getEngineState());
  const [dictating, setDictating] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [desktopMode, setDesktopMode] = useState<DesktopSettings["mode"]>(DESKTOP_DEFAULTS.mode);
  const [modeBusy, setModeBusy] = useState(false);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const dictationTimerRef = useRef<number | null>(null);
  const dictationTextRef = useRef("");
  const dictationFailedRef = useRef(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recorderStreamRef = useRef<MediaStream | null>(null);
  const recorderChunksRef = useRef<Blob[]>([]);
  const recorderCancelRef = useRef(false);

  useEffect(
    () => () => {
      if (dictationTimerRef.current) window.clearTimeout(dictationTimerRef.current);
      recognitionRef.current?.abort();
      recognitionRef.current = null;
      recorderCancelRef.current = true;
      if (recorderRef.current?.state === "recording") recorderRef.current.stop();
      recorderStreamRef.current?.getTracks().forEach((track) => track.stop());
      recorderStreamRef.current = null;
    },
    []
  );

  useEffect(() => subscribeEngineState(setEngine), []);

  useEffect(() => {
    if (!isDesktop()) return;
    const refresh = () => {
      fetchDesktopSettings()
        .then((settings) => setDesktopMode(settings.mode))
        .catch(() => undefined);
    };
    refresh();
    window.addEventListener("oaix:desktop-settings", refresh);
    const onModeError = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      setToast(detail?.message || "切换使用方式失败，请检查本地引擎");
    };
    window.addEventListener("oaix:mode-error", onModeError);
    return () => {
      window.removeEventListener("oaix:desktop-settings", refresh);
      window.removeEventListener("oaix:mode-error", onModeError);
    };
  }, []);

  async function toggleDesktopMode() {
    if (!isDesktop() || modeBusy) return;
    const previous = desktopMode;
    const mode: DesktopSettings["mode"] = desktopMode === "local" ? "chat" : "local";
    setDesktopMode(mode);
    setModeBusy(true);
    try {
      const next = await patchDesktopSettings({ mode });
      setDesktopMode(next.mode);
      window.dispatchEvent(new CustomEvent("oaix:desktop-settings", { detail: next }));
    } catch {
      setDesktopMode(previous);
      setToast("切换使用方式失败，请检查本地引擎");
    } finally {
      setModeBusy(false);
    }
  }

  useEffect(() => {
    const refresh = () => {
      fetchRemoteConfig()
        .then((config) => config.model && setModelName(config.model))
        .catch(() => undefined);
    };
    refresh();
    window.addEventListener("oaix:model-config", refresh);
    return () => window.removeEventListener("oaix:model-config", refresh);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  function insertDictation(text: string) {
    const clean = text.trim();
    if (!clean) {
      setToast("没有识别到语音，再试一次");
      return;
    }
    const current = store.getState().composerValue;
    const element = inputRef.current;
    const start = element?.selectionStart ?? current.length;
    const end = element?.selectionEnd ?? current.length;
    const next = `${current.slice(0, start)}${clean}${current.slice(end)}`;
    fillInput(next);
    const caret = start + clean.length;
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(caret, caret);
    });
    setToast("语音已转为文字");
  }

  function stopLocalDictation() {
    if (dictationTimerRef.current) window.clearTimeout(dictationTimerRef.current);
    dictationTimerRef.current = null;
    if (recorderRef.current?.state === "recording") {
      recorderRef.current.stop();
    }
    setDictating(false);
  }

  async function startLocalDictation(): Promise<boolean> {
    if (
      !isDesktop() ||
      !/Mac/i.test(navigator.userAgent) ||
      typeof MediaRecorder === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, sampleRate: 16000, echoCancellation: true, noiseSuppression: true },
      });
      const candidates = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
      const mimeType = candidates.find((type) => MediaRecorder.isTypeSupported(type)) || "";
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;
      recorderStreamRef.current = stream;
      recorderChunksRef.current = [];
      recorderCancelRef.current = false;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recorderChunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        setDictating(false);
        setTranscribing(false);
        setToast("录音失败，请检查麦克风权限");
        stream.getTracks().forEach((track) => track.stop());
        recorderStreamRef.current = null;
        recorderRef.current = null;
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        recorderStreamRef.current = null;
        recorderRef.current = null;
        setDictating(false);
        if (recorderCancelRef.current) {
          recorderCancelRef.current = false;
          recorderChunksRef.current = [];
          return;
        }
        const blob = new Blob(recorderChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        recorderChunksRef.current = [];
        if (blob.size < 2000) {
          setToast("录音太短，再说一次");
          return;
        }
        setTranscribing(true);
        setToast("正在本地转写…");
        transcribeSpeechLocally(blob)
          .then((text) => insertDictation(text))
          .catch((err) => setToast(err instanceof Error ? err.message : "本地语音转写失败"))
          .finally(() => setTranscribing(false));
      };

      recorder.start();
      setDictating(true);
      setToast("正在本地录音…再次点击麦克风结束");
      dictationTimerRef.current = window.setTimeout(() => {
        stopLocalDictation();
        setToast("语音输入已到 60 秒上限");
      }, 60_000);
      return true;
    } catch {
      setToast("无法使用麦克风，请在系统设置允许 OAiX 录音");
      return true;
    }
  }

  function speechErrorMessage(code?: string): string {
    if (code === "not-allowed" || code === "service-not-allowed") {
      return "请在系统设置允许 OAiX 语音识别，并开启听写";
    }
    if (code === "audio-capture") return "没有找到可用的麦克风";
    if (code === "no-speech") return "没有听到语音，再试一次";
    if (code === "network") return "语音识别服务不可用，请检查网络或系统听写";
    if (code === "aborted") return "语音输入已取消";
    return "语音识别失败，请检查麦克风与系统听写设置";
  }

  function startDictation() {
    const Ctor = speechRecognitionCtor();
    if (!Ctor) {
      setToast("当前环境不支持语音听写，请使用 Chrome 或开启系统听写");
      return;
    }
    const recognition = new Ctor();
    recognition.lang = "zh-CN";
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    dictationTextRef.current = "";
    dictationFailedRef.current = false;
    recognitionRef.current = recognition;

    recognition.onstart = () => {
      setDictating(true);
      setToast("正在听…再次点击麦克风结束");
      dictationTimerRef.current = window.setTimeout(() => {
        recognition.stop();
        setToast("语音输入已到 60 秒上限");
      }, 60_000);
    };
    recognition.onresult = (event) => {
      let text = "";
      for (let index = 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result?.isFinal) text += result[0]?.transcript ?? "";
      }
      if (text) dictationTextRef.current += text;
    };
    recognition.onerror = (event) => {
      if (dictationTimerRef.current) window.clearTimeout(dictationTimerRef.current);
      dictationTimerRef.current = null;
      dictationFailedRef.current = true;
      setDictating(false);
      setToast(speechErrorMessage(event.error));
    };
    recognition.onend = () => {
      if (dictationTimerRef.current) window.clearTimeout(dictationTimerRef.current);
      dictationTimerRef.current = null;
      const failed = dictationFailedRef.current;
      recognitionRef.current = null;
      setDictating(false);
      dictationFailedRef.current = false;
      if (!failed) insertDictation(dictationTextRef.current);
      dictationTextRef.current = "";
    };

    try {
      recognition.start();
      setDictating(true);
    } catch {
      if (dictationTimerRef.current) window.clearTimeout(dictationTimerRef.current);
      dictationTimerRef.current = null;
      recognitionRef.current = null;
      setDictating(false);
      setToast("无法启动语音识别，请检查系统权限");
    }
  }

  function stopDictation() {
    if (recorderRef.current?.state === "recording") {
      stopLocalDictation();
      return;
    }
    recognitionRef.current?.stop();
    setDictating(false);
  }

  function toggleDictation() {
    if (transcribing) return;
    if (dictating) {
      stopDictation();
      return;
    }
    void startLocalDictation().then((started) => {
      if (!started) startDictation();
    });
  }

  const addFiles = async (files: File[]) => {
    if (!files.length || uploading) return;
    const room = 6 - attachments.length;
    if (room <= 0) {
      setToast("一次最多添加 6 个附件");
      return;
    }
    const picked = files.slice(0, room);
    const tooLarge = picked.find((file) => file.size > 30 * 1024 * 1024);
    if (tooLarge) {
      setToast(`「${tooLarge.name}」超过 30MB`);
      return;
    }
    setUploading(true);
    try {
      const uploaded = await uploadAttachments(picked);
      setAttachments((prev) => [...prev, ...uploaded].slice(0, 6));
    } catch (err) {
      setToast(err instanceof Error ? err.message : "附件上传失败");
    } finally {
      setUploading(false);
    }
  };

  const submit = () => {
    const text = value.trim();
    if ((!text && !attachments.length) || uploading || dictating) return;
    const combined = [text, attachmentPrompt(attachments)].filter(Boolean).join("\n\n");
    const label = text || `附件：${attachments.map((item) => item.name).join("、")}`;
    sendText(combined, label);
    setAttachments([]);
    setSkillsOpen(false);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter") {
      // 输入法合成中（含刚确认上屏的那一下）回车只用于选词，不发送。
      if (isImeKey(event)) return;
      if (event.shiftKey) return;
      event.preventDefault();
      if (skillsOpen) return;
      submit();
      return;
    }
    if (event.key === "Escape") setSkillsOpen(false);
  };

  const slashQuery = skillsOpen && value.startsWith("/") ? value.slice(1).trim() : "";

  return (
    <div className="oaix-composer-wrap">
      {skillsOpen && (
        <SkillPanel
          query={slashQuery}
          onClose={() => setSkillsOpen(false)}
          onPick={(item) => {
            fillInput(`/${item.command ?? item.key} `);
            setSkillsOpen(false);
            inputRef.current?.focus();
          }}
        />
      )}

      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          void addFiles(files);
        }}
      />

      {queue.length > 0 && (
        <div className="oaix-queue-panel" aria-label="排队中的任务">
          <div className="oaix-queue-head">
            <Icon name="clock" size={14} />
            <b>{isExecuting ? "排队中" : "待继续"}</b>
            <span>{queue.length}</span>
            <div className="oaix-queue-actions">
              {!isExecuting && (
                <button type="button" className="is-resume" onClick={resumeQueue}>
                  继续执行
                </button>
              )}
              <button type="button" onClick={clearQueue}>
                清空
              </button>
            </div>
          </div>
          <div className="oaix-queue-items">
            {queue.map((item, index) => (
              <div className="oaix-queue-item" key={item.id}>
                <span className="oaix-queue-index">{index + 1}</span>
                <span className="oaix-queue-text" title={item.label}>
                  {item.label}
                </span>
                <button
                  type="button"
                  aria-label={`移除排队任务 ${index + 1}`}
                  onClick={() => removeQueued(item.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {attachments.length > 0 && (
        <div className="oaix-attachment-list">
          {attachments.map((item) => (
            <span key={item.file} className="oaix-attachment-chip" title={item.path}>
              <Icon name="file" size={15} />
              <b>{item.name}</b>
              <em>{formatAttachmentSize(item.size)}</em>
              <button
                type="button"
                aria-label={`移除 ${item.name}`}
                onClick={() =>
                  setAttachments((prev) => prev.filter((file) => file.file !== item.file))
                }
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <div
        className={`oaix-composer${composerFocused ? " is-focused" : ""}${
          skillsOpen ? " is-skill-open" : ""
        }${dragActive ? " is-dragging" : ""}`}
        onFocusCapture={() => setComposerFocused(true)}
        onBlurCapture={(event) => {
          const next = event.relatedTarget as Node | null;
          if (!next || !event.currentTarget.contains(next)) setComposerFocused(false);
        }}
        onMouseDown={(event) => {
          const target = event.target as HTMLElement;
          if (target.closest("textarea, input, button, a, select, label, [role='button']")) return;
          event.preventDefault();
          inputRef.current?.focus();
        }}
        onDragEnter={(event) => {
          event.preventDefault();
          setDragActive(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={(event) => {
          if (event.currentTarget === event.target) setDragActive(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragActive(false);
          void addFiles(Array.from(event.dataTransfer.files ?? []));
        }}
      >
        <textarea
          ref={inputRef}
          rows={2}
          value={value}
          placeholder="输入指令，或输入 / 调用技能…"
          onChange={(event) => {
            const next = event.target.value;
            fillInput(next);
            const slashQuery = next.startsWith("/") && !next.includes(" ") && !next.includes("\n");
            setSkillsOpen(slashQuery);
          }}
          onKeyDown={onKeyDown}
          {...compositionHandlers}
        />

        <div className="oaix-composer-tools">
          <button
            type="button"
            className="oaix-icon-btn"
            title={uploading ? "正在上传附件…" : "添加附件"}
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
          >
            <Icon name={uploading ? "clock" : "paperclip"} size={19} />
          </button>

          <span className="oaix-tool-sep" />

          <button
            type="button"
            className={`oaix-composer-skill${skillsOpen ? " is-active" : ""}`}
            onClick={() => setSkillsOpen((open) => !open)}
          >
            <Icon name="skills" size={18} />
            技能
          </button>

          <button
            type="button"
            className={`oaix-composer-local${desktopMode === "local" ? " is-local" : ""}`}
            onClick={() => void toggleDesktopMode()}
            disabled={!isDesktop() || modeBusy}
            title={
              desktopMode === "local"
                ? "当前允许读写本机与执行授权操作，点击切换到对话模式"
                : "当前只对话、不操作本机，点击切换到本地电脑"
            }
          >
            <Icon name={desktopMode === "local" ? "terminal" : "chat"} size={16} />
            {desktopMode === "local" ? "本地电脑" : "对话模式"}
          </button>

          <button
            type="button"
            className={`oaix-composer-mic${dictating ? " is-listening" : ""}${transcribing ? " is-transcribing" : ""}`}
            title={transcribing ? "正在本地转写" : dictating ? "结束录音" : "语音输入（本地转写）"}
            aria-label={transcribing ? "正在本地转写" : dictating ? "停止语音输入" : "语音输入"}
            aria-pressed={dictating}
            disabled={isExecuting || uploading || transcribing}
            onClick={toggleDictation}
          >
            <Icon name="mic" size={20} />
          </button>

          {isExecuting && (
            <button
              type="button"
              className="oaix-composer-stop"
              disabled={isCancelling}
              onClick={cancelGeneration}
              title="停止当前生成，队列中的下一条会继续执行"
            >
              <Icon name="stop" size={15} />
              {isCancelling ? "停止中" : "停止"}
            </button>
          )}

          <button
            type="button"
            className="oaix-send"
            disabled={uploading || dictating || (!value.trim() && !attachments.length)}
            onClick={submit}
            aria-label={isExecuting ? "加入队列并发送" : "发送"}
            title={isExecuting ? "当前正在生成，发送后会加入队列" : "发送"}
          >
            <Icon name={uploading ? "clock" : "send"} size={19} />
          </button>
        </div>
      </div>

      <div className="oaix-composer-status">
        <span
          className={`oaix-dot${
            engine === "ready" ? " online" : engine === "failed" ? " offline" : " connecting"
          }`}
        />
        {engine === "ready" && "本地引擎已就绪"}
        {engine === "connecting" && "本地引擎启动中…"}
        {engine === "failed" && (
          <>
            本地引擎未就绪
            <button
              type="button"
              className="oaix-engine-retry"
              onClick={() => {
                resetAgentEndpoint();
                window.location.reload();
              }}
            >
              重试
            </button>
          </>
        )}
        <span className="sep">·</span>
        <Icon name="model" size={14} />
        <span>{modelName}</span>
        <span className="sep">·</span>
        <Icon name="shield" size={14} />
        操作按权限策略执行
        {isExecuting && (
          <>
            <span className="sep">·</span>
            <span className="oaix-run-state">
              {isCancelling
                ? "正在停止生成…"
                : queue.length > 0
                  ? `执行中 · 已排队 ${queue.length}`
                  : "正在生成，可随时停止"}
            </span>
          </>
        )}
      </div>

      {toast && <div className="oaix-toast">{toast}</div>}
    </div>
  );
}
