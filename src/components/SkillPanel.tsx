import React, { useEffect, useMemo, useState } from "react";
import { fetchSkills, type SkillView } from "../config/skills";
import Icon, { type IconName } from "./icons";

type Group = "office" | "system" | "dev" | "custom";
type Tab = "常用" | "全部" | "办公" | "系统" | "编程" | "自定义";

interface Item {
  key: string;
  title: string;
  desc: string;
  group: Group;
  icon: IconName;
  command?: string;
}

const CATALOG: Item[] = [
  { key: "polish-writing", title: "写作润色", desc: "保留原意，改善表达与语气", group: "office", icon: "file", command: "polish-writing" },
  { key: "extract-summary", title: "要点提炼", desc: "长文压缩为结论与大纲", group: "office", icon: "book", command: "extract-summary" },
  { key: "ppt", title: "PPT 生成", desc: "提纲生成可编辑演示文稿", group: "office", icon: "presentation", command: "ppt" },
  { key: "word", title: "Word 排版", desc: "公文与报告排版，自动页码", group: "office", icon: "file", command: "word" },
  { key: "excel", title: "Excel 分析", desc: "统计摘要与可编辑公式", group: "office", icon: "grid", command: "excel" },
  { key: "pdf", title: "PDF 处理", desc: "提取正文、合并与拆分", group: "office", icon: "pdf", command: "pdf" },
  { key: "record", title: "屏幕录制", desc: "录屏并转写字幕与逐字稿", group: "system", icon: "record", command: "record" },
  { key: "clean", title: "清理电脑垃圾", desc: "扫描缓存，确认后移入废纸篓", group: "system", icon: "trash", command: "clean" },
  { key: "startup", title: "开机自启管理", desc: "查看并关闭启动项", group: "system", icon: "power", command: "startup" },
  { key: "coding", title: "编程", desc: "在指定目录创建或完善项目，写代码并验证", group: "dev", icon: "code", command: "coding" },
  { key: "explain-code", title: "代码解释", desc: "逐行讲清逻辑与边界", group: "dev", icon: "code", command: "explain-code" },
  { key: "web", title: "网页原型", desc: "从需求生成可运行 HTML", group: "dev", icon: "code", command: "web" },
];

const COMMON_KEYS = new Set([
  "polish-writing",
  "extract-summary",
  "ppt",
  "word",
  "excel",
  "pdf",
  "record",
  "clean",
  "startup",
  "coding",
  "explain-code",
  "web",
]);

const GROUP_TITLE: Record<Group, string> = {
  office: "办公文档",
  system: "系统与媒体",
  dev: "编程",
  custom: "我的技能",
};

export default function SkillPanel({
  onClose,
  onPick,
  query = "",
}: {
  onClose: () => void;
  onPick: (item: Item) => void;
  query?: string;
}) {
  const [search, setSearch] = useState(query);
  const [tab, setTab] = useState<Tab>("常用");
  const [skills, setSkills] = useState<SkillView[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);

  useEffect(() => {
    setSearch(query);
    if (query) setTab("全部");
  }, [query]);

  const installed = useMemo(() => new Set(skills.filter((skill) => skill.enabled).map((skill) => skill.name)), [skills]);

  const items = useMemo<Item[]>(() => {
    const extras = skills
      .filter((skill) => !CATALOG.some((item) => item.key === skill.name))
      .map<Item>((skill) => ({
        key: skill.name,
        title: skill.title || skill.name,
        desc: skill.description || "自定义技能",
        group: "custom",
        icon: skill.source === "local" ? "skills" : "spark",
        command: skill.name,
      }));
    return [...CATALOG, ...extras];
  }, [skills]);

  const filtered = useMemo(() => {
    const key = search.trim().toLowerCase();
    return items.filter((item) => {
      const matchTab =
        tab === "全部" ||
        (tab === "常用" && (COMMON_KEYS.has(item.key) || item.group === "custom")) ||
        (tab === "办公" && item.group === "office") ||
        (tab === "系统" && item.group === "system") ||
        (tab === "编程" && item.group === "dev") ||
        (tab === "自定义" && item.group === "custom");
      if (!matchTab) return false;
      if (!key) return true;
      return item.title.toLowerCase().includes(key) || item.desc.toLowerCase().includes(key) || Boolean(item.command?.includes(key));
    });
  }, [items, search, tab]);

  const pickable = useMemo(
    () => filtered.filter((item) => item.command && installed.has(item.command)),
    [filtered, installed]
  );

  useEffect(() => {
    if (!pickable.some((item) => item.key === activeKey)) {
      setActiveKey(pickable[0]?.key ?? null);
    }
  }, [pickable, activeKey]);

  useEffect(() => {
    fetchSkills().then(setSkills).catch(() => undefined);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter") return;
      const current = pickable.findIndex((item) => item.key === activeKey);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (pickable.length === 0) return;
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const next = current < 0 ? (delta > 0 ? 0 : pickable.length - 1) : (current + delta + pickable.length) % pickable.length;
        setActiveKey(pickable[next].key);
        return;
      }
      if (event.key === "Enter" && current >= 0 && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        onPick(pickable[current]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeKey, onClose, onPick, pickable]);

  const groups = (["office", "system", "dev", "custom"] as Group[]).filter((group) =>
    filtered.some((item) => item.group === group)
  );

  return (
    <div className="oaix-skill-panel" role="dialog" aria-label="选择技能">
      <div className="oaix-skill-panel-head">
        <span className="oaix-skill-search">
          <Icon name="search" size={19} />
          <input
            autoFocus={!query}
            value={search}
            placeholder="搜索技能，或输入 / 技能名"
            onChange={(event) => setSearch(event.target.value)}
          />
        </span>
        <button type="button" className="oaix-panel-esc" onClick={onClose}>
          Esc 关闭
        </button>
      </div>

      <div className="oaix-skill-tabs">
        {(["常用", "全部", "办公", "系统", "编程", "自定义"] as Tab[]).map((item) => (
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

      <div className="oaix-skill-list">
        {groups.map((group) => (
          <section key={group} className="oaix-skill-group">
            <div className="oaix-skill-group-label">{GROUP_TITLE[group]}</div>
            <div className="oaix-skill-rows">
              {filtered
                .filter((item) => item.group === group)
                .map((item) => {
                  const enabled = item.command ? installed.has(item.command) : false;
                  const status = enabled ? "已启用" : "未启用";
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className={`oaix-skill-row${activeKey === item.key ? " is-active" : ""}${enabled ? "" : " is-planned"}`}
                      onClick={() => enabled && onPick(item)}
                      onMouseEnter={() => enabled && setActiveKey(item.key)}
                      disabled={!enabled}
                      title={enabled ? `插入 /${item.command}` : "在技能中心启用后可用"}
                    >
                      <span className={`oaix-skill-ico ${group}`}>
                        <Icon name={item.icon} size={20} />
                      </span>
                      <span className="oaix-skill-row-text">
                        <b>{item.title}</b>
                        <span>{item.desc}</span>
                      </span>
                      <span className={`oaix-skill-status${enabled ? " on" : " planned"}`}>
                        {status}
                      </span>
                    </button>
                  );
                })}
            </div>
          </section>
        ))}

        {filtered.length === 0 && <div className="oaix-skill-empty">没有匹配的技能</div>}
      </div>

      <div className="oaix-skill-panel-foot">
        <span>↑↓ 选择 · Enter 确认 · 点击插入指令</span>
      </div>
    </div>
  );
}
