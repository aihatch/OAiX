import React, { useEffect, useRef, useState } from "react";
import { isImeNativeEvent, useImeGuard } from "../lib/ime";
import Icon from "./icons";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "确认",
  cancelLabel = "取消",
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
      if (event.key === "Enter" && !busy && !isImeNativeEvent(event)) onConfirm();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onCancel, onConfirm]);

  if (!open) return null;
  return (
    <div className="oaix-dialog-backdrop" onClick={onCancel}>
      <div
        className="oaix-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="oaix-dialog-head">
          <span className={`oaix-dialog-ico${danger ? " is-danger" : ""}`}>
            <Icon name={danger ? "warning" : "info"} size={19} />
          </span>
          <div>
            <b>{title}</b>
            {message && <p>{message}</p>}
          </div>
        </div>
        <div className="oaix-dialog-actions">
          <button type="button" className="oaix-settings-btn" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`oaix-settings-btn${danger ? " danger" : " primary"}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? "处理中…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

interface TextDialogProps {
  open: boolean;
  title: string;
  label?: string;
  initialValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  busy?: boolean;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

export function TextDialog({
  open,
  title,
  label,
  initialValue = "",
  placeholder,
  confirmLabel = "保存",
  busy = false,
  onSubmit,
  onCancel,
}: TextDialogProps) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    setValue(initialValue);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [open, initialValue]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        if (!busy && value.trim()) onSubmit(value.trim());
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, value, onCancel, onSubmit]);

  if (!open) return null;
  const submit = () => {
    if (!busy && value.trim()) onSubmit(value.trim());
  };

  return (
    <div className="oaix-dialog-backdrop" onClick={onCancel}>
      <div
        className="oaix-dialog is-editor"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="oaix-dialog-head">
          <span className="oaix-dialog-ico">
            <Icon name="edit" size={19} />
          </span>
          <div>
            <b>{title}</b>
            {label && <p>{label}</p>}
          </div>
        </div>
        <textarea
          ref={inputRef}
          className="oaix-dialog-textarea"
          value={value}
          placeholder={placeholder}
          onChange={(event) => setValue(event.target.value)}
        />
        <div className="oaix-dialog-hint">⌘ + Enter 保存并重发</div>
        <div className="oaix-dialog-actions">
          <button type="button" className="oaix-settings-btn" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className="oaix-settings-btn primary"
            onClick={submit}
            disabled={busy || !value.trim()}
          >
            {busy ? "处理中…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

interface PromptDialogProps {
  open: boolean;
  title: string;
  label?: string;
  initialValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  busy?: boolean;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

export function PromptDialog({
  open,
  title,
  label,
  initialValue = "",
  placeholder,
  confirmLabel = "保存",
  busy = false,
  onSubmit,
  onCancel,
}: PromptDialogProps) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const { compositionHandlers, isImeKey } = useImeGuard();

  useEffect(() => {
    if (!open) return;
    setValue(initialValue);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [open, initialValue]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;
  const submit = () => {
    if (!busy && value.trim()) onSubmit(value.trim());
  };

  return (
    <div className="oaix-dialog-backdrop" onClick={onCancel}>
      <div
        className="oaix-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="oaix-dialog-head">
          <span className="oaix-dialog-ico">
            <Icon name="file" size={19} />
          </span>
          <div>
            <b>{title}</b>
            {label && <p>{label}</p>}
          </div>
        </div>
        <input
          ref={inputRef}
          className="oaix-dialog-input"
          value={value}
          placeholder={placeholder}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || isImeKey(event)) return;
            submit();
          }}
          {...compositionHandlers}
        />
        <div className="oaix-dialog-actions">
          <button type="button" className="oaix-settings-btn" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className="oaix-settings-btn primary"
            onClick={submit}
            disabled={busy || !value.trim()}
          >
            {busy ? "处理中…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
