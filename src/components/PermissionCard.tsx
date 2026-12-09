import React, { useEffect, useMemo, useState } from "react";
import { usePermissionStore, type PermissionRequest } from "../runtime/permissions";
import { resolvePermission } from "../desktop/permission";
import Icon from "./icons";

const RISK_LABEL: Record<PermissionRequest["risk"], string> = {
  R0: "只读",
  R1: "可逆写入",
  R2: "中风险",
  R3: "高风险",
  R4: "红线",
};

function formatPreview(preview: unknown): string {
  if (preview === undefined || preview === null) return "";
  if (typeof preview === "string") return preview;
  try {
    return JSON.stringify(preview, null, 2);
  } catch {
    return String(preview);
  }
}

export default function PermissionCard() {
  const pending = usePermissionStore((state) => state.pending);
  const remove = usePermissionStore((state) => state.remove);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmedRisk, setConfirmedRisk] = useState(false);

  const request = pending[0];
  const requestId = request?.id;

  useEffect(() => {
    setConfirmedRisk(false);
    setError("");
  }, [requestId]);

  const preview = useMemo(() => (request ? formatPreview(request.preview) : ""), [request]);
  const skillDraft = useMemo(() => {
    if (!request || request.tool !== "oaix_save_skill") return null;
    const raw = request.preview;
    if (!raw || typeof raw !== "object") return null;
    const draft = raw as Record<string, unknown>;
    const pick = (...keys: string[]) => {
      for (const key of keys) {
        const value = draft[key];
        if (typeof value === "string" && value.trim()) return value.trim();
      }
      return "";
    };
    const name = pick("name", "commandName", "command", "skillName");
    const title = pick("title", "displayName", "skillTitle") || name;
    const description = pick("description", "desc", "summary", "purpose");
    const instructions = pick("instructions", "content", "body", "markdown", "skillContent");
    if (!name || !instructions) return null;
    const overwrite =
      draft.overwrite === true || String(draft.overwrite ?? "").toLowerCase() === "true";
    return { name, title: title || name, description, instructions, overwrite };
  }, [request]);
  const isHighRisk = request?.risk === "R3" || request?.risk === "R4";
  const canAlways = request?.scopes?.includes("always") ?? false;

  if (!request) return null;

  async function decide(decision: "allow" | "deny", scope: "once" | "session" | "always") {
    if (!request || busy) return;
    if (decision === "allow" && request.risk === "R3" && !confirmedRisk) {
      setError("高危操作需要先勾选确认");
      return;
    }

    setBusy(true);
    setError("");
    try {
      await resolvePermission(request.id, decision, scope);
      remove(request.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "确认失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`oaix-permission${isHighRisk ? " is-high" : ""}`}>
      <div className="oaix-permission-head">
        <span className="oaix-permission-alert">
          <Icon name="warning" size={20} />
        </span>
        <span className="oaix-permission-eyebrow">需要你确认</span>
        <span className="oaix-permission-risk">
          {RISK_LABEL[request.risk]} · {request.canUndo ? "可撤销" : "需谨慎"}
        </span>
        {pending.length > 1 && <span className="oaix-permission-more">还有 {pending.length - 1} 个</span>}
      </div>

      <div className="oaix-permission-title">{request.title}</div>
      <div className="oaix-permission-detail">{request.detail}</div>

      {skillDraft ? (
        <div className="oaix-skill-draft">
          <div className="oaix-skill-draft-head">
            <b>{skillDraft.title}</b>
            <code>/{skillDraft.name}</code>
            {skillDraft.overwrite && <span className="oaix-skill-draft-warn">将覆盖同名技能</span>}
          </div>
          {skillDraft.description && <p>{skillDraft.description}</p>}
          <pre>{skillDraft.instructions}</pre>
          <span className="oaix-skill-draft-path">保存到 OAiX 技能库：data/skills/{skillDraft.name}/SKILL.md</span>
        </div>
      ) : (
        preview && (
          <details className="oaix-permission-preview">
            <summary>查看参数</summary>
            <pre>{preview}</pre>
          </details>
        )
      )}

      {request.risk === "R3" && (
        <label className="oaix-permission-check">
          <input
            type="checkbox"
            checked={confirmedRisk}
            onChange={(event) => setConfirmedRisk(event.target.checked)}
          />
          我理解这是高危操作，并确认允许本次执行
        </label>
      )}

      {error && <div className="oaix-permission-error">{error}</div>}

      <div className="oaix-permission-foot">
        <div className="oaix-permission-meta">
          <span className="oaix-permission-tool">{request.tool}</span>
          <span>范围：单次操作</span>
          {canAlways && (
            <button type="button" disabled={busy} onClick={() => decide("allow", "always")}>
              总是允许
            </button>
          )}
        </div>

        <div className="oaix-permission-actions">
          <button
            type="button"
            className="oaix-permission-btn primary"
            disabled={busy}
            onClick={() => decide("allow", "once")}
          >
            允许一次
          </button>
          <button
            type="button"
            className="oaix-permission-btn"
            disabled={busy}
            onClick={() => decide("allow", "session")}
          >
            本次运行允许
          </button>
          <button
            type="button"
            className="oaix-permission-btn ghost"
            disabled={busy}
            onClick={() => decide("deny", "once")}
          >
            拒绝
          </button>
        </div>
      </div>
    </div>
  );
}
