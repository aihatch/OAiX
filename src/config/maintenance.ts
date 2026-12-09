import { apiFetch } from "../desktop/endpoint";

export interface UpdateInfo {
  ok: boolean;
  status: "latest" | "available" | "no-release" | "error";
  currentVersion: string;
  latestVersion?: string;
  releaseUrl?: string;
  notes?: string;
  publishedAt?: string;
  checkedAt: string;
  message: string;
  platform: "macos" | "windows" | "linux" | "unknown";
  arch: string;
  installKind: "dmg" | "exe" | "msi" | "source" | "release";
  downloadUrl?: string;
  assetName?: string;
  sourceUrl?: string;
}

export interface CacheInfo {
  bytes: number;
  files: number;
  targets: string[];
}

export interface AppVersion {
  version: string;
  repository: string;
  releasesUrl: string;
}

export interface AppPaths {
  dataDir: string;
  files: {
    audit: string;
    allowlist: string;
    desktop: string;
    providers: string;
  };
}

export async function fetchUpdateInfo(force = false): Promise<UpdateInfo> {
  const res = await apiFetch(`/api/app/update${force ? "?force=1" : ""}`);
  if (!res.ok) throw new Error(`update ${res.status}`);
  return (await res.json()) as UpdateInfo;
}

export async function fetchAppVersion(): Promise<AppVersion> {
  const res = await apiFetch("/api/app/version");
  if (!res.ok) throw new Error(`version ${res.status}`);
  return (await res.json()) as AppVersion;
}

export async function fetchAppPaths(): Promise<AppPaths> {
  const res = await apiFetch("/api/app/paths");
  if (!res.ok) throw new Error(`paths ${res.status}`);
  return (await res.json()) as AppPaths;
}

export async function fetchCacheInfo(): Promise<CacheInfo> {
  const res = await apiFetch("/api/app/cache");
  if (!res.ok) throw new Error(`cache ${res.status}`);
  return (await res.json()) as CacheInfo;
}

export async function clearAppCache(): Promise<{
  ok: boolean;
  freedBytes: number;
  removed: number;
  failed: string[];
}> {
  const res = await apiFetch("/api/app/cache/clear", { method: "POST" });
  if (!res.ok) throw new Error(`clear cache ${res.status}`);
  return (await res.json()) as {
    ok: boolean;
    freedBytes: number;
    removed: number;
    failed: string[];
  };
}

export function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
