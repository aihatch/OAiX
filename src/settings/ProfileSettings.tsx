import React, { useEffect, useRef, useState } from "react";
import { avatarSource, useProfile } from "../config/profile";

const MAX_SOURCE_BYTES = 12 * 1024 * 1024;

async function imageToAvatar(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("请选择图片文件");
  if (file.size > MAX_SOURCE_BYTES) throw new Error("图片请控制在 12MB 以内");

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    if (!side) throw new Error("图片无法读取");

    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 256;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("浏览器不支持图片处理");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, 256, 256);
    context.drawImage(
      image,
      (image.naturalWidth - side) / 2,
      (image.naturalHeight - side) / 2,
      side,
      side,
      0,
      0,
      256,
      256
    );
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** 设置页个人资料：默认跟随系统账户，可自定义昵称与头像。 */
export default function ProfileSettings() {
  const { profile, ready, save } = useProfile();
  const [name, setName] = useState(profile.name);
  const [pendingAvatar, setPendingAvatar] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setName(profile.name);
    setPendingAvatar(null);
  }, [profile.name, profile.avatar, profile.updatedAt]);

  const preview = pendingAvatar ?? avatarSource(profile);

  async function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError("");
    setNotice("");
    try {
      setNotice("正在处理图片…");
      setPendingAvatar(await imageToAvatar(file));
      setNotice("头像已选择，保存后生效");
    } catch (err) {
      setNotice("");
      setError(err instanceof Error ? err.message : "图片处理失败");
    }
  }

  async function handleSave() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await save({
        name: name.trim(),
        ...(pendingAvatar ? { avatar: pendingAvatar } : {}),
      });
      setName(next.name);
      setPendingAvatar(null);
      setNotice("已保存，新的昵称和头像会立即生效");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleResetAvatar() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await save({ avatar: "" });
      setName(next.name);
      setPendingAvatar(null);
      setNotice(next.systemAvatar ? "已恢复系统账户头像" : "已清除自定义头像");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  const hasCustom = Boolean(pendingAvatar || profile.customAvatar);

  return (
    <section className="oaix-settings-card">
      <h2>个人资料</h2>
      <p>默认显示系统账户名和头像；自定义内容只保存在本机，不会上传。</p>

      <div className="oaix-profile-editor">
        <div className="oaix-profile-face">
          <img src={preview} alt={name || profile.name} />
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={handleFile}
          />
          <button
            type="button"
            className="oaix-settings-btn small"
            onClick={() => fileRef.current?.click()}
            disabled={busy}
          >
            更换头像
          </button>
          {hasCustom && (
            <button
              type="button"
              className="oaix-profile-reset"
              onClick={handleResetAvatar}
              disabled={busy}
            >
              {profile.systemAvatar ? "恢复系统头像" : "清除自定义头像"}
            </button>
          )}
        </div>

        <div className="oaix-profile-fields">
          <label className="oaix-profile-field">
            <span>显示名称</span>
            <input
              value={name}
              maxLength={24}
              placeholder={profile.systemUsername || "本机用户"}
              onChange={(event) => setName(event.target.value)}
              disabled={busy || !ready}
            />
          </label>
          <div className="oaix-profile-meta">
            <span>系统账户：{profile.systemUsername || (ready ? "未知" : "读取中…")}</span>
            <span className="oaix-profile-path">
              工作区：{profile.workspaceRoot || (ready ? "未知" : "读取中…")}
            </span>
            <span>昵称留空时会自动使用系统账户名。</span>
          </div>
        </div>
      </div>

      <div className="oaix-profile-actions">
        <button
          type="button"
          className="oaix-settings-btn primary"
          onClick={handleSave}
          disabled={busy || !ready}
        >
          {busy ? "保存中…" : "保存资料"}
        </button>
        {notice && <span className="oaix-profile-notice">{notice}</span>}
        {error && <span className="oaix-profile-error">{error}</span>}
      </div>
    </section>
  );
}
