import type { ReactTool } from "@auipage/react";
import { textTools } from "./textTools";
import { imageTools } from "./imageTools";
import { qrTools } from "./qrTools";

/** 浏览器端工具集合（前端 defineTool，render 组件在消息流中渲染结果卡片） */
export const tools: ReactTool[] = [...textTools, ...imageTools, ...qrTools];
