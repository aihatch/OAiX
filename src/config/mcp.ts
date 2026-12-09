import { apiFetch } from "../desktop/endpoint";

/** MCP server 视图（与后端 /api/mcp 返回对齐） */
export interface McpServerView {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabled: boolean;
  status?: "unknown" | "connected" | "error";
  error?: string;
}

export async function fetchMcpServers(): Promise<McpServerView[]> {
  const res = await apiFetch("/api/mcp");
  if (!res.ok) throw new Error(`mcp ${res.status}`);
  return (await res.json()) as McpServerView[];
}

export async function addMcpServer(
  input: Omit<McpServerView, "id" | "status" | "error">
): Promise<McpServerView> {
  const res = await apiFetch("/api/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.message || `add mcp ${res.status}`);
  }
  return (await res.json()) as McpServerView;
}

export async function updateMcpServer(
  id: string,
  patch: Partial<McpServerView>
): Promise<McpServerView> {
  const res = await apiFetch(`/api/mcp/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(`update mcp ${res.status}`);
  return (await res.json()) as McpServerView;
}

export async function deleteMcpServer(id: string): Promise<void> {
  await apiFetch(`/api/mcp/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function testMcpServer(
  id: string
): Promise<{ ok: boolean; toolCount: number; error?: string }> {
  const res = await apiFetch(`/api/mcp/${encodeURIComponent(id)}/test`, { method: "POST" });
  return (await res.json()) as { ok: boolean; toolCount: number; error?: string };
}
