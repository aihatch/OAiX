import React, { useEffect, useMemo, useState } from "react";
import {
  addMcpServer,
  deleteMcpServer,
  fetchMcpServers,
  testMcpServer,
  updateMcpServer,
  type McpServerView,
} from "../config/mcp";
import { useProfile } from "../config/profile";
import Icon from "./icons";

interface Template {
  key: string;
  name: string;
  desc: string;
  transport: "stdio" | "http";
  command: string;
  args: string[];
  risk: string;
  env?: Record<string, string>;
}

function buildTemplates(workspaceRoot: string): Template[] {
  return [
    {
      key: "filesystem",
      name: "filesystem",
      desc: "安全读写授权目录中的文件",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", workspaceRoot].filter(Boolean),
      risk: "可撤销",
    },
    {
      key: "chrome-devtools",
      name: "chrome-devtools",
      desc: "检查网页、读取控制台与性能数据",
      transport: "stdio",
      command: "npx",
      args: ["-y", "chrome-devtools-mcp@latest"],
      risk: "中风险",
    },
    {
      key: "memory",
      name: "memory",
      desc: "本地知识图谱记忆，跨会话保存实体与关系",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-memory"],
      risk: "可撤销",
    },
    {
      key: "postgres",
      name: "postgres",
      desc: "通过连接串执行 SQL，权限取决于数据库账号",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-postgres"],
      risk: "需授权",
      env: { DATABASE_URL: "postgresql://localhost:5432/oaix" },
    },
  ];
}

function quoteArg(arg: string): string {
  if (!/[\s"']/.test(arg)) return arg;
  // JSON 引号能同时保住空格、引号与 Windows 反斜杠路径。
  return JSON.stringify(arg);
}

/** 支持双引号/单引号与转义，避免带空格的本机路径被拆成多个参数。 */
function splitArgs(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];

    if (quote === "'") {
      if (char === "'") quote = null;
      else current += char;
      continue;
    }

    if (quote === '"') {
      if (char === "\\") {
        const next = input[index + 1];
        if (next === '"' || next === "\\") {
          current += next;
          index += 1;
        } else {
          current += char;
        }
      } else if (char === '"') {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }

    if (char === "\\") {
      const next = input[index + 1];
      if (next && (/\s/.test(next) || next === '"' || next === "'")) {
        current += next;
        index += 1;
      } else {
        current += char;
      }
      continue;
    }

    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }

    if (/\s/.test(char)) {
      if (current) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }

  if (current) args.push(current);
  return args;
}

type Filter = "全部" | "已连接" | "需授权" | "已断开";

interface Draft {
  name: string;
  transport: "stdio" | "http";
  command: string;
  args: string;
  url: string;
  envRows: Array<{ key: string; value: string }>;
  advanced: string;
  enable: boolean;
}

const EMPTY_DRAFT: Draft = {
  name: "",
  transport: "stdio",
  command: "",
  args: "",
  url: "",
  envRows: [],
  advanced: "{}",
  enable: true,
};

function draftFromTemplate(template: Template): Draft {
  return {
    name: template.name,
    transport: template.transport,
    command: template.command,
    args: template.args.map(quoteArg).join("\n"),
    url: "",
    envRows: Object.entries(template.env ?? {}).map(([key, value]) => ({ key, value })),
    advanced: "{}",
    enable: true,
  };
}

export default function McpCenter() {
  const { profile } = useProfile();
  const templates = useMemo(() => buildTemplates(profile.workspaceRoot), [profile.workspaceRoot]);
  const [servers, setServers] = useState<McpServerView[]>([]);
  const [filter, setFilter] = useState<Filter>("全部");
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  const [toolCounts, setToolCounts] = useState<Record<string, number>>({});
  const [drawer, setDrawer] = useState<Draft | null>(null);
  const [drawerError, setDrawerError] = useState("");
  const [drawerTesting, setDrawerTesting] = useState(false);
  const [menuId, setMenuId] = useState<string | null>(null);

  useEffect(() => {
    refresh();
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 2800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  async function refresh() {
    try {
      setServers(await fetchMcpServers());
    } catch {
      /* sidecar 未就绪时保持空列表 */
    }
  }

  const rows = useMemo(() => {
    const actual = servers.map((server) => ({
      kind: "actual" as const,
      id: server.id,
      name: server.name,
      transport: server.transport,
      desc:
        server.transport === "http"
          ? server.url ?? "HTTP 服务"
          : `${server.command ?? ""} ${(server.args ?? []).join(" ")}`.trim(),
      risk: server.transport === "stdio" ? "本机" : "网络",
      enabled: server.enabled,
      status: server.status,
      error: server.error,
      tools: toolCounts[server.id],
      server,
    }));

    const notAdded = templates.filter(
      (template) => !servers.some((server) => server.name === template.name)
    ).map((template) => ({
      kind: "template" as const,
      id: template.key,
      name: template.name,
      transport: template.transport,
      desc: template.desc,
      risk: template.risk,
      enabled: false,
      status: undefined,
      error: undefined,
      template,
    }));

    return [...actual, ...notAdded].filter((row) => {
      if (filter === "全部") return true;
      if (filter === "已连接") return row.status === "connected";
      if (filter === "已断开") return row.status === "error";
      if (filter === "需授权") return row.kind === "template" || row.risk === "高风险" || row.risk === "需授权";
      return true;
    });
  }, [servers, filter, toolCounts, templates]);

  async function handleToggle(server: McpServerView) {
    setBusy(server.id);
    try {
      const next = await updateMcpServer(server.id, { enabled: !server.enabled });
      setServers((prev) => prev.map((item) => (item.id === next.id ? next : item)));
    } catch {
      setToast("切换失败，请检查本地引擎");
    } finally {
      setBusy(null);
    }
  }

  async function handleTest(server: McpServerView) {
    setBusy(server.id);
    try {
      const result = await testMcpServer(server.id);
      setToolCounts((prev) => ({ ...prev, [server.id]: result.toolCount }));
      setServers((prev) =>
        prev.map((item) =>
          item.id === server.id
            ? {
                ...item,
                status: result.ok ? "connected" : "error",
                error: result.ok ? undefined : result.error,
              }
            : item
        )
      );
      setToast(result.ok ? `连接成功，发现 ${result.toolCount} 个工具` : `连接失败：${result.error ?? "未知错误"}`);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "测试失败");
    } finally {
      setBusy(null);
    }
  }

  async function handleDelete(server: McpServerView) {
    setBusy(server.id);
    try {
      await deleteMcpServer(server.id);
      setServers((prev) => prev.filter((item) => item.id !== server.id));
      setMenuId(null);
      setToast(`已移除 ${server.name}`);
    } catch {
      setToast("移除失败");
    } finally {
      setBusy(null);
    }
  }

  function buildPayload(draft: Draft, enabled: boolean) {
    let advanced: Record<string, unknown> = {};
    if (draft.advanced.trim() && draft.advanced.trim() !== "{}") {
      try {
        advanced = JSON.parse(draft.advanced) as Record<string, unknown>;
      } catch {
        throw new Error("高级 JSON 不是合法 JSON");
      }
      const extra = Object.keys(advanced).filter((key) => key !== "headers");
      if (extra.length) throw new Error(`高级 JSON 仅支持 headers，无法识别：${extra.join("、")}`);
      const headers = advanced.headers;
      if (headers !== undefined && (!headers || typeof headers !== "object" || Array.isArray(headers))) {
        throw new Error("headers 必须是键值对象，例如 {\"Authorization\": \"Bearer ...\"}");
      }
    }
    const env = draft.envRows.reduce<Record<string, string>>((acc, row) => {
      if (row.key.trim()) acc[row.key.trim()] = row.value;
      return acc;
    }, {});

    return {
      name: draft.name.trim(),
      transport: draft.transport,
      enabled,
      command: draft.transport === "stdio" ? draft.command.trim() : undefined,
      args: draft.transport === "stdio" ? splitArgs(draft.args) : [],
      url: draft.transport === "http" ? draft.url.trim() : undefined,
      env: draft.transport === "stdio" ? env : {},
      headers: (advanced.headers as Record<string, string>) ?? {},
    };
  }

  async function handleSave(testFirst: boolean) {
    if (!drawer) return;
    setDrawerError("");
    if (!drawer.name.trim()) {
      setDrawerError("请填写服务名称");
      return;
    }
    if (drawer.transport === "stdio" && !drawer.command.trim()) {
      setDrawerError("请填写启动命令");
      return;
    }
    if (drawer.transport === "http" && !drawer.url.trim()) {
      setDrawerError("请填写服务 URL");
      return;
    }

    let payload: ReturnType<typeof buildPayload>;
    try {
      payload = buildPayload(drawer, testFirst ? false : drawer.enable);
    } catch (error) {
      setDrawerError(error instanceof Error ? error.message : "高级 JSON 配置无效");
      return;
    }

    setDrawerTesting(true);
    try {
      const created = await addMcpServer(payload);
      setServers((prev) => [...prev, created]);

      if (testFirst) {
        const result = await testMcpServer(created.id);
        setToolCounts((prev) => ({ ...prev, [created.id]: result.toolCount }));
        setServers((prev) =>
          prev.map((item) =>
            item.id === created.id
              ? { ...item, status: result.ok ? "connected" : "error", error: result.ok ? undefined : result.error }
              : item
          )
        );
        setToast(result.ok ? `连接成功，已保存为未启用 · ${result.toolCount} 个工具` : `连接失败（已保存为未启用）：${result.error ?? "未知错误"}`);
      } else {
        setToast(`已添加 ${created.name}${created.enabled ? " 并启用" : ""}`);
      }
      setDrawer(null);
    } catch (error) {
      setDrawerError(error instanceof Error ? error.message : "保存失败");
    } finally {
      setDrawerTesting(false);
    }
  }

  return (
    <div className="oaix-page oaix-mcp-center">
      <div className="oaix-page-head">
        <div>
          <h1>MCP 服务</h1>
          <p>把文件、浏览器、数据库等外部能力接入同一个助手，权限仍由你控制。</p>
        </div>
        <div className="oaix-page-actions">
          <button type="button" className="oaix-settings-btn primary" onClick={() => setDrawer({ ...EMPTY_DRAFT })}>
            <Icon name="plus" size={17} />
            添加服务
          </button>
        </div>
      </div>

      <div className="oaix-page-toolbar">
        <div className="oaix-tabs">
          {(["全部", "已连接", "需授权", "已断开"] as Filter[]).map((item) => (
            <button
              key={item}
              type="button"
              className={filter === item ? "is-active" : ""}
              onClick={() => setFilter(item)}
            >
              {item}
            </button>
          ))}
        </div>
        <span className="oaix-count">{servers.length} 个已登记 · {templates.filter((template) => !servers.some((server) => server.name === template.name)).length} 个推荐模板</span>
      </div>

      <div className="oaix-mcp-list">
        {rows.map((row) => {
          const connected = row.status === "connected";
          const failed = row.status === "error";
          return (
            <div className={`oaix-mcp-card${row.kind === "template" ? " is-template" : ""}`} key={row.id}>
              <span className={`oaix-mcp-dot${connected ? " on" : failed ? " error" : ""}`} />
              <div className="oaix-mcp-main">
                <div className="oaix-mcp-title">
                  <b>{row.name}</b>
                  <span className="oaix-mcp-tag">{row.transport === "stdio" ? "stdio" : "HTTP"}</span>
                  <span className={`oaix-risk ${row.risk === "高风险" ? "high" : row.risk === "中风险" ? "mid" : ""}`}>
                    {row.risk}
                  </span>
                </div>
                <span className="oaix-mcp-desc">{row.desc || "未配置启动命令"}</span>
                {failed && <span className="oaix-mcp-error">连接失败：{row.error ?? "未知错误"}</span>}
              </div>

              <span className="oaix-mcp-tools">
                {row.kind === "actual" && row.tools !== undefined ? `${row.tools} 个工具` : row.status === "connected" ? "已连接" : "未测试"}
              </span>

              {row.kind === "template" ? (
                <div className="oaix-mcp-actions">
                  <button
                    type="button"
                    className="oaix-settings-link"
                    onClick={() => setDrawer(draftFromTemplate(row.template))}
                    disabled={!profile.workspaceRoot}
                    title={!profile.workspaceRoot ? "正在读取本机工作区" : undefined}
                  >
                    使用模板
                  </button>
                </div>
              ) : (
                <div className="oaix-mcp-actions">
                  <button
                    type="button"
                    className="oaix-settings-btn small"
                    onClick={() => handleTest(row.server)}
                    disabled={busy === row.id}
                  >
                    {busy === row.id ? "测试中…" : "测试"}
                  </button>
                  <label className="oaix-switch small" title={row.enabled ? "已启用" : "已停用"}>
                    <input
                      type="checkbox"
                      checked={row.enabled}
                      disabled={busy === row.id}
                      onChange={() => handleToggle(row.server)}
                    />
                    <span style={{ background: row.enabled ? "var(--oaix-teal)" : "#dfe7e4" }}>
                      <i
                        className="oaix-switch-dot"
                        style={{ transform: row.enabled ? "translateX(15px)" : "none" }}
                      />
                    </span>
                  </label>
                  <button
                    type="button"
                    className="oaix-icon-btn tiny"
                    onClick={() => setMenuId(menuId === row.id ? null : row.id)}
                    aria-label="更多操作"
                  >
                    <Icon name="more" size={17} />
                  </button>
                  {menuId === row.id && (
                    <div className="oaix-inline-menu">
                      <button type="button" className="danger" onClick={() => handleDelete(row.server)}>
                        <Icon name="trash" size={15} />
                        移除服务
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {rows.length === 0 && <div className="oaix-page-empty">当前筛选下没有服务</div>}
      </div>

      <div className="oaix-policy-note">
        <Icon name="shield" size={20} />
        <div>
          <b>策略说明</b>
          <span>stdio 服务以本机进程运行，读取的文件仍受工作区红线约束；高风险工具调用每次都需要确认。</span>
        </div>
      </div>

      {drawer && (
        <div className="oaix-drawer-mask" onClick={() => !drawerTesting && setDrawer(null)}>
          <aside className="oaix-drawer" onClick={(event) => event.stopPropagation()}>
            <div className="oaix-drawer-head">
              <div>
                <h2>添加 MCP 服务</h2>
                <p>支持 stdio 子进程与 Streamable HTTP</p>
              </div>
              <button type="button" className="oaix-icon-btn" onClick={() => setDrawer(null)} aria-label="关闭">
                <Icon name="close" size={20} />
              </button>
            </div>

            <div className="oaix-drawer-body">
              <Field label="服务名称">
                <input
                  value={drawer.name}
                  placeholder="例如 filesystem"
                  onChange={(event) => setDrawer({ ...drawer, name: event.target.value })}
                />
              </Field>

              <div className="oaix-field">
                <span>传输方式</span>
                <div className="oaix-segmented">
                  <button
                    type="button"
                    className={drawer.transport === "stdio" ? "is-active" : ""}
                    onClick={() => setDrawer({ ...drawer, transport: "stdio" })}
                  >
                    stdio 子进程
                  </button>
                  <button
                    type="button"
                    className={drawer.transport === "http" ? "is-active" : ""}
                    onClick={() => setDrawer({ ...drawer, transport: "http" })}
                  >
                    HTTP
                  </button>
                </div>
              </div>

              {drawer.transport === "stdio" ? (
                <>
                  <Field label="命令">
                    <input
                      value={drawer.command}
                      placeholder="npx"
                      onChange={(event) => setDrawer({ ...drawer, command: event.target.value })}
                    />
                  </Field>
                  <Field label="参数">
                    <textarea
                      className="oaix-args-input"
                      rows={3}
                      wrap="off"
                      spellCheck={false}
                      value={drawer.args}
                      placeholder="-y @modelcontextprotocol/server-filesystem /path"
                      onChange={(event) => setDrawer({ ...drawer, args: event.target.value })}
                    />
                  </Field>
                </>
              ) : (
                <Field label="服务 URL">
                  <input
                    value={drawer.url}
                    placeholder="http://localhost:8080/mcp"
                    onChange={(event) => setDrawer({ ...drawer, url: event.target.value })}
                  />
                </Field>
              )}

              {drawer.transport === "stdio" && (
                <div className="oaix-field">
                  <span>环境变量</span>
                  {drawer.envRows.map((row, index) => (
                    <div className="oaix-env-row" key={index}>
                      <input
                        value={row.key}
                        placeholder="KEY"
                        onChange={(event) => {
                          const envRows = drawer.envRows.slice();
                          envRows[index] = { ...row, key: event.target.value };
                          setDrawer({ ...drawer, envRows });
                        }}
                      />
                      <input
                        value={row.value}
                        placeholder="value"
                        onChange={(event) => {
                          const envRows = drawer.envRows.slice();
                          envRows[index] = { ...row, value: event.target.value };
                          setDrawer({ ...drawer, envRows });
                        }}
                      />
                      <button
                        type="button"
                        className="oaix-icon-btn tiny"
                        onClick={() => setDrawer({ ...drawer, envRows: drawer.envRows.filter((_, i) => i !== index) })}
                      >
                        <Icon name="close" size={15} />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="oaix-settings-link"
                    onClick={() => setDrawer({ ...drawer, envRows: [...drawer.envRows, { key: "", value: "" }] })}
                  >
                    + 添加变量
                  </button>
                </div>
              )}

              <Field label="高级 JSON（仅支持 headers）">
                <textarea
                  rows={4}
                  value={drawer.advanced}
                  onChange={(event) => setDrawer({ ...drawer, advanced: event.target.value })}
                />
              </Field>

              <label className="oaix-check-row">
                <input
                  type="checkbox"
                  checked={drawer.enable}
                  onChange={(event) => setDrawer({ ...drawer, enable: event.target.checked })}
                />
                保存后立即启用
              </label>

              {drawerError && <div className="oaix-drawer-error">{drawerError}</div>}
            </div>

            <div className="oaix-drawer-foot">
              <button
                type="button"
                className="oaix-settings-btn"
                disabled={drawerTesting}
                onClick={() => handleSave(true)}
              >
                保存并测试
              </button>
              <button
                type="button"
                className="oaix-settings-btn primary"
                disabled={drawerTesting}
                onClick={() => handleSave(false)}
              >
                {drawerTesting ? "保存中…" : drawer.enable ? "保存并启用" : "仅保存"}
              </button>
            </div>
          </aside>
        </div>
      )}

      {toast && <div className="oaix-toast">{toast}</div>}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="oaix-field">
      <span>{label}</span>
      {children}
    </label>
  );
}
