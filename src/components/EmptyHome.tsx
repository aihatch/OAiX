import React, { useEffect, useState } from "react";
import { useProfile } from "../config/profile";
import { useRuntimeBridge } from "../runtime/bridge";
import {
  MAX_HOME_SUGGESTIONS,
  loadHomeSuggestions,
  newSuggestionId,
  resetHomeSuggestions,
  saveHomeSuggestions,
  type HomeSuggestion,
} from "../config/homeSuggestions";
import Icon from "./icons";
import { ConfirmDialog } from "./Dialog";
import SuggestionDialog from "./SuggestionDialog";

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 5) return "夜深了";
  if (hour < 12) return "上午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

export default function EmptyHome() {
  const { sendText, isExecuting } = useRuntimeBridge();
  const { profile } = useProfile();
  const [items, setItems] = useState<HomeSuggestion[]>(loadHomeSuggestions);
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<{ mode: "create" | "edit"; initial?: HomeSuggestion } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<HomeSuggestion | null>(null);
  const [resetOpen, setResetOpen] = useState(false);

  useEffect(() => {
    saveHomeSuggestions(items);
  }, [items]);

  const update = (next: HomeSuggestion[]) => {
    setItems(next);
  };

  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    [next[index], next[target]] = [next[target], next[index]];
    update(next);
  };

  const saveItem = (value: Omit<HomeSuggestion, "id">) => {
    if (!dialog) return;
    if (dialog.mode === "edit" && dialog.initial) {
      update(items.map((item) => (item.id === dialog.initial?.id ? { ...item, ...value } : item)));
    } else {
      update([...items, { ...value, id: newSuggestionId() }]);
      setEditing(true);
    }
    setDialog(null);
  };

  return (
    <div className="oaix-empty">
      <div className="oaix-hello">
        <h1>
          {greeting()}，<span>{profile.name}</span>
        </h1>
        <p>今天想让 OAiX 帮你做点什么？</p>
      </div>

      <div className="oaix-suggest-toolbar">
        <span className="oaix-suggest-label">常用功能</span>
        <div className="oaix-suggest-actions">
          {editing && (
            <button type="button" className="oaix-suggest-text-btn" onClick={() => setResetOpen(true)}>
              恢复默认
            </button>
          )}
          <button
            type="button"
            className={`oaix-suggest-customize${editing ? " is-active" : ""}`}
            onClick={() => setEditing((value) => !value)}
          >
            <Icon name={editing ? "check" : "edit"} size={13} />
            {editing ? "完成" : "自定义"}
          </button>
        </div>
      </div>

      <div className="oaix-suggest-grid">
        {items.map((item, index) => (
          <div key={item.id} className={`oaix-suggest-card${editing ? " is-editing" : ""}`}>
            <button
              type="button"
              className="oaix-suggest-main"
              disabled={!editing && isExecuting}
              onClick={() => (editing ? setDialog({ mode: "edit", initial: item }) : sendText(item.prompt))}
            >
              <span className="oaix-suggest-icon">
                <Icon name={item.icon} size={25} />
              </span>
              <span className="oaix-suggest-title">{item.title}</span>
              {item.desc && <span className="oaix-suggest-desc">{item.desc}</span>}
            </button>
            {editing && (
              <div className="oaix-suggest-tools">
                <button
                  type="button"
                  aria-label="上移"
                  title="上移"
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <Icon name="chevron" size={14} className="is-up" />
                </button>
                <button
                  type="button"
                  aria-label="下移"
                  title="下移"
                  disabled={index === items.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <Icon name="chevron" size={14} />
                </button>
                <button
                  type="button"
                  aria-label="编辑"
                  title="编辑"
                  onClick={() => setDialog({ mode: "edit", initial: item })}
                >
                  <Icon name="edit" size={14} />
                </button>
                <button
                  type="button"
                  className="is-danger"
                  aria-label="删除"
                  title={items.length <= 1 ? "至少保留一个快捷任务" : "删除"}
                  disabled={items.length <= 1}
                  onClick={() => setDeleteTarget(item)}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            )}
          </div>
        ))}

        {editing && (
          <button
            type="button"
            className="oaix-suggest-card is-add"
            disabled={items.length >= MAX_HOME_SUGGESTIONS}
            onClick={() => setDialog({ mode: "create" })}
          >
            <span className="oaix-suggest-add-ico">
              <Icon name="plus" size={20} />
            </span>
            <span className="oaix-suggest-title">
              {items.length >= MAX_HOME_SUGGESTIONS ? `已达到 ${MAX_HOME_SUGGESTIONS} 个上限` : "添加快捷任务"}
            </span>
            <span className="oaix-suggest-desc">自定义标题、说明、图标与提示词</span>
          </button>
        )}
      </div>

      <SuggestionDialog
        open={Boolean(dialog)}
        mode={dialog?.mode ?? "create"}
        initial={dialog?.initial}
        onSubmit={saveItem}
        onCancel={() => setDialog(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除快捷任务"
        message={
          deleteTarget
            ? `确定删除「${deleteTarget.title}」？只会移除首页入口，不影响已有会话。`
            : undefined
        }
        confirmLabel="删除"
        danger
        onConfirm={() => {
          if (!deleteTarget) return;
          update(items.filter((item) => item.id !== deleteTarget.id));
          setDeleteTarget(null);
        }}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmDialog
        open={resetOpen}
        title="恢复默认快捷任务"
        message="会覆盖当前自定义的快捷任务，恢复为 6 个默认入口。"
        confirmLabel="恢复默认"
        onConfirm={() => {
          update(resetHomeSuggestions());
          setResetOpen(false);
          setEditing(true);
        }}
        onCancel={() => setResetOpen(false)}
      />
    </div>
  );
}
