import { Hono } from "hono";
import { installJobView, mediaStatus, startInstall } from "../media/installer";
import { resetMediaBinCache } from "../agent/tools/shared/mediaBin";

/**
 * 音视频引擎（ffmpeg/ffprobe）的安装状态与安装动作。
 * 前端在技能中心和媒体技能启用流程里轮询 /api/tools/media。
 */
export const toolsRoute = new Hono();

toolsRoute.get("/api/tools/media", (c) => {
  const status = mediaStatus();
  // 安装完成或系统里新装了 ffmpeg 时，让媒体工具重新探测。
  if (status.installed) resetMediaBinCache();
  return c.json(status);
});

toolsRoute.post("/api/tools/media/install", (c) => {
  const result = startInstall();
  return c.json({ ...result, status: mediaStatus() }, result.started ? 200 : 400);
});

toolsRoute.get("/api/tools/media/job", (c) => c.json(installJobView()));