import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * MCP server 配置持久化（阶段 6）。
 * 一期支持两种传输：stdio（子进程命令）与 Streamable HTTP（URL + 可选鉴权头）。
 * 运行时连接与工具聚合在 agent/tools/mcpTools.ts；本模块只负责登记与状态。
 */

export type McpTransport = "stdio" | "http";

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpTransport;
  /** stdio：可执行命令 */
  command?: string;
  /** stdio：命令参数 */
  args?: string[];
  /** stdio：环境变量 */
  env?: Record<string, string>;
  /** http：端点 URL */
  url?: string;
  /** http：附加请求头（如鉴权） */
  headers?: Record<string, string>;
  enabled: boolean;
  status?: "unknown" | "connected" | "error";
  error?: string;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const MCP_FILE = join(__dirname, "..", "..", "data", "mcp.json");

interface McpFile {
  servers: McpServerConfig[];
}

function readFile(): McpFile {
  try {
    if (!existsSync(MCP_FILE)) return { servers: [] };
    const parsed = JSON.parse(readFileSync(MCP_FILE, "utf-8")) as McpFile;
    return { servers: parsed.servers ?? [] };
  } catch {
    return { servers: [] };
  }
}

let cache: McpFile = readFile();

export function listServers(): McpServerConfig[] {
  return cache.servers.map((s) => ({ ...s }));
}

export function getServer(id: string): McpServerConfig | undefined {
  return cache.servers.find((s) => s.id === id);
}

export function addServer(config: Omit<McpServerConfig, "id" | "status" | "error">): McpServerConfig {
  const server: McpServerConfig = {
    ...config,
    id: `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    status: "unknown",
  };
  cache.servers.push(server);
  persist();
  return server;
}

export function updateServer(id: string, patch: Partial<McpServerConfig>): McpServerConfig | null {
  const server = cache.servers.find((s) => s.id === id);
  if (!server) return null;
  Object.assign(server, patch);
  persist();
  return { ...server };
}

export function removeServer(id: string): void {
  cache.servers = cache.servers.filter((s) => s.id !== id);
  persist();
}

function persist(): void {
  try {
    mkdirSync(dirname(MCP_FILE), { recursive: true });
    writeFileSync(MCP_FILE, JSON.stringify(cache, null, 2), "utf-8");
  } catch {
    /* 写入失败不影响内存态运行 */
  }
}
