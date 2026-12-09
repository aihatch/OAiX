import { Hono } from "hono";
import { getUserProfile, updateUserProfile } from "../persistence/profileStore";

/**
 * 本机用户资料：默认取系统账户名/头像，用户可在设置里覆盖昵称与头像。
 * 只保存在本机 data/profile.json；不联网。
 */
export const profileRoute = new Hono();

profileRoute.get("/api/profile", (c) => c.json(getUserProfile()));

profileRoute.patch("/api/profile", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    return c.json(updateUserProfile({ name: body.name, avatar: body.avatar }));
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "保存失败" }, 400);
  }
});
