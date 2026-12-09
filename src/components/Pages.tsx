import React, { useEffect, useRef, useState } from "react";
import { useImeGuard } from "../lib/ime";
import Icon from "./icons";
import { ConfirmDialog, PromptDialog } from "./Dialog";
import {
  createWorkspaceFolder,
  deleteWorkspacePath,
  downloadWorkspaceFile,
  fetchWorkspace,
  fetchWorkspaceHistory,
  formatFileSize,
  formatModifiedAt,
  readWorkspaceFile,
  readWorkspaceImage,
  renameWorkspacePath,
  restoreWorkspaceVersion,
  uploadWorkspaceFile,
  type WorkspaceEntry,
  type WorkspaceFile,
  type WorkspaceListing,
  type WorkspaceVersion,
} from "../config/workspace";

const BINARY_EXTENSIONS = new Set([
  "pptx", "ppt", "docx", "doc", "xlsx", "xls", "pdf", "mov", "mp4", "zip",
  "png", "jpg", "jpeg", "gif", "webp", "heic", "bmp", "mp3", "wav", "aac",
]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "heic", "bmp"]);

function extensionOf(name: string): string {
  return name.split(".").pop()?.toLowerCase() ?? "";
}

function isPreviewableFile(name: string): boolean {
  return !BINARY_EXTENSIONS.has(extensionOf(name));
}

function isImageFile(name: string): boolean {
  return IMAGE_EXTENSIONS.has(extensionOf(name));
}

function formatBackupAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function FilesPage() {
  const { compositionHandlers, isImeKey } = useImeGuard();
  const [listing, setListing] = useState<WorkspaceListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<WorkspaceFile | null>(null);
  const [image, setImage] = useState<{ name: string; path: string; url: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState("");
  const [uploading, setUploading] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<WorkspaceEntry | null>(null);
  const [renaming, setRenaming] = useState<WorkspaceEntry | null>(null);
  const [history, setHistory] = useState<WorkspaceVersion[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<WorkspaceVersion | null>(null);
  const [opBusy, setOpBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  async function load(path: string) {
    setLoading(true);
    setError("");
    try {
      setListing(await fetchWorkspace(path));
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法读取工作区");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load("");
  }, []);

  useEffect(() => {
    if (!preview && !image) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setPreview(null);
      setHistory(null);
      setImage(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [preview, image]);

  useEffect(() => {
    return () => {
      if (image) URL.revokeObjectURL(image.url);
    };
  }, [image]);

  function closeImage() {
    setImage((current) => {
      if (current) URL.revokeObjectURL(current.url);
      return null;
    });
  }

  async function handleCreateFolder() {
    if (!listing || !folderName.trim()) return;
    setBusy(true);
    setError("");
    try {
      await createWorkspaceFolder(listing.path, folderName.trim());
      setFolderName("");
      setCreating(false);
      setNotice(`已创建文件夹「${folderName.trim()}」`);
      await load(listing.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建文件夹失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleUpload(files: FileList | null) {
    if (!listing || !files?.length) return;
    setUploading(true);
    setError("");
    setNotice("");
    const failures: string[] = [];
    let uploaded = 0;
    for (const file of Array.from(files)) {
      try {
        await uploadWorkspaceFile(listing.path, file);
        uploaded += 1;
      } catch (err) {
        failures.push(`${file.name}：${err instanceof Error ? err.message : "上传失败"}`);
      }
    }
    setUploading(false);
    if (fileInput.current) fileInput.current.value = "";
    if (uploaded > 0) setNotice(`已上传 ${uploaded} 个文件`);
    if (failures.length > 0) setError(failures.join("；"));
    await load(listing.path);
  }

  async function openImage(entry: WorkspaceEntry) {
    setError("");
    try {
      const url = await readWorkspaceImage(entry.path);
      closeImage();
      setImage({ name: entry.name, path: entry.path, url });
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法预览图片");
    }
  }

  async function openEntry(entry: WorkspaceEntry) {
    if (entry.type === "dir") {
      await load(entry.path);
      return;
    }
    setError("");
    setNotice("");
    if (isImageFile(entry.name)) {
      await openImage(entry);
      return;
    }
    if (!isPreviewableFile(entry.name)) {
      setError("该文件需要下载后查看，右侧下载按钮已准备好。");
      return;
    }
    try {
      setHistory(null);
      setPreview(await readWorkspaceFile(entry.path));
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法预览文件");
    }
  }

  async function handleDownload(entry: WorkspaceEntry) {
    setError("");
    setDownloading(entry.path);
    try {
      await downloadWorkspaceFile(entry.path, entry.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : "下载失败");
    } finally {
      setDownloading("");
    }
  }

  async function handleDelete() {
    if (!pendingDelete) return;
    setOpBusy(true);
    setError("");
    try {
      await deleteWorkspacePath(pendingDelete.path);
      setNotice(`已删除「${pendingDelete.name}」`);
      const target = pendingDelete;
      setPendingDelete(null);
      await load(listing?.path ?? target.path.split("/").slice(0, -1).join("/"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setOpBusy(false);
    }
  }

  async function handleRename(name: string) {
    if (!renaming) return;
    setOpBusy(true);
    setError("");
    try {
      await renameWorkspacePath(renaming.path, name);
      setNotice(`已重命名为「${name}」`);
      setRenaming(null);
      await load(listing?.path ?? "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "重命名失败");
    } finally {
      setOpBusy(false);
    }
  }

  async function handleHistory() {
    if (!preview || historyLoading) return;
    if (history) {
      setHistory(null);
      return;
    }
    setHistoryLoading(true);
    setError("");
    setNotice("");
    try {
      const versions = await fetchWorkspaceHistory(preview.path);
      setHistory(versions);
      if (!versions.length) setNotice("这个文件还没有历史版本；助手覆盖写入后会自动备份。");
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取历史版本失败");
    } finally {
      setHistoryLoading(false);
    }
  }

  async function handleRestore() {
    if (!preview || !pendingRestore) return;
    setOpBusy(true);
    setError("");
    try {
      await restoreWorkspaceVersion(preview.path, pendingRestore.id);
      setPendingRestore(null);
      setNotice("已恢复历史版本；恢复前的当前内容也已备份，可再次恢复。");
      const next = await readWorkspaceFile(preview.path);
      setPreview(next);
      setHistory(await fetchWorkspaceHistory(preview.path));
      await load(listing?.path ?? "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "恢复历史版本失败");
    } finally {
      setOpBusy(false);
    }
  }

  return (
    <div className="oaix-page">
      <div className="oaix-page-head">
        <div>
          <h1>文件空间</h1>
          <p>助手只在授权工作区内读写文件；删除操作不可撤销，请确认后再执行。</p>
        </div>
        <div className="oaix-page-actions">
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(event) => void handleUpload(event.target.files)}
          />
          <button
            type="button"
            className="oaix-settings-btn"
            disabled={uploading || !listing}
            onClick={() => fileInput.current?.click()}
          >
            <Icon name="upload" size={16} />
            {uploading ? "上传中…" : "上传文件"}
          </button>
          <button
            type="button"
            className="oaix-settings-btn"
            onClick={() => {
              setCreating((value) => !value);
              setFolderName("");
            }}
          >
            <Icon name="plus" size={16} />
            新建文件夹
          </button>
          <button
            type="button"
            className="oaix-settings-btn"
            disabled={loading}
            onClick={() => load(listing?.path ?? "")}
          >
            <Icon name="refresh" size={16} />
            刷新
          </button>
        </div>
      </div>

      <div className="oaix-file-browser">
        <div className="oaix-file-pathbar">
          <Icon name="folder" size={17} />
          <button type="button" className="oaix-file-root" onClick={() => load("")}>
            {listing?.root ?? "~/OAiX-Workspace"}
          </button>
          <div className="oaix-file-crumbs">
            {(listing?.breadcrumbs ?? [])
              .filter((crumb) => crumb.path !== "")
              .map((crumb) => (
              <React.Fragment key={crumb.path || "root"}>
                <span className="oaix-file-crumb-sep">/</span>
                <button
                  type="button"
                  className={`oaix-file-crumb${crumb.path === listing?.path ? " current" : ""}`}
                  onClick={() => load(crumb.path)}
                >
                  {crumb.name}
                </button>
              </React.Fragment>
            ))}
          </div>
        </div>

        {creating && (
          <div className="oaix-file-create">
            <Icon name="folder" size={16} />
            <input
              autoFocus
              value={folderName}
              placeholder="文件夹名称"
              onChange={(event) => setFolderName(event.target.value)}
              onKeyDown={(event) => {
                if (isImeKey(event)) return;
                if (event.key === "Enter") void handleCreateFolder();
                if (event.key === "Escape") setCreating(false);
              }}
              {...compositionHandlers}
            />
            <button
              type="button"
              className="oaix-settings-btn primary"
              disabled={busy || !folderName.trim()}
              onClick={() => void handleCreateFolder()}
            >
              {busy ? "创建中…" : "创建"}
            </button>
            <button type="button" className="oaix-settings-link" onClick={() => setCreating(false)}>
              取消
            </button>
          </div>
        )}

        {notice && <div className="oaix-settings-notice">{notice}</div>}
        {error && <div className="oaix-settings-banner">{error}</div>}

        {loading ? (
          <div className="oaix-file-empty">正在读取工作区…</div>
        ) : (
          <div className="oaix-file-list">
            {listing?.parent !== null && listing?.parent !== undefined && (
              <button
                type="button"
                className="oaix-file-row is-parent"
                onClick={() => load(listing.parent ?? "")}
              >
                <span className="oaix-file-icon">
                  <Icon name="folder" size={19} />
                </span>
                <span className="oaix-file-name">返回上一级</span>
                <span className="oaix-file-meta">..</span>
              </button>
            )}

            {listing?.entries.length === 0 ? (
              <div className="oaix-file-empty">
                <Icon name="folder" size={32} />
                <b>这个文件夹还是空的</b>
                <span>可以上传文件、新建文件夹，或让助手向工作区写入文件。</span>
              </div>
            ) : (
              listing?.entries.map((entry) => (
                <div className="oaix-file-row" key={entry.path}>
                  <button type="button" className="oaix-file-main" onClick={() => void openEntry(entry)}>
                    <span className={`oaix-file-icon ${entry.type}`}>
                      <Icon
                        name={entry.type === "dir" ? "folder" : isImageFile(entry.name) ? "image" : "file"}
                        size={19}
                      />
                    </span>
                    <span className="oaix-file-name">{entry.name}</span>
                    <span className="oaix-file-meta">
                      {entry.type === "dir"
                        ? "文件夹"
                        : entry.type === "link"
                          ? "链接"
                          : formatFileSize(entry.size)}
                    </span>
                    <span className="oaix-file-time">{formatModifiedAt(entry.modifiedAt)}</span>
                  </button>
                  <span className="oaix-file-open">
                    {entry.type !== "dir" && (isImageFile(entry.name) || isPreviewableFile(entry.name)) && (
                      <button
                        type="button"
                        className="oaix-file-action"
                        title={isImageFile(entry.name) ? "预览图片" : "预览文本"}
                        aria-label={`预览 ${entry.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          void openEntry(entry);
                        }}
                      >
                        <Icon name="eye" size={14} />
                      </button>
                    )}
                    {entry.type !== "dir" && (
                      <button
                        type="button"
                        className="oaix-file-action"
                        title={downloading === entry.path ? "下载中" : "下载文件"}
                        aria-label={`下载 ${entry.name}`}
                        disabled={downloading === entry.path}
                        onClick={(event) => {
                          event.stopPropagation();
                          void handleDownload(entry);
                        }}
                      >
                        <Icon name="download" size={14} />
                      </button>
                    )}
                    {entry.type !== "link" && (
                      <button
                        type="button"
                        className="oaix-file-action"
                        title="重命名"
                        aria-label={`重命名 ${entry.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          setRenaming(entry);
                        }}
                      >
                        <Icon name="edit" size={14} />
                      </button>
                    )}
                    {entry.type !== "link" && (
                      <button
                        type="button"
                        className="oaix-file-action danger"
                        title="删除"
                        aria-label={`删除 ${entry.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          setPendingDelete(entry);
                        }}
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    )}
                  </span>
                </div>
              ))
            )}
          </div>
        )}

        <div className="oaix-file-foot">
          <span>工作区之外的路径不会出现在这里，上传单个文件上限 30MB。</span>
          <span>
            <Icon name="lock" size={13} />
            所有文件操作都受权限策略约束
          </span>
        </div>
      </div>

      {preview && (
        <div
          className="oaix-file-preview-backdrop"
          onClick={() => {
            setPreview(null);
            setHistory(null);
          }}
        >
          <div
            className="oaix-file-preview"
            role="dialog"
            aria-modal="true"
            aria-label={`预览 ${preview.name}`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="oaix-file-preview-head">
              <div>
                <b>{preview.name}</b>
                <span>
                  {formatFileSize(preview.size)} · {preview.path}
                </span>
              </div>
              <div className="oaix-file-preview-head-actions">
                <button
                  type="button"
                  className={`oaix-file-history-toggle${history ? " is-open" : ""}`}
                  disabled={historyLoading}
                  onClick={() => void handleHistory()}
                >
                  <Icon name="clock" size={14} />
                  {historyLoading
                    ? "读取中…"
                    : history
                      ? `收起历史${history.length ? `（${history.length}）` : ""}`
                      : "历史版本"}
                </button>
                <button
                  type="button"
                  aria-label="关闭预览"
                  onClick={() => {
                    setPreview(null);
                    setHistory(null);
                  }}
                >
                  <Icon name="close" size={17} />
                </button>
              </div>
            </div>
            {history && (
              <div className="oaix-file-history">
                <div className="oaix-file-history-head">
                  <b>历史版本</b>
                  <span>{historyLoading ? "读取中…" : `${history.length} 个备份`}</span>
                </div>
                {!historyLoading && history.length === 0 && (
                  <div className="oaix-file-history-empty">
                    还没有可恢复的版本。助手覆盖写入后，旧内容会自动出现在这里。
                  </div>
                )}
                {history.map((version) => (
                  <div className="oaix-file-history-row" key={version.id}>
                    <span className="oaix-file-history-time">{formatBackupAt(version.createdAt)}</span>
                    <span className="oaix-file-history-size">{formatFileSize(version.size)}</span>
                    <button
                      type="button"
                      disabled={opBusy}
                      onClick={() => setPendingRestore(version)}
                    >
                      恢复
                    </button>
                  </div>
                ))}
              </div>
            )}
            <pre>{preview.content}</pre>
          </div>
        </div>
      )}

      {image && (
        <div className="oaix-file-preview-backdrop" onClick={closeImage}>
          <div
            className="oaix-file-preview is-image"
            role="dialog"
            aria-modal="true"
            aria-label={`预览图片 ${image.name}`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="oaix-file-preview-head">
              <div>
                <b>{image.name}</b>
                <span>{image.path}</span>
              </div>
              <button type="button" aria-label="关闭预览" onClick={closeImage}>
                <Icon name="close" size={17} />
              </button>
            </div>
            <div className="oaix-file-preview-image">
              <img src={image.url} alt={image.name} />
            </div>
          </div>
        </div>
      )}

      <PromptDialog
        open={Boolean(renaming)}
        title="重命名"
        label={renaming ? `当前名称：${renaming.name}` : undefined}
        initialValue={renaming?.name ?? ""}
        confirmLabel="保存"
        busy={opBusy}
        onSubmit={(name) => void handleRename(name)}
        onCancel={() => setRenaming(null)}
      />

      <ConfirmDialog
        open={Boolean(pendingRestore)}
        title="恢复历史版本"
        message={
          pendingRestore
            ? `将「${preview?.name ?? "当前文件"}」恢复到 ${formatBackupAt(pendingRestore.createdAt)} 的版本？当前内容会先备份，可再次恢复。`
            : undefined
        }
        confirmLabel="恢复"
        busy={opBusy}
        onConfirm={() => void handleRestore()}
        onCancel={() => setPendingRestore(null)}
      />

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={pendingDelete?.type === "dir" ? "删除文件夹" : "删除文件"}
        message={
          pendingDelete
            ? pendingDelete.type === "dir"
              ? `确定删除文件夹「${pendingDelete.name}」及其全部内容？此操作不可撤销。`
              : `确定删除「${pendingDelete.name}」？此操作不可撤销。`
            : undefined
        }
        confirmLabel="删除"
        danger
        busy={opBusy}
        onConfirm={() => void handleDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
