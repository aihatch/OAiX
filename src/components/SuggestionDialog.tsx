import React, { useEffect, useRef, useState } from "react";
import { isImeNativeEvent } from "../lib/ime";
import Icon, { type IconName } from "./icons";
import type { HomeSuggestion } from "../config/homeSuggestions";
import { SUGGESTION_ICONS } from "../config/homeSuggestions";

const ICON_LABELS: Partial<Record<IconName, string>> = {
  spark: "灵感",
  presentation: "演示",
  pdf: "文档",
  trash: "清理",
  record: "录屏",
  code: "代码",
  power: "启动",
  search: "搜索",
  folder: "文件夹",
  book: "知识",
  terminal: "终端",
  image: "图片",
  grid: "应用",
  chat: "对话",
  monitor: "桌面",
  model: "模型",
  skills: "技能",
  mcp: "MCP",
  automation: "自动化",
  file: "文件",
};

interface SuggestionDialogProps {
  open: boolean;
  mode: "create" | "edit";
  initial?: HomeSuggestion;
  onSubmit: (value: Omit<HomeSuggestion, "id">) => void;
  onCancel: () => void;
}

export default function SuggestionDialog({ open, mode, initial, onSubmit, onCancel }: SuggestionDialogProps) {
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [prompt, setPrompt] = useState("");
  const [icon, setIcon] = useState<IconName>("spark");
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setTitle(initial?.title ?? "");
    setDesc(initial?.desc ?? "");
    setPrompt(initial?.prompt ?? "");
    setIcon(initial?.icon ?? "spark");
    const timer = window.setTimeout(() => {
      titleRef.current?.focus();
      titleRef.current?.select();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [open, initial]);

  const valid = Boolean(title.trim() && prompt.trim());

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !isImeNativeEvent(event)) {
        event.preventDefault();
        if (valid) {
          onSubmit({ title: title.trim(), desc: desc.trim(), prompt: prompt.trim(), icon });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, valid, title, desc, prompt, icon, onSubmit, onCancel]);

  if (!open) return null;
  const submit = () => {
    if (valid) onSubmit({ title: title.trim(), desc: desc.trim(), prompt: prompt.trim(), icon });
  };

  return (
    <div className="oaix-dialog-backdrop" onClick={onCancel}>
      <div
        className="oaix-dialog is-suggestion"
        role="dialog"
        aria-modal="true"
        aria-label={mode === "create" ? "添加快捷任务" : "编辑快捷任务"}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="oaix-dialog-head">
          <span className="oaix-dialog-ico">
            <Icon name={mode === "create" ? "plus" : "edit"} size={19} />
          </span>
          <div>
            <b>{mode === "create" ? "添加快捷任务" : "编辑快捷任务"}</b>
            <p>卡片会显示在对话首页，点击后把提示词发送给 OAiX。</p>
          </div>
        </div>

        <div className="oaix-suggestion-form">
          <label className="oaix-suggestion-field">
            <span>标题</span>
            <input
              ref={titleRef}
              value={title}
              maxLength={40}
              placeholder="例如：整理今天的会议纪要"
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label className="oaix-suggestion-field">
            <span>副标题</span>
            <input
              value={desc}
              maxLength={40}
              placeholder="例如：提取结论与待办"
              onChange={(event) => setDesc(event.target.value)}
            />
          </label>
          <label className="oaix-suggestion-field">
            <span>点击后发送的提示词</span>
            <textarea
              value={prompt}
              maxLength={1000}
              rows={4}
              placeholder="写清楚目标、范围和输出格式，点击卡片时会原样发送。"
              onChange={(event) => setPrompt(event.target.value)}
            />
          </label>
          <div className="oaix-suggestion-field">
            <span>图标</span>
            <div className="oaix-suggestion-icons" role="group" aria-label="选择图标">
              {SUGGESTION_ICONS.map((name) => (
                <button
                  key={name}
                  type="button"
                  className={name === icon ? "is-selected" : ""}
                  aria-label={`图标：${ICON_LABELS[name] ?? name}`}
                  aria-pressed={name === icon}
                  title={ICON_LABELS[name] ?? name}
                  onClick={() => setIcon(name)}
                >
                  <Icon name={name} size={18} />
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="oaix-dialog-hint">标题和提示词必填 · ⌘ + Enter 保存</div>
        <div className="oaix-dialog-actions">
          <button type="button" className="oaix-settings-btn" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="oaix-settings-btn primary" onClick={submit} disabled={!valid}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
