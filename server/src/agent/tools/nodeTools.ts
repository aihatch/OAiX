import { createHash } from "node:crypto";
import { assertNetworkAllowed } from "../../desktop/network";
import type { AgentTool } from "./types";

/**
 * Node 端工具：只读/计算类能力，风险 R0，由 Agent 直接调用。
 */
export const nodeTools: AgentTool[] = [
  {
    name: "get_current_time",
    description: "获取服务器当前的日期、时间、星期与 ISO 时间戳",
    risk: "R0",
    parameters: {
      type: "object",
      properties: {
        timezone: {
          type: "string",
          description: "可选时区，如 Asia/Shanghai；缺省用服务器本地时区",
        },
      },
    },
    run: async () => {
      const now = new Date();
      const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
      return {
        iso: now.toISOString(),
        local: now.toLocaleString("zh-CN", { hour12: false }),
        weekday: weekdays[now.getDay()],
        timestamp: now.getTime(),
      };
    },
  },
  {
    name: "fetch_webpage",
    description: "抓取指定 URL 的网页，提取标题与正文纯文本摘要（去除脚本/样式/标签）",
    risk: "R0",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "要抓取的网页地址（http/https）" },
        maxChars: { type: "number", description: "正文最大保留字符数，默认 2000" },
      },
      required: ["url"],
    },
    run: async (input) => {
      const url = String(input.url ?? "");
      const maxChars = Number(input.maxChars ?? 2000);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        assertNetworkAllowed(url, "网页抓取");
        const res = await fetch(url, {
          signal: controller.signal,
          headers: { "User-Agent": "LLAssistant/1.0 (web; +https://local)" },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const html = await res.text();

        const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        const title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : "";

        const text = html
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<[^>]+>/g, " ")
          .replace(/&nbsp;/g, " ")
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/\s+/g, " ")
          .trim();

        return {
          url,
          title,
          summary: text.slice(0, maxChars),
          length: text.length,
        };
      } catch (err) {
        return {
          url,
          error: err instanceof Error ? err.message : "抓取失败",
        };
      } finally {
        clearTimeout(timer);
      }
    },
  },
  {
    name: "convert_timestamp",
    description:
      "Unix 时间戳（秒或毫秒）与日期文本互转；to_date 把时间戳转成可读日期，to_timestamp 把日期文本转成时间戳",
    risk: "R0",
    parameters: {
      type: "object",
      properties: {
        value: {
          type: "string",
          description: "时间戳数字（秒/毫秒）或日期文本（如 2026-11-16 14:30）",
        },
        direction: {
          type: "string",
          enum: ["to_date", "to_timestamp"],
          description: "转换方向，缺省按输入自动判断",
        },
      },
      required: ["value"],
    },
    run: async (input) => {
      const raw = String(input.value ?? "").trim();
      if (!raw) return { error: "缺少待转换的 value" };

      const direction: string =
        input.direction === "to_date" || input.direction === "to_timestamp"
          ? input.direction
          : /^\d+$/.test(raw)
            ? "to_date"
            : "to_timestamp";

      try {
        if (direction === "to_date") {
          const digits = raw.replace(/\D/g, "");
          if (!digits) return { error: "时间戳格式无效" };
          const ms = digits.length >= 13 ? Number(digits) : Number(digits) * 1000;
          const date = new Date(ms);
          if (Number.isNaN(date.getTime())) return { error: "时间戳无法解析" };
          const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
          return {
            direction,
            timestamp: Math.floor(date.getTime() / 1000),
            timestampMs: date.getTime(),
            iso: date.toISOString(),
            local: date.toLocaleString("zh-CN", { hour12: false }),
            weekday: weekdays[date.getDay()],
          };
        }

        const date = new Date(raw);
        if (Number.isNaN(date.getTime())) return { error: "日期文本无法解析" };
        return {
          direction,
          timestamp: Math.floor(date.getTime() / 1000),
          timestampMs: date.getTime(),
          iso: date.toISOString(),
          local: date.toLocaleString("zh-CN", { hour12: false }),
        };
      } catch (err) {
        return { error: err instanceof Error ? err.message : "转换失败" };
      }
    },
  },
  {
    name: "hash_text",
    description:
      "计算一段文本的摘要哈希，用于校验完整性或生成定长指纹，支持 md5 / sha1 / sha256 / sha512",
    risk: "R0",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "待哈希的原始文本" },
        algorithm: {
          type: "string",
          enum: ["md5", "sha1", "sha256", "sha512"],
          description: "哈希算法，默认 sha256",
        },
      },
      required: ["text"],
    },
    run: async (input) => {
      const text = String(input.text ?? "");
      const algorithm = String(input.algorithm ?? "sha256").toLowerCase();
      const allowed = ["md5", "sha1", "sha256", "sha512"];
      if (!allowed.includes(algorithm)) {
        return { error: `不支持的算法 ${algorithm}，可选 ${allowed.join("/")}` };
      }
      const digest = createHash(algorithm).update(text, "utf8").digest("hex");
      return { algorithm, length: digest.length, hash: digest };
    },
  },
];
