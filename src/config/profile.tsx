import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { apiFetch, resetAgentEndpoint } from "../desktop/endpoint";

export interface UserProfile {
  name: string;
  avatar: string;
  systemUsername: string;
  systemAvatar: string;
  customAvatar: boolean;
  homeDir: string;
  workspaceRoot: string;
  updatedAt: string;
}

export interface ProfilePatch {
  name?: string;
  avatar?: string;
}

const FALLBACK_PROFILE: UserProfile = {
  name: "本机用户",
  avatar: "",
  systemUsername: "",
  systemAvatar: "",
  customAvatar: false,
  homeDir: "",
  workspaceRoot: "",
  updatedAt: "",
};

interface ProfileContextValue {
  profile: UserProfile;
  ready: boolean;
  save: (patch: ProfilePatch) => Promise<UserProfile>;
  refresh: () => Promise<void>;
}

const ProfileContext = createContext<ProfileContextValue>({
  profile: FALLBACK_PROFILE,
  ready: false,
  save: async () => FALLBACK_PROFILE,
  refresh: async () => undefined,
});

async function readProfile(res: Response): Promise<UserProfile> {
  const data = (await res.json().catch(() => ({}))) as Partial<UserProfile> & { error?: string };
  if (!res.ok) throw new Error(data.error || `读取个人资料失败（${res.status}）`);
  return { ...FALLBACK_PROFILE, ...data };
}

export async function fetchProfile(): Promise<UserProfile> {
  return readProfile(await apiFetch("/api/profile"));
}

export async function patchProfile(patch: ProfilePatch): Promise<UserProfile> {
  return readProfile(
    await apiFetch("/api/profile", {
      method: "PATCH",
      body: JSON.stringify(patch),
    })
  );
}

export function ProfileProvider({ children }: { children: React.ReactNode }) {
  const [profile, setProfile] = useState<UserProfile>(FALLBACK_PROFILE);
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    // 首次启动时 WebView 往往先于 sidecar 就绪，资料请求会短暂失败。
    // 这里按退避重试并重新解析端点，避免把“本机用户”这种占位资料留到界面上。
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        setProfile(await fetchProfile());
        setReady(true);
        return;
      } catch {
        resetAgentEndpoint();
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
    setReady(true);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const save = useCallback(async (patch: ProfilePatch) => {
    const next = await patchProfile(patch);
    setProfile(next);
    return next;
  }, []);

  const value = useMemo(
    () => ({ profile, ready, save, refresh }),
    [profile, ready, save, refresh]
  );

  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>;
}

export function useProfile(): ProfileContextValue {
  return useContext(ProfileContext);
}

const AVATAR_COLORS = ["#2f7d6d", "#4f73b8", "#8b63a8", "#b06a46", "#3f7f96", "#7a7a45"];

function hashName(name: string): number {
  let hash = 0;
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) >>> 0;
  }
  return hash;
}

/** 没有系统头像时生成本地首字母头像，不依赖任何外部头像服务。 */
export function avatarSource(profile: Pick<UserProfile, "name" | "avatar" | "systemUsername">): string {
  if (profile.avatar) return profile.avatar;
  const name = profile.name || profile.systemUsername || "OAiX";
  const initial = Array.from(name.trim())[0]?.toUpperCase() || "O";
  const color = AVATAR_COLORS[hashName(name) % AVATAR_COLORS.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" rx="64" fill="${color}"/><text x="64" y="82" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif" font-size="54" font-weight="600" fill="#fff">${initial.replace(
    /[<&>"]/g,
    ""
  )}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
