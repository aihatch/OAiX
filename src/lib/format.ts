/** 面向界面展示的统一格式化，避免字节数、时间戳直接裸露。 */

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** 秒 / 毫秒时间戳、ISO 字符串统一输出为本地时间。 */
export function formatDateTime(input: string | number | Date, withSeconds = false): string {
  let date: Date;
  if (input instanceof Date) {
    date = input;
  } else if (typeof input === "number") {
    date = new Date(input < 1e12 ? input * 1000 : input);
  } else {
    const trimmed = input.trim();
    if (!trimmed) return "";
    if (/^\d{10,13}$/.test(trimmed)) {
      const numeric = Number(trimmed);
      date = new Date(numeric < 1e12 ? numeric * 1000 : numeric);
    } else {
      date = new Date(trimmed);
    }
  }
  if (Number.isNaN(date.getTime())) return "";
  const base = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
  return withSeconds ? `${base}:${pad(date.getSeconds())}` : base;
}

const SIZE_HEADER = /(文件大小|大小|体积|字节|bytes?|size)/i;
const TIME_HEADER = /(修改时间|更新时间|创建时间|生成时间|日期|时间|mtime|modified|updated|created|date|time)/i;

function headerText(value: string): string {
  return value.replace(/[`*_]/g, "").trim();
}

function numericCell(value: string): number | null {
  const cleaned = value.replace(/,/g, "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
  return Number(cleaned);
}

/** 根据表头语义把表格单元格转换为可读格式，其他内容原样返回。 */
export function formatTableCell(header: string, value: string): string {
  const cell = value.trim();
  if (!cell || cell === "-" || cell === "—") return cell;
  const head = headerText(header);

  if (TIME_HEADER.test(head)) {
    const numeric = numericCell(cell);
    if (numeric !== null && numeric >= 1e9) return formatDateTime(numeric);
    if (/^\d{4}-\d{2}-\d{2}T/.test(cell)) {
      const formatted = formatDateTime(cell);
      if (formatted) return formatted;
    }
  }

  if (SIZE_HEADER.test(head)) {
    const match = /^([\d,]+(?:\.\d+)?)\s*(B|字节|bytes?)?$/i.exec(cell);
    if (match) return formatBytes(Number(match[1].replace(/,/g, "")));
    return cell;
  }

  return cell;
}
