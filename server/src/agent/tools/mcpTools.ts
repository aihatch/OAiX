import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { accessSync, constants, mkdirSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { listServers, updateServer, type McpServerConfig } from "../../persistence/mcpStore";
import { assertNetworkAllowed } from "../../desktop/network";
import type { AgentTool } from "./types";
import type { Risk } from "../../desktop/permission";

/**
 * MCP 服务自报的 readOnlyHint 不可信，不能据此降低风险；
 * 只在工具名命中写入/执行/操作类关键词时升到 R3，其余保持 R2。
 */
const MCP_MUTATING_TOOL = /(delete|remove|write|edit|update|create|execute|exec|run|shell|command|kill|terminate|publish|send|upload|drop|reset|truncate|format|install|uninstall|move|copy|rename|click|type|press|navigate|evaluate|close|open|submit)/i;
const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, "..", "..", "..", "data");

export function classifyMcpRisk(toolName: string): Risk {
  return MCP_MUTATING_TOOL.test(toolName) ? "R3" : "R2";
}

interface McpConnection {
  signature: string;
  client: Client;
  tools: AgentTool[];
}

const connections = new Map<string, McpConnection>();

/** GUI 应用启动时 PATH 往往只有 /usr/bin:/bin；补齐常见的 Node / Homebrew / nvm 目录 */
function toolchainDirs(): string[] {
  const dirs = new Set<string>();
  for (const entry of String(process.env.PATH ?? "").split(delimiter)) {
    if (entry) dirs.add(entry);
  }

  if (process.platform === "win32") {
    const appData = process.env.APPDATA;
    if (appData) dirs.add(join(appData, "npm"));
  } else {
    dirs.add("/opt/homebrew/bin");
    dirs.add("/usr/local/bin");
    dirs.add("/usr/bin");
    dirs.add("/bin");
    dirs.add(join(homedir(), ".volta", "bin"));
    dirs.add(join(homedir(), ".local", "bin"));

    const nvmRoot = join(homedir(), ".nvm", "versions", "node");
    try {
      const versions = readdirSync(nvmRoot)
        .filter((version) => statSync(join(nvmRoot, version, "bin")).isDirectory())
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const version of versions.slice(0, 3)) {
        dirs.add(join(nvmRoot, version, "bin"));
      }
    } catch {
      // 未使用 nvm 时忽略
    }

    const fnmRoot = join(homedir(), ".local", "share", "fnm", "node-versions");
    try {
      const versions = readdirSync(fnmRoot)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const version of versions.slice(0, 3)) {
        dirs.add(join(fnmRoot, version, "installation", "bin"));
      }
    } catch {
      // 未使用 fnm 时忽略
    }
  }

  return [...dirs];
}

function executableIn(dir: string, command: string): string | null {
  const candidate = join(dir, command);
  try {
    if (!statSync(candidate).isFile()) return null;
    accessSync(candidate, constants.X_OK);
    return candidate;
  } catch {
    return null;
  }
}

/** 把 npx / node 等命令解析成绝对路径，并把其所在目录补进子进程 PATH */
function resolveStdioCommand(command: string, dirs: string[]): { command: string; dirs: string[] } {
  if (isAbsolute(command)) {
    return { command, dirs: [dirname(command), ...dirs] };
  }

  for (const dir of dirs) {
    const found = executableIn(dir, command);
    if (found) return { command: found, dirs: [dirname(found), ...dirs] };
  }
  return { command, dirs };
}


function signature(server: McpServerConfig): string {
  return JSON.stringify([
    server.id,
    server.transport,
    server.command,
    server.args,
    server.env,
    server.url,
    server.headers,
    server.enabled,
  ]);
}

async function connect(server: McpServerConfig): Promise<McpConnection> {
  let transport;
  let stderrTail = "";
  if (server.transport === "http") {
    assertNetworkAllowed(String(server.url), `MCP 服务「${server.name}」`);
    transport = new StreamableHTTPClientTransport(new URL(String(server.url)), {
      requestInit: { headers: server.headers ?? {} },
    });
  } else {
    const userPath = String(server.env?.PATH ?? "")
      .split(delimiter)
      .filter(Boolean);
    const baseDirs = [...userPath, ...toolchainDirs()];
    const resolved = resolveStdioCommand(String(server.command ?? ""), baseDirs);
    const searchDirs = [...new Set(resolved.dirs)];
    const childEnv: Record<string, string> = {
      ...getDefaultEnvironment(),
      ...(server.env ?? {}),
      PATH: searchDirs.join(delimiter),
    };
    if (process.platform === "win32") {
      childEnv.PATHEXT = process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";
    }

    mkdirSync(DATA_DIR, { recursive: true });
    const stdio = new StdioClientTransport({
      command: resolved.command,
      args: server.args ?? [],
      env: childEnv,
      // 相对路径产物（如 memory.json）统一落在 OAiX 数据目录，避免在运行时目录或用户主目录散落。
      cwd: DATA_DIR,
      stderr: "pipe",
    });
    // pipe 必须持续消费，否则日志较多的 MCP 子进程会被 stderr 缓冲反压卡住。
    stdio.stderr?.on("data", (chunk: Buffer | string) => {
      stderrTail = `${stderrTail}${chunk.toString()}`.slice(-1200);
    });
    transport = stdio;
  }

  const client = new Client(
    { name: "oaix-agent", version: "0.1.0" },
    { capabilities: {} }
  );
  try {
    await client.connect(transport);
  } catch (error) {
    const message = error instanceof Error ? error.message : "MCP 连接失败";
    throw new Error(stderrTail.trim() ? `${message}；${stderrTail.trim()}` : message);
  }

  const listed = await client.listTools();
  const tools: AgentTool[] = (listed.tools ?? []).map((tool) => ({
    name: `mcp__${server.id}__${tool.name}`,
    description: `[${server.name}] ${tool.description ?? tool.name}`,
    risk: classifyMcpRisk(tool.name),
    permissionTitle: `调用 MCP 工具：${tool.name}`,
    permissionDetail: (args) => `${server.name} · ${JSON.stringify(args).slice(0, 300)}`,
    parameters:
      (tool.inputSchema as Record<string, unknown> | undefined) ?? {
        type: "object",
        properties: {},
      },
    run: async (args) => {
      const result = await callServerTool(server, tool.name, args);
      return {
        isError: Boolean(result.isError),
        content: result.content,
        structuredContent: result.structuredContent,
      };
    },
  }));

  return { signature: signature(server), client, tools };
}

async function disconnect(connection: McpConnection): Promise<void> {
  try {
    await connection.client.close();
  } catch {
    /* 断开失败忽略 */
  }
}

interface McpCallResult {
  isError?: boolean;
  content?: unknown;
  structuredContent?: unknown;
}

/**
 * 调用 MCP 工具。长连接可能因为子进程崩溃、网络切换或配置变更失效：
 * 先尝试当前连接，失败就丢弃缓存并重连一次；重连成功后再执行工具。
 * 这样用户不需要重启 App 才能恢复 MCP。
 */
async function callServerTool(
  server: McpServerConfig,
  toolName: string,
  args: Record<string, unknown>
): Promise<McpCallResult> {
  if (!server.enabled) throw new Error(`MCP 服务「${server.name}」已停用`);

  let connection = connections.get(server.id);
  if (connection && connection.signature !== signature(server)) {
    connections.delete(server.id);
    await disconnect(connection);
    connection = undefined;
  }
  if (!connection) {
    connection = await connect(server);
    connections.set(server.id, connection);
    updateServer(server.id, { status: "connected", error: undefined });
  }

  try {
    return (await connection.client.callTool({
      name: toolName,
      arguments: args,
    })) as McpCallResult;
  } catch (firstError) {
    if (connections.get(server.id) === connection) {
      connections.delete(server.id);
      await disconnect(connection);
    }

    try {
      const fresh = await connect(server);
      connections.set(server.id, fresh);
      updateServer(server.id, { status: "connected", error: undefined });
      return (await fresh.client.callTool({
        name: toolName,
        arguments: args,
      })) as McpCallResult;
    } catch (retryError) {
      const message = retryError instanceof Error ? retryError.message : "MCP 工具调用失败";
      updateServer(server.id, { status: "error", error: message });
      throw new Error(
        `MCP 工具「${toolName}」调用失败：${message}；首次错误：${
          firstError instanceof Error ? firstError.message : "未知错误"
        }`
      );
    }
  }
}

/** 聚合当前启用 MCP server 的工具；连接失败不阻断主对话 */
export async function collectMcpTools(): Promise<AgentTool[]> {
  const enabled = listServers().filter((server) => server.enabled);
  const activeIds = new Set(enabled.map((server) => server.id));

  for (const [id, connection] of connections) {
    if (!activeIds.has(id)) {
      connections.delete(id);
      await disconnect(connection);
    }
  }

  const tools: AgentTool[] = [];
  for (const server of enabled) {
    const sig = signature(server);
    let connection = connections.get(server.id);
    if (connection && connection.signature !== sig) {
      connections.delete(server.id);
      await disconnect(connection);
      connection = undefined;
    }

    if (!connection) {
      try {
        connection = await connect(server);
        connections.set(server.id, connection);
        updateServer(server.id, { status: "connected", error: undefined });
      } catch (err) {
        const message = err instanceof Error ? err.message : "MCP 连接失败";
        updateServer(server.id, { status: "error", error: message });
        continue;
      }
    }
    tools.push(...connection.tools);
  }

  return tools;
}

/** 单独测试某个 MCP server 的连通性与工具数量 */
export async function testServer(
  id: string
): Promise<{ ok: boolean; toolCount: number; error?: string }> {
  const server = listServers().find((item) => item.id === id);
  if (!server) return { ok: false, toolCount: 0, error: "server 不存在" };

  let connection: McpConnection | null = null;
  try {
    connection = await connect(server);
    updateServer(id, { status: "connected", error: undefined });
    return { ok: true, toolCount: connection.tools.length };
  } catch (err) {
    const message = err instanceof Error ? err.message : "连接失败";
    updateServer(id, { status: "error", error: message });
    return { ok: false, toolCount: 0, error: message };
  } finally {
    if (connection) await disconnect(connection);
  }
}

/** 配置变更后失效缓存，下次聚合时重建 */
export async function invalidateMcpCache(): Promise<void> {
  const all = [...connections.values()];
  connections.clear();
  await Promise.all(all.map(disconnect));
}
