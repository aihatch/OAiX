import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchMarketSkills,
  fetchSkillVersions,
  fetchSkills,
  importSkillFolder,
  importSkillPath,
  installMarketSkill,
  installMediaEngine,
  fetchMediaEngine,
  removeSkill,
  restoreSkillVersion,
  toggleSkill,
  type MarketSkillView,
  type MediaEngineStatus,
  type SkillVersion,
  type SkillView,
} from "../config/skills";
import { isDesktop } from "../desktop/endpoint";
import Icon, { type IconName } from "./icons";

type Category = "office" | "system" | "media" | "dev" | "local";

interface CatalogItem {
  name: string;
  title: string;
  desc: string;
  category: Category;
  icon: IconName;
  command?: string;
  permissions: string[];
  version?: string;
  source?: "builtin" | "local" | "market";
  removable?: boolean;
  marketId?: string;
  author?: string;
  tags?: string[];
  /** 运行依赖：需要额外安装的引擎 */
  requires?: "ffmpeg";
}

/** 安装提示里的体积文案；0 或缺省时显示占位 */
function sizeLabel(bytes?: number): string {
  if (!bytes) return "未知大小";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 / 1024)} MB`;
}

const CATALOG: CatalogItem[] = [
  {
    name: "polish-writing",
    title: "写作润色",
    desc: "保留原意与事实，改善表达、结构与语气，适合邮件、公文与推文。",
    category: "office",
    icon: "file",
    command: "polish-writing",
    permissions: ["读取当前对话"],
  },
  {
    name: "extract-summary",
    title: "要点提炼",
    desc: "把长文、会议记录或报告压缩为结论、要点与待办清单。",
    category: "office",
    icon: "book",
    command: "extract-summary",
    permissions: ["读取当前对话"],
  },
  {
    name: "coding",
    title: "编程",
    desc: "在用户指定的目录创建或完善项目，读取现有代码、批量写文件、安装依赖并运行构建与测试。",
    category: "dev",
    icon: "code",
    command: "coding",
    permissions: ["读取项目文件", "写入用户指定目录", "执行构建测试命令", "覆盖前自动备份"],
  },
  {
    name: "explain-code",
    title: "代码解释",
    desc: "拆解代码用途、逻辑与边界情况，排查报错并给出修复建议。",
    category: "dev",
    icon: "code",
    command: "explain-code",
    permissions: ["读取当前对话"],
  },
  {
    name: "ppt",
    title: "PPT 生成",
    desc: "从主题或数据生成页结构与讲稿，逐步产出可编辑演示文稿。",
    category: "office",
    icon: "presentation",
    command: "ppt",
    permissions: ["生成文件", "写入工作区 outputs/"],
  },
  {
    name: "word",
    title: "Word 排版",
    desc: "按公文或报告规范完成版式、标题层级与页码页脚。",
    category: "office",
    icon: "file",
    command: "word",
    permissions: ["生成文件", "写入工作区 outputs/"],
  },
  {
    name: "excel",
    title: "Excel 分析",
    desc: "读取表结构，统计数值列，生成带公式与摘要的分析工作簿。",
    category: "office",
    icon: "grid",
    command: "excel",
    permissions: ["读取表格", "生成分析报告"],
  },
  {
    name: "pdf",
    title: "PDF 处理",
    desc: "提取正文，完成信息查看、拆分与合并。",
    category: "office",
    icon: "pdf",
    command: "pdf",
    permissions: ["读取 PDF", "写入工作区 outputs/"],
  },
  {
    name: "image",
    title: "图片处理",
    desc: "压缩、缩放、转换格式、居中裁切与旋转图片，保留原图并输出到工作区。",
    category: "media",
    icon: "image",
    command: "image",
    permissions: ["读取图片", "写入工作区 outputs/"],
  },
  {
    name: "video",
    title: "视频处理",
    desc: "剪切、拼接、加字幕、转码、变速、加水印与截封面，需要音视频引擎。",
    category: "media",
    icon: "record",
    command: "video",
    requires: "ffmpeg",
    permissions: ["读取视频", "写入工作区 outputs/"],
  },
  {
    name: "audio",
    title: "音频处理",
    desc: "切割、拼接、混音、调音量、降噪与转码，需要音视频引擎。",
    category: "media",
    icon: "mic",
    command: "audio",
    requires: "ffmpeg",
    permissions: ["读取音频", "写入工作区 outputs/"],
  },
  {
    name: "record",
    title: "屏幕录制",
    desc: "录制屏幕与麦克风，可继续转写字幕与逐字稿（转写需要音视频引擎）。",
    category: "media",
    icon: "record",
    command: "record",
    permissions: ["屏幕录制", "麦克风"],
  },
  {
    name: "health",
    title: "系统体检",
    desc: "查看 CPU、内存、磁盘、进程、电池与温度状态，只读检查并给出建议。",
    category: "system",
    icon: "panel",
    command: "health",
    permissions: ["读取系统状态"],
  },
  {
    name: "clean",
    title: "清理电脑垃圾",
    desc: "扫描本机缓存、日志与临时文件，确认后移入废纸篓，可恢复。",
    category: "system",
    icon: "trash",
    command: "clean",
    permissions: ["读取缓存与临时文件", "移入废纸篓"],
  },
  {
    name: "web",
    title: "网页原型",
    desc: "把需求直接变成可运行的 HTML 页面，下载即可在浏览器打开。",
    category: "dev",
    icon: "code",
    command: "web",
    permissions: ["生成文件", "写入工作区 outputs/"],
  },
  {
    name: "startup",
    title: "开机自启管理",
    desc: "列出 LaunchAgents/Daemons，关闭或恢复用户级启动项。",
    category: "system",
    icon: "power",
    command: "startup",
    permissions: ["读取启动项", "移动用户级 plist"],
  },
];

const CATEGORY_LABEL: Record<Category, string> = {
  office: "办公",
  system: "系统",
  media: "媒体",
  dev: "编程",
  local: "本地",
};

type Tab = "全部" | "市场" | "已安装" | "办公" | "系统" | "媒体" | "编程" | "本地";

function versionTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function SkillCenter({ onOpenChat }: { onOpenChat?: (text: string) => void }) {
  const [skills, setSkills] = useState<SkillView[]>([]);
  const [market, setMarket] = useState<MarketSkillView[]>([]);
  const [marketLoading, setMarketLoading] = useState(false);
  const [tab, setTab] = useState<Tab>("全部");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("polish-writing");
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  const [versions, setVersions] = useState<SkillVersion[]>([]);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const folderRef = useRef<HTMLInputElement>(null);
  const [media, setMedia] = useState<MediaEngineStatus | null>(null);
  const [installTarget, setInstallTarget] = useState<CatalogItem | null>(null);
  const [installing, setInstalling] = useState(false);
  const mediaTimer = useRef<number | null>(null);

  const refresh = async (): Promise<SkillView[]> => {
    const next = await fetchSkills();
    setSkills(next);
    void fetchMediaEngine().then(setMedia).catch(() => undefined);
    return next;
  };

  const refreshMarket = async (): Promise<void> => {
    setMarketLoading(true);
    try {
      setMarket(await fetchMarketSkills());
    } finally {
      setMarketLoading(false);
    }
  };

  useEffect(() => {
    refresh().catch(() => undefined);
    refreshMarket().catch(() => undefined);
    return () => {
      if (mediaTimer.current) window.clearTimeout(mediaTimer.current);
    };
  }, []);

  useEffect(() => {
    setVersions([]);
    setVersionsOpen(false);
    setVersionsLoading(false);
  }, [selected]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 3000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const installed = useMemo(
    () => new Set(skills.filter((skill) => skill.enabled).map((skill) => skill.name)),
    [skills]
  );

  const allItems = useMemo<CatalogItem[]>(() => {
    const custom = skills
      .filter((skill) => !CATALOG.some((item) => item.name === skill.name))
      .map<CatalogItem>((skill) => ({
        name: skill.name,
        title: skill.title || skill.name,
        desc: skill.description || "自定义技能。",
        category: skill.source === "local" ? "local" : "dev",
        icon: skill.source === "local" ? "skills" : "spark",
        command: skill.name,
        permissions: ["读取技能说明", "按正文调用已授权工具"],
        version: skill.version,
        source: skill.source === "local" ? "local" : "builtin",
        removable: skill.removable,
      }));
    return [...CATALOG, ...custom];
  }, [skills]);

  const marketItems = useMemo<CatalogItem[]>(
    () =>
      market.map((item) => ({
        name: item.name,
        title: item.title,
        desc: item.description,
        category: item.category,
        icon: item.icon,
        command: item.name,
        permissions: item.permissions,
        version: item.version,
        source: "market",
        marketId: item.id,
        author: item.author,
        tags: item.tags,
        removable: true,
      })),
    [market]
  );

  const filtered = useMemo(() => {
    const key = query.trim().toLowerCase();
    const source = tab === "市场" ? marketItems : allItems;
    return source.filter((item) => {
      const tabMatch =
        tab === "全部" ||
        tab === "市场" ||
        (tab === "已安装" && Boolean(item.command && installed.has(item.command))) ||
        (tab !== "已安装" && CATEGORY_LABEL[item.category] === tab);
      if (!tabMatch) return false;
      if (!key) return true;
      return (
        item.title.toLowerCase().includes(key) ||
        item.desc.toLowerCase().includes(key) ||
        item.name.toLowerCase().includes(key)
      );
    });
  }, [tab, query, installed, allItems, marketItems]);

  useEffect(() => {
    if (filtered.length === 0) return;
    if (!filtered.some((item) => item.name === selected)) {
      setSelected(filtered[0].name);
    }
  }, [filtered, selected]);

  const current =
    filtered.find((item) => item.name === selected) ?? filtered[0] ?? null;
  const enabled = current?.command ? installed.has(current.command) : false;

  async function handleRefresh() {
    if (busy) return;
    setBusy("refresh");
    try {
      await refresh();
      await refreshMarket();
      setToast("技能列表已刷新");
    } catch {
      setToast("刷新失败，请检查本地引擎");
    } finally {
      setBusy(null);
    }
  }

  /** 带引擎依赖的技能在启用前先探测，缺引擎就弹安装确认，拒绝则保持关闭 */
  function handleToggle(item: CatalogItem) {
    if (!item.command || busy) return;
    const turningOn = !installed.has(item.command);
    if (turningOn && item.requires && media && !media.installed) {
      setInstallTarget(item);
      return;
    }
    void applyToggle(item);
  }

  async function applyToggle(item: CatalogItem) {
    if (!item.command || busy) return;
    setBusy(item.name);
    try {
      const next = await toggleSkill(item.command, !installed.has(item.command));
      setSkills((prev) => prev.map((skill) => (skill.name === next.name ? next : skill)));
    } catch {
      setToast("切换失败，请检查本地引擎");
    } finally {
      setBusy(null);
    }
  }

  /** 轮询安装进度：完成返回 true，报错返回 false */
  function waitForInstall(): Promise<boolean> {
    return new Promise((resolve) => {
      const tick = async () => {
        try {
          const status = await fetchMediaEngine();
          setMedia(status);
          if (status.installed) {
            resolve(true);
            return;
          }
          if (status.job.state === "error") {
            resolve(false);
            return;
          }
          mediaTimer.current = window.setTimeout(() => void tick(), 800);
        } catch {
          mediaTimer.current = window.setTimeout(() => void tick(), 1500);
        }
      };
      void tick();
    });
  }

  async function beginInstall() {
    const target = installTarget;
    if (!target || installing) return;
    setInstalling(true);
    try {
      const started = await installMediaEngine();
      if (!started.started && started.message) setToast(started.message);
      const ok = await waitForInstall();
      if (ok) {
        if (target.command) {
          const next = await toggleSkill(target.command, true);
          setSkills((prev) => prev.map((skill) => (skill.name === next.name ? next : skill)));
        }
        setToast("音视频引擎已就绪，技能已启用");
        setInstallTarget(null);
      } else {
        setToast("安装没有完成，可以稍后重试；技能保持关闭");
      }
      await refresh();
    } catch (err) {
      setToast(err instanceof Error ? err.message : "安装失败");
    } finally {
      setInstalling(false);
    }
  }

  function finishImport(imported: { skill: SkillView; files: number }) {
    void refresh().then(() => {
      setSelected(imported.skill.name);
      setTab("本地");
    });
    setToast(`已导入「${imported.skill.title || imported.skill.name}」，共 ${imported.files} 个文件`);
  }

  async function handleImportClick() {
    if (!isDesktop()) {
      folderRef.current?.click();
      return;
    }
    if (busy) return;
    setBusy("import");
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({
        directory: true,
        multiple: false,
        title: "选择包含 SKILL.md 的技能文件夹",
      });
      if (!picked || Array.isArray(picked)) return;
      finishImport(await importSkillPath(picked));
    } catch (err) {
      setToast(err instanceof Error ? err.message : "技能导入失败");
    } finally {
      setBusy(null);
    }
  }

  async function handleImport(files: File[]) {
    if (!files.length || busy) return;
    setBusy("import");
    try {
      const imported = await importSkillFolder(files);
      await refresh();
      setSelected(imported.skill.name);
      setTab("本地");
      setToast(`已导入「${imported.skill.title || imported.skill.name}」，共 ${imported.files} 个文件`);
    } catch (err) {
      setToast(err instanceof Error ? err.message : "技能导入失败");
    } finally {
      setBusy(null);
      if (folderRef.current) folderRef.current.value = "";
    }
  }

  async function handleInstall(item: CatalogItem) {
    if (!item.marketId || busy) return;
    setBusy(item.name);
    try {
      const result = await installMarketSkill(item.marketId);
      await refresh();
      setSelected(result.skill.name);
      setToast(result.message);
    } catch (err) {
      setToast(err instanceof Error ? err.message : "技能安装失败");
    } finally {
      setBusy(null);
    }
  }

  async function handleRemove(item: CatalogItem) {
    if (!item.command || busy) return;
    if (!item.removable && item.source !== "market") return;
    if (!installed.has(item.command)) return;
    setBusy(item.name);
    try {
      await removeSkill(item.command);
      const next = await refresh();
      setSelected(next[0]?.name ?? "polish-writing");
      setToast(`已卸载「${item.title}」`);
    } catch (err) {
      setToast(err instanceof Error ? err.message : "卸载失败");
    } finally {
      setBusy(null);
    }
  }

  async function handleVersions(item: CatalogItem) {
    if (busy || versionsLoading) return;
    if (versionsOpen) {
      setVersionsOpen(false);
      return;
    }
    setVersionsOpen(true);
    setVersionsLoading(true);
    try {
      const list = await fetchSkillVersions(item.name);
      setVersions(list);
      if (!list.length) setToast("还没有历史版本；覆盖保存同名技能后会自动备份");
    } catch (err) {
      setVersions([]);
      setToast(err instanceof Error ? err.message : "读取历史版本失败");
    } finally {
      setVersionsLoading(false);
    }
  }

  async function handleRestore(item: CatalogItem, version: SkillVersion) {
    if (busy) return;
    setBusy(`restore:${version.id}`);
    try {
      const restored = await restoreSkillVersion(item.name, version.id);
      setSkills((prev) => prev.map((skill) => (skill.name === restored.skill.name ? restored.skill : skill)));
      setVersionsOpen(false);
      setToast(restored.message);
    } catch (err) {
      setToast(err instanceof Error ? err.message : "恢复历史版本失败");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="oaix-page oaix-skill-center">
      <input
        ref={folderRef}
        type="file"
        multiple
        hidden
        {...({ webkitdirectory: "", directory: "" } as React.InputHTMLAttributes<HTMLInputElement>)}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          void handleImport(files);
        }}
      />

      <div className="oaix-page-head">
        <div>
          <h1>技能中心</h1>
          <p>把重复的工作固化成技能，让助手按你的方式完成任务。</p>
        </div>
        <div className="oaix-page-actions">
          <button
            type="button"
            className="oaix-settings-btn"
            onClick={() => onOpenChat?.("/skill-creator ")}
            title="用对话描述你的重复任务，生成可复用技能"
          >
            <Icon name="spark" size={17} />
            创建技能
          </button>
          <button
            type="button"
            className="oaix-settings-btn"
            disabled={busy === "refresh"}
            onClick={() => void handleRefresh()}
          >
            <Icon name="refresh" size={17} />
            {busy === "refresh" ? "刷新中…" : "刷新"}
          </button>
          <button
            type="button"
            className="oaix-settings-btn primary"
            disabled={busy === "import"}
            onClick={() => void handleImportClick()}
          >
            <Icon name="folder" size={17} />
            {busy === "import" ? "正在导入…" : "从文件夹安装"}
          </button>
        </div>
      </div>

      <div className="oaix-page-toolbar">
        <span className="oaix-skill-search">
          <Icon name="search" size={18} />
          <input
            value={query}
            placeholder="搜索技能名称或用途"
            onChange={(event) => setQuery(event.target.value)}
          />
        </span>
        <div className="oaix-tabs">
          {(["全部", "市场", "已安装", "办公", "系统", "媒体", "编程", "本地"] as Tab[]).map((item) => (
            <button
              key={item}
              type="button"
              className={tab === item ? "is-active" : ""}
              onClick={() => setTab(item)}
            >
              {item}
            </button>
          ))}
        </div>
        <span className="oaix-count">{filtered.length} 个技能</span>
      </div>

      <div className="oaix-skill-center-body">
        <div className="oaix-skill-grid">
          {filtered.map((item) => {
            const isInstalled = item.command ? installed.has(item.command) : false;
            return (
              <div
                key={item.name}
                className={`oaix-skill-card${selected === item.name ? " is-selected" : ""}`}
                onClick={() => setSelected(item.name)}
              >
                <div className="oaix-skill-card-head">
                  <span className={`oaix-skill-ico ${item.category}`}>
                    <Icon name={item.icon} size={24} />
                  </span>
                  {item.source === "market" && !isInstalled ? (
                    <span className="oaix-market-pill">可安装</span>
                  ) : (
                    <label
                      className="oaix-switch small"
                      title={isInstalled ? "已启用" : "已停用"}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        checked={isInstalled}
                        disabled={busy === item.name}
                        onChange={() => handleToggle(item)}
                      />
                      <span style={{ background: isInstalled ? "var(--oaix-teal)" : "#dfe7e4" }}>
                        <i
                          className="oaix-switch-dot"
                          style={{ transform: isInstalled ? "translateX(15px)" : "none" }}
                        />
                      </span>
                    </label>
                  )}
                </div>
                <b>{item.title}</b>
                <span className="oaix-skill-card-desc">{item.desc}</span>
                <div className="oaix-skill-card-tags">
                  <span>{item.source === "market" ? "市场技能" : item.source === "local" ? "本地技能" : "内置技能"}</span>
                  <span>{CATEGORY_LABEL[item.category]}</span>
                  {item.requires && media && !media.installed && (
                    <span className="oaix-engine-pill">需装引擎</span>
                  )}
                </div>
              </div>
            );
          })}
          {filtered.length === 0 && (<div className="oaix-page-empty">{tab === "市场" && marketLoading ? "正在读取技能市场…" : "没有匹配的技能"}</div>)}
        </div>

        {current && (
          <aside className="oaix-skill-detail">
            <span className={`oaix-skill-detail-ico ${current.category}`}>
              <Icon name={current.icon} size={34} />
            </span>
            <h2>{current.title}</h2>
            <p>{current.desc}</p>

            <div className="oaix-detail-block">
              <span>所需权限</span>
              <div className="oaix-perm-chips">
                {current.permissions.map((permission) => (
                  <em key={permission}>{permission}</em>
                ))}
              </div>
            </div>

            {current.requires && (
              <div className="oaix-detail-block">
                <span>运行依赖</span>
                <div className="oaix-detail-kv">
                  <b>{media?.installed ? "音视频引擎已就绪" : "音视频引擎未安装"}</b>
                  <em>
                    {media?.installed
                      ? media.versionLabel || "已就绪"
                      : media?.installable
                        ? `下载约 ${sizeLabel(media?.pack?.downloadBytes)}，占用约 ${sizeLabel(media?.pack?.installBytes)}`
                        : "当前平台需要手动安装 ffmpeg"}
                  </em>
                </div>
                {!media?.installed && media?.installable && (
                  <button
                    type="button"
                    className="oaix-version-toggle"
                    onClick={() => setInstallTarget(current)}
                  >
                    安装音视频引擎
                  </button>
                )}
              </div>
            )}

            <div className="oaix-detail-block">
              <span>版本与来源</span>
              <div className="oaix-detail-kv">
                <b>v{current.version || "1.0"}</b>
                <em>{current.source === "market" ? `市场 · ${current.author || "官方"}` : current.source === "local" ? "本地导入" : "内置技能"}</em>
              </div>
              {current.source === "local" && (
                <button
                  type="button"
                  className={`oaix-version-toggle${versionsOpen ? " is-open" : ""}`}
                  disabled={versionsLoading}
                  onClick={() => void handleVersions(current)}
                >
                  <Icon name="clock" size={14} />
                  {versionsLoading
                    ? "读取历史版本…"
                    : versionsOpen
                      ? `收起历史版本${versions.length ? `（${versions.length}）` : ""}`
                      : "历史版本"}
                  <Icon name="chevron" size={14} />
                </button>
              )}
              {versionsOpen && (
                <div className="oaix-version-list">
                  {versions.map((version) => (
                    <div className="oaix-version-row" key={version.id}>
                      <div className="oaix-version-meta">
                        <b>v{version.version}</b>
                        <span>{versionTime(version.createdAt)}</span>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => void handleRestore(current, version)}
                      >
                        {busy === `restore:${version.id}` ? "恢复中…" : "恢复"}
                      </button>
                    </div>
                  ))}
                  {!versionsLoading && versions.length === 0 && (
                    <div className="oaix-version-empty">
                      还没有历史版本。覆盖保存同名技能后，旧版本会自动备份到这里。
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="oaix-detail-block">
              <span>调用方式</span>
              <code>{current.command ? `/${current.command}` : "尚未开放"}</code>
            </div>

            <div className="oaix-skill-detail-actions">
              {current.source === "market" ? (
                <>
                  <button
                    type="button"
                    className="oaix-settings-btn primary oaix-skill-detail-primary"
                    disabled={busy === current.name}
                    onClick={() => void handleInstall(current)}
                  >
                    <Icon name="download" size={16} />
                    {busy === current.name
                      ? "正在安装…"
                      : enabled
                        ? "重新安装 / 更新"
                        : "安装技能"}
                  </button>
                  {enabled && (
                    <button
                      type="button"
                      className="oaix-settings-btn"
                      disabled={busy === current.name}
                      onClick={() => void handleToggle(current)}
                    >
                      {enabled ? "停用技能" : "启用技能"}
                    </button>
                  )}
                  {enabled && (
                    <button
                      type="button"
                      className="oaix-settings-btn"
                      disabled={busy === current.name}
                      onClick={() => void handleRemove(current)}
                    >
                      <Icon name="trash" size={16} />
                      卸载技能
                    </button>
                  )}
                </>
              ) : current.removable ? (
                <>
                  <button
                    type="button"
                    className="oaix-settings-btn"
                    disabled={busy === current.name}
                    onClick={() => handleRemove(current)}
                  >
                    <Icon name="trash" size={16} />
                    卸载技能
                  </button>
                  <button
                    type="button"
                    className="oaix-settings-btn primary"
                    disabled={busy === current.name}
                    onClick={() => handleToggle(current)}
                  >
                    {enabled ? "停用技能" : "启用技能"}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="oaix-settings-btn"
                  onClick={() => handleToggle(current)}
                >
                  {enabled ? "停用技能" : "启用技能"}
                </button>
              )}
            </div>
          </aside>
        )}
      </div>

      {installTarget && (
        <div
          className="oaix-dialog-backdrop"
          onClick={() => {
            if (!installing) setInstallTarget(null);
          }}
        >
          <div className="oaix-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="oaix-dialog-head">
              <span className="oaix-dialog-ico">
                <Icon name="download" size={18} />
              </span>
              <div>
                <b>需要安装音视频引擎</b>
                <p>
                  「{installTarget.title}」依赖 ffmpeg，本机还没有可用的版本。
                  {media?.installable
                    ? `安装会下载约 ${sizeLabel(media?.pack?.downloadBytes)} 的官方包，安装后占用约 ${sizeLabel(media?.pack?.installBytes)} 磁盘空间，只在本机保存，可随时删除。`
                    : "当前平台暂不支持自动下载，需要你手动安装 ffmpeg 后再启用。"}
                </p>
              </div>
            </div>

            {installing && (
              <div className="oaix-engine-progress">
                <div className="oaix-engine-bar">
                  <span style={{ width: `${media?.job.percent ?? 0}%` }} />
                </div>
                <p>
                  {media?.job.state === "extracting"
                    ? "正在解压安装…"
                    : `正在下载… ${media?.job.percent ?? 0}%（${sizeLabel(media?.job.receivedBytes)} / ${sizeLabel(media?.job.totalBytes)}）`}
                </p>
              </div>
            )}

            <div className="oaix-dialog-actions">
              <button
                type="button"
                className="oaix-settings-btn"
                disabled={installing}
                onClick={() => setInstallTarget(null)}
              >
                {installing ? "安装中…" : "暂不安装"}
              </button>
              <button
                type="button"
                className="oaix-settings-btn primary"
                disabled={installing || !media?.installable}
                onClick={() => void beginInstall()}
              >
                {installing ? "正在安装…" : "同意并安装"}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="oaix-toast">{toast}</div>}
    </div>
  );
}
