import { mkdir, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import PptxGenJS from "pptxgenjs";
import {
  AlignmentType,
  Document,
  Footer,
  HeadingLevel,
  PageNumber,
  Packer,
  Paragraph,
  TextRun,
} from "docx";
import ExcelJS from "exceljs";
import { PDFDocument } from "pdf-lib";
import { createRequire } from "node:module";
import { displayPath } from "../../config/paths";
import type { AgentTool } from "./types";
import {
  downloadUrl,
  fileStem,
  readWorkspaceBuffer,
  safeStem,
  stampedOutputPath,
  workspaceFilePath,
  writeWorkspaceBuffer,
} from "./shared/workspaceFiles";

const requireFromHere = createRequire(import.meta.url);
const pdfParseFallback = requireFromHere("pdf-parse/lib/pdf-parse.js") as (
  buffer: Buffer,
  options?: Record<string, unknown>
) => Promise<{ numpages: number; text: string; info?: unknown }>;

async function extractPdfText(buffer: Buffer): Promise<{ pages: number; text: string }> {
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      disableFontFace: true,
      useWorkerFetch: false,
    }).promise;
    let text = "";
    for (let index = 1; index <= doc.numPages; index++) {
      const page = await doc.getPage(index);
      const content = await page.getTextContent();
      const pageText = content.items
        .map((item: any) => {
          if (typeof item.str !== "string") return "";
          return item.str + (item.hasEOL ? "\n" : "");
        })
        .join("");
      text += `${pageText.trim()}\n\n`;
      page.cleanup();
    }
    return { pages: doc.numPages, text: text.trim() };
  } catch (err) {
    const parsed = await pdfParseFallback(buffer);
    if (!parsed.text?.trim()) {
      throw new Error(
        `无法提取文字，可能是扫描版 PDF；请在系统或在线 OCR 后再试。${err instanceof Error ? `（${err.message}）` : ""}`
      );
    }
    return { pages: parsed.numpages, text: parsed.text.trim() };
  }
}

const THEME = {
  light: {
    bg: "F6FAF8",
    ink: "102A26",
    muted: "6B7D77",
    accent: "0E8F78",
    soft: "DDEFEA",
    line: "CFE3DD",
  },
  dark: {
    bg: "0E1513",
    ink: "F1F8F5",
    muted: "9AB3AC",
    accent: "4FD1B5",
    soft: "1C3530",
    line: "2B4A43",
  },
};

interface SlideInput {
  title?: unknown;
  bullets?: unknown;
  notes?: unknown;
  eyebrow?: unknown;
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback;
}

function bullets(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean)
    .slice(0, 7);
}

function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/* ------------------------------- PPT ------------------------------- */

async function createPpt(input: Record<string, unknown>) {
  const title = text(input.title, "未命名演示文稿");
  const subtitle = text(input.subtitle);
  const author = text(input.author, "OAiX");
  const themeName = text(input.theme, "light") === "dark" ? "dark" : "light";
  const theme = THEME[themeName];
  const rawSlides = Array.isArray(input.slides) ? (input.slides as SlideInput[]) : [];
  const slides = rawSlides.slice(0, 30);

  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  pptx.author = author;
  pptx.company = "OAiX";
  pptx.subject = subtitle || title;
  pptx.title = title;

  const addFooter = (slide: PptxGenJS.Slide, index: number) => {
    slide.addText(title, {
      x: 0.55,
      y: 7.02,
      w: 6.6,
      h: 0.22,
      fontFace: "PingFang SC",
      fontSize: 9,
      color: theme.muted,
      margin: 0,
    });
    slide.addText(String(index + 1).padStart(2, "0"), {
      x: 12.1,
      y: 7.02,
      w: 0.65,
      h: 0.22,
      fontFace: "Aptos",
      fontSize: 9,
      color: theme.muted,
      align: "right",
      margin: 0,
    });
  };

  const cover = pptx.addSlide();
  cover.background = { color: theme.bg };
  cover.addShape("rect" as any, {
    x: 0,
    y: 0,
    w: 0.18,
    h: 7.5,
    fill: { color: theme.accent },
    line: { color: theme.accent },
  });
  cover.addText("OAiX · LOCAL AI WORKBENCH", {
    x: 0.74,
    y: 1.02,
    w: 7.8,
    h: 0.3,
    fontFace: "Aptos",
    fontSize: 10,
    bold: true,
    charSpacing: 2,
    color: theme.accent,
    margin: 0,
  });
  cover.addText(title, {
    x: 0.72,
    y: 2.28,
    w: 11.4,
    h: 1.6,
    fontFace: "PingFang SC",
    fontSize: 32,
    bold: true,
    color: theme.ink,
    breakLine: false,
    fit: "shrink",
    valign: "middle",
    margin: 0,
  });
  if (subtitle) {
    cover.addText(subtitle, {
      x: 0.75,
      y: 4.05,
      w: 10.6,
      h: 0.8,
      fontFace: "PingFang SC",
      fontSize: 15,
      color: theme.muted,
      valign: "top",
      margin: 0,
    });
  }
  cover.addShape("line" as any, {
    x: 0.76,
    y: 5.16,
    w: 2.1,
    h: 0.04,
    fill: { color: theme.accent },
    line: { color: theme.accent },
  });
  cover.addText(
    new Date().toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }),
    {
      x: 0.75,
      y: 6.32,
      w: 3.4,
      h: 0.3,
      fontFace: "PingFang SC",
      fontSize: 10,
      color: theme.muted,
      margin: 0,
    }
  );

  slides.forEach((raw, index) => {
    const slide = pptx.addSlide();
    slide.background = { color: theme.bg };
    const slideTitle = text(raw.title, `第 ${index + 1} 部分`);
    const eyebrow = text(raw.eyebrow, String(index + 1).padStart(2, "0"));
    const points = bullets(raw.bullets);

    slide.addText(eyebrow, {
      x: 0.72,
      y: 0.56,
      w: 0.8,
      h: 0.35,
      fontFace: "Aptos",
      fontSize: 11,
      bold: true,
      color: theme.accent,
      margin: 0,
    });
    slide.addText(slideTitle, {
      x: 0.72,
      y: 1.0,
      w: 11.7,
      h: 0.95,
      fontFace: "PingFang SC",
      fontSize: 26,
      bold: true,
      color: theme.ink,
      fit: "shrink",
      valign: "top",
      margin: 0,
    });
    slide.addShape("line" as any, {
      x: 0.74,
      y: 2.02,
      w: 11.4,
      h: 0.03,
      fill: { color: theme.line },
      line: { color: theme.line },
    });

    if (points.length) {
      slide.addText(
        points.map((point) => ({
          text: point,
          options: { bullet: { code: "2022" }, breakLine: true },
        })),
        {
          x: 0.78,
          y: 2.38,
          w: 11.3,
          h: 4.1,
          fontFace: "PingFang SC",
          fontSize: 18,
          color: theme.ink,
          breakLine: true,
          paraSpaceAfter: 10,
          valign: "top",
          margin: 0,
        }
      );
    } else {
      slide.addText("要点待补充", {
        x: 0.8,
        y: 2.45,
        w: 11,
        h: 0.6,
        fontFace: "PingFang SC",
        fontSize: 16,
        color: theme.muted,
        margin: 0,
      });
    }

    const notes = text(raw.notes);
    if (notes) {
      try {
        slide.addNotes(notes);
      } catch {
        /* 讲稿失败不影响主文件 */
      }
    }
    addFooter(slide, index + 1);
  });

  if (slides.length === 0) {
    const slide = pptx.addSlide();
    slide.background = { color: theme.bg };
    slide.addText("把大纲贴进对话，我会继续补全页面内容。", {
      x: 0.8,
      y: 2.8,
      w: 11.2,
      h: 1,
      fontFace: "PingFang SC",
      fontSize: 22,
      color: theme.ink,
      margin: 0,
    });
    addFooter(slide, 0);
  }

  const target = stampedOutputPath(title, "pptx", text(input.output) || undefined, "oaix-ppt");
  await mkdir(join(target.abs, ".."), { recursive: true });
  const written = await pptx.writeFile({ fileName: target.abs, compression: true });
  const info = await stat(written || target.abs);
  const rel = target.rel;
  const finalAbs = written || target.abs;
  return {
    ok: true,
    skill: "ppt",
    file: rel,
    path: displayPath(finalAbs),
    download: downloadUrl(rel),
    bytes: info.size,
    slides: slides.length + 1,
    message: `已生成 ${slides.length + 1} 页可编辑演示文稿（${bytes(info.size)}）。`,
  };
}

/* ------------------------------- Word ------------------------------- */

function inlineRuns(markdown: string): TextRun[] {
  const parts = markdown.split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
  return parts.map((part) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return new TextRun({ text: part.slice(2, -2), bold: true, font: "PingFang SC", size: 21 });
    }
    return new TextRun({ text: part, font: "PingFang SC", size: 21 });
  });
}

async function createWord(input: Record<string, unknown>) {
  const title = text(input.title, "未命名文档");
  const subtitle = text(input.subtitle);
  const author = text(input.author, "OAiX");
  const markdown = text(input.markdown);
  const rawSections = Array.isArray(input.sections) ? input.sections : [];

  const children: Paragraph[] = [];
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 600, after: 180 },
      children: [new TextRun({ text: title, bold: true, font: "PingFang SC", size: 36, color: "0F2D28" })],
    })
  );
  if (subtitle) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 200 },
        children: [new TextRun({ text: subtitle, font: "PingFang SC", size: 20, color: "5D7770" })],
      })
    );
  }
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 560 },
      children: [
        new TextRun({ text: `${author} · ${new Date().toLocaleDateString("zh-CN")}`, font: "PingFang SC", size: 18, color: "7A8F89" }),
      ],
    })
  );

  if (markdown) {
    for (const rawLine of markdown.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) {
        children.push(new Paragraph({ spacing: { after: 90 }, children: [] }));
        continue;
      }
      if (line.startsWith("### ")) {
        children.push(
          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            spacing: { before: 220, after: 90 },
            children: [new TextRun({ text: line.slice(4), bold: true, font: "PingFang SC", size: 23, color: "0E8F78" })],
          })
        );
      } else if (line.startsWith("## ")) {
        children.push(
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            spacing: { before: 280, after: 110 },
            children: [new TextRun({ text: line.slice(3), bold: true, font: "PingFang SC", size: 27, color: "0F2D28" })],
          })
        );
      } else if (line.startsWith("# ")) {
        children.push(
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            spacing: { before: 320, after: 120 },
            children: [new TextRun({ text: line.slice(2), bold: true, font: "PingFang SC", size: 30, color: "0F2D28" })],
          })
        );
      } else if (/^[-*] /.test(line)) {
        children.push(
          new Paragraph({
            bullet: { level: 0 },
            spacing: { after: 70 },
            children: inlineRuns(line.slice(2)),
          })
        );
      } else if (/^\d+\. /.test(line)) {
        const body = line.replace(/^\d+\.\s+/, "");
        children.push(
          new Paragraph({
            numbering: { reference: "oaix-numbering", level: 0 },
            spacing: { after: 70 },
            children: inlineRuns(body),
          })
        );
      } else {
        children.push(
          new Paragraph({
            spacing: { after: 100, line: 360 },
            alignment: AlignmentType.JUSTIFIED,
            children: inlineRuns(line).map((run) => run),
          })
        );
      }
    }
  }

  for (const section of rawSections as Array<Record<string, unknown>>) {
    const heading = text(section.heading);
    if (heading) {
      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_1,
          spacing: { before: 260, after: 110 },
          children: [new TextRun({ text: heading, bold: true, font: "PingFang SC", size: 27, color: "0F2D28" })],
        })
      );
    }
    const paragraphs = Array.isArray(section.paragraphs) ? section.paragraphs : [];
    for (const item of paragraphs) {
      if (typeof item !== "string" || !item.trim()) continue;
      children.push(
        new Paragraph({
          spacing: { after: 110, line: 360 },
          alignment: AlignmentType.JUSTIFIED,
          children: inlineRuns(item.trim()),
        })
      );
    }
  }

  const doc = new Document({
    creator: author,
    title,
    description: subtitle || title,
    numbering: {
      config: [
        {
          reference: "oaix-numbering",
          levels: [
            {
              level: 0,
              format: "decimal",
              text: "%1.",
              alignment: AlignmentType.LEFT,
              style: { paragraph: { indent: { left: 720, hanging: 360 } } },
            },
          ],
        },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            margin: { top: 1440, right: 1440, bottom: 1440, left: 1560 },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({ text: "OAiX  ·  ", font: "PingFang SC", size: 16, color: "8AA09A" }),
                  new TextRun({ children: [PageNumber.CURRENT], font: "Aptos", size: 16, color: "8AA09A" }),
                  new TextRun({ text: " / ", font: "Aptos", size: 16, color: "8AA09A" }),
                  new TextRun({ children: [PageNumber.TOTAL_PAGES], font: "Aptos", size: 16, color: "8AA09A" }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });

  const buffer = await Packer.toBuffer(doc);
  const written = await writeWorkspaceBuffer(text(input.output), title, "docx", Buffer.from(buffer));
  return {
    ok: true,
    skill: "word",
    file: written.rel,
    path: displayPath(written.abs),
    download: downloadUrl(written.rel),
    bytes: written.bytes,
    sections: rawSections.length || (markdown ? markdown.split(/\n/).length : 0),
    message: `已生成 Word 文档（${bytes(written.bytes)}）。`,
  };
}

/* ------------------------------- Excel ------------------------------- */

function letterOf(index: number): string {
  let n = index;
  let out = "";
  while (n > 0) {
    const mod = (n - 1) % 26;
    out = String.fromCharCode(65 + mod) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function cellValue(cell: ExcelJS.Cell): unknown {
  const value = cell.value as any;
  if (value && typeof value === "object") {
    if ("result" in value) return value.result;
    if ("text" in value) return value.text;
    if ("richText" in value) return value.richText.map((r: any) => r.text).join("");
    if (value instanceof Date) return value;
  }
  return value;
}

function numberValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

async function analyzeExcel(input: Record<string, unknown>) {
  const inputPath = text(input.path);
  if (!inputPath) return { error: "缺少 Excel 文件路径", code: "bad_request" };
  const source = await readWorkspaceBuffer(inputPath, 40 * 1024 * 1024);
  if (!/\.(xlsx|xlsm|csv)$/i.test(extname(source.abs))) {
    return { error: "Excel 分析支持 .xlsx / .xlsm / .csv；老式 .xls 请先另存为 .xlsx", code: "unsupported" };
  }

  const workbook = new ExcelJS.Workbook();
  if (extname(source.abs).toLowerCase() === ".csv") {
    await workbook.csv.readFile(source.abs);
  } else {
    await workbook.xlsx.readFile(source.abs);
  }
  const sheets = workbook.worksheets.map((sheet) => ({
    name: sheet.name,
    rows: sheet.actualRowCount,
    columns: sheet.actualColumnCount,
  }));
  const requested = text(input.sheet);
  const sheet =
    (requested ? workbook.getWorksheet(requested) : undefined) ??
    workbook.worksheets.find((item) => item.actualRowCount > 0);
  if (!sheet) return { error: "工作簿里没有可分析的工作表", code: "empty" };

  const rowCount = Math.max(0, Math.min(sheet.actualRowCount - 1, 5000));
  const colCount = Math.min(sheet.actualColumnCount, 80);
  const headers: string[] = [];
  for (let col = 1; col <= colCount; col++) {
    headers.push(text(cellValue(sheet.getRow(1).getCell(col)), `列${col}`));
  }

  const columns = headers.map((header, index) => {
    const values: unknown[] = [];
    for (let row = 2; row <= rowCount + 1; row++) {
      values.push(cellValue(sheet.getRow(row).getCell(index + 1)));
    }
    const nonEmpty = values.filter((value) => value !== null && value !== undefined && String(value).trim() !== "");
    const numeric = nonEmpty.map(numberValue).filter((value): value is number => value !== null);
    const frequency = new Map<string, number>();
    for (const value of nonEmpty) {
      if (typeof value === "number" || value instanceof Date) continue;
      const key = String(value).slice(0, 80);
      frequency.set(key, (frequency.get(key) ?? 0) + 1);
    }
    const top = [...frequency.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const numericStats =
      numeric.length > 0
        ? {
            count: numeric.length,
            min: Math.min(...numeric),
            max: Math.max(...numeric),
            sum: numeric.reduce((sum, value) => sum + value, 0),
            avg: numeric.reduce((sum, value) => sum + value, 0) / numeric.length,
          }
        : null;
    const columnLetter = letterOf(index + 1);
    const formulas = numeric.length
      ? [
          `=SUM('${sheet.name.replace(/'/g, "''")}'!${columnLetter}2:${columnLetter}${rowCount + 1})`,
          `=AVERAGE('${sheet.name.replace(/'/g, "''")}'!${columnLetter}2:${columnLetter}${rowCount + 1})`,
          `=COUNT('${sheet.name.replace(/'/g, "''")}'!${columnLetter}2:${columnLetter}${rowCount + 1})`,
        ]
      : [];
    return {
      header,
      letter: columnLetter,
      kind: numeric.length >= Math.max(1, Math.floor(nonEmpty.length / 3)) ? "number" : "text",
      nonEmpty: nonEmpty.length,
      missing: rowCount - nonEmpty.length,
      numeric: numericStats,
      top,
      formulas,
    };
  });

  const sample = Array.from({ length: Math.min(5, rowCount) }, (_, index) => {
    const row = sheet.getRow(index + 2);
    return headers.map((_, col) => {
      const value = cellValue(row.getCell(col + 1));
      return value instanceof Date ? value.toISOString().slice(0, 10) : value === undefined ? "" : value;
    });
  });

  let report: { abs: string; rel: string; bytes: number } | null = null;
  if (input.writeReport !== false) {
    const reportBook = new ExcelJS.Workbook();
    reportBook.creator = "OAiX";
    reportBook.created = new Date();
    const dataSheet = reportBook.addWorksheet("数据");
    dataSheet.addRow(headers);
    for (let row = 2; row <= rowCount + 1; row++) {
      const values = headers.map((_, col) => {
        const value = cellValue(sheet.getRow(row).getCell(col + 1));
        return value instanceof Date ? value.toISOString().slice(0, 10) : value ?? "";
      });
      dataSheet.addRow(values);
    }
    dataSheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    dataSheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0E8F78" } };
    dataSheet.views = [{ state: "frozen", ySplit: 1 }];
    dataSheet.columns.forEach((column) => {
      column.width = 18;
    });

    const summary = reportBook.addWorksheet("分析摘要");
    summary.addRow(["数据源", source.rel]);
    summary.addRow(["工作表", sheet.name]);
    summary.addRow(["数据行", rowCount]);
    summary.addRow(["列数", colCount]);
    summary.addRow([]);
    summary.addRow(["列", "类型", "非空", "缺失", "最小", "最大", "合计", "平均", "最常见值"]);
    for (const column of columns) {
      summary.addRow([
        column.header,
        column.kind === "number" ? "数值" : "文本",
        column.nonEmpty,
        column.missing,
        column.numeric?.min ?? "",
        column.numeric?.max ?? "",
        column.numeric?.sum ?? "",
        column.numeric?.avg ?? "",
        column.top[0]?.[0] ?? "",
      ]);
    }
    summary.getRow(6).font = { bold: true, color: { argb: "FFFFFFFF" } };
    summary.getRow(6).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0E8F78" } };
    summary.columns.forEach((column, index) => {
      column.width = [22, 10, 10, 10, 12, 12, 14, 12, 24][index] ?? 14;
    });

    const formulaSheet = reportBook.addWorksheet("公式");
    formulaSheet.addRow(["列", "SUM", "AVERAGE", "COUNT"]);
    for (const column of columns.filter((item) => item.formulas.length)) {
      const field = letterOf(columns.indexOf(column) + 1);
      formulaSheet.addRow([
        column.header,
        {
          formula: `SUM('数据'!${field}2:${field}${rowCount + 1})`,
          result: column.numeric?.sum ?? 0,
        },
        {
          formula: `AVERAGE('数据'!${field}2:${field}${rowCount + 1})`,
          result: column.numeric?.avg ?? 0,
        },
        {
          formula: `COUNT('数据'!${field}2:${field}${rowCount + 1})`,
          result: column.numeric?.count ?? 0,
        },
      ]);
    }
    formulaSheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    formulaSheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0E8F78" } };
    formulaSheet.columns.forEach((column) => {
      column.width = 26;
    });

    const buffer = Buffer.from(await reportBook.xlsx.writeBuffer());
    report = await writeWorkspaceBuffer("", `${fileStem(source.rel)}-分析`, "xlsx", buffer);
  }

  return {
    ok: true,
    skill: "excel",
    source: source.rel,
    sheet: sheet.name,
    sheets,
    rows: rowCount,
    columns: colCount,
    headers,
    columnStats: columns,
    sample,
    report: report ? { file: report.rel, path: displayPath(report.abs), download: downloadUrl(report.rel), bytes: report.bytes } : null,
    message: report
      ? `已分析 ${rowCount} 行 × ${colCount} 列，并生成带公式的 Excel 摘要。`
      : `已分析 ${rowCount} 行 × ${colCount} 列。`,
  };
}

/* ------------------------------- PDF ------------------------------- */

function parsePageRanges(input: string, pageCount: number): Array<{ start: number; end: number }> {
  const text = input.trim();
  if (!text) return [{ start: 1, end: pageCount }];
  return text.split(",").map((piece) => {
    const part = piece.trim();
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part);
    if (!match) throw new Error(`页码范围不合法：${part}`);
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (start < 1 || end < start || end > pageCount) throw new Error(`页码范围超出 1-${pageCount}：${part}`);
    return { start, end };
  });
}

async function pdfInfo(input: Record<string, unknown>) {
  const path = text(input.path);
  if (!path) throw new Error("缺少 PDF 文件路径");
  const source = await readWorkspaceBuffer(path);
  const doc = await PDFDocument.load(source.buffer, { ignoreEncryption: true });
  return { pages: doc.getPageCount(), bytes: source.buffer.length, file: source.rel };
}

async function processPdf(input: Record<string, unknown>) {
  const action = text(input.action, "info");
  if (action === "info") {
    const info = await pdfInfo(input);
    return { ok: true, skill: "pdf", ...info };
  }

  if (action === "merge") {
    const paths = Array.isArray(input.paths) ? input.paths.map((item) => text(item)).filter(Boolean) : [];
    if (paths.length < 2) throw new Error("合并 PDF 至少需要两个文件路径");
    const merged = await PDFDocument.create();
    const sources: string[] = [];
    for (const path of paths) {
      const source = await readWorkspaceBuffer(path);
      const doc = await PDFDocument.load(source.buffer, { ignoreEncryption: true });
      const pages = await merged.copyPages(doc, doc.getPageIndices());
      pages.forEach((page) => merged.addPage(page));
      sources.push(source.rel);
    }
    const buffer = Buffer.from(await merged.save());
    const written = await writeWorkspaceBuffer(text(input.output), "合并文档", "pdf", buffer);
    return {
      ok: true,
      skill: "pdf",
      action: "merge",
      sources,
      file: written.rel,
      path: displayPath(written.abs),
      download: downloadUrl(written.rel),
      pages: merged.getPageCount(),
      bytes: written.bytes,
      message: `已合并 ${paths.length} 个 PDF，共 ${merged.getPageCount()} 页。`,
    };
  }

  if (action === "extract") {
    const source = await readWorkspaceBuffer(text(input.path));
    const extracted = await extractPdfText(source.buffer);
    const textPath = await writeWorkspaceBuffer(
      "",
      `${fileStem(source.rel)}-正文`,
      "txt",
      Buffer.from(extracted.text, "utf8")
    );
    return {
      ok: true,
      skill: "pdf",
      action: "extract",
      source: source.rel,
      pages: extracted.pages,
      characters: extracted.text.length,
      preview: extracted.text.slice(0, 4000),
      file: textPath.rel,
      path: displayPath(textPath.abs),
      download: downloadUrl(textPath.rel),
      message: `已提取 ${extracted.pages} 页、${extracted.text.length} 字符正文。`,
    };
  }

  if (action === "split") {
    const source = await readWorkspaceBuffer(text(input.path));
    const doc = await PDFDocument.load(source.buffer, { ignoreEncryption: true });
    const ranges = parsePageRanges(text(input.ranges || input.pages), doc.getPageCount());
    const outputs: Array<{ file: string; path: string; download: string; pages: number }> = [];
    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index];
      const out = await PDFDocument.create();
      const pages = await out.copyPages(doc, Array.from({ length: range.end - range.start + 1 }, (_, i) => range.start - 1 + i));
      pages.forEach((page) => out.addPage(page));
      const buffer = Buffer.from(await out.save());
      const label = `${fileStem(source.rel)}-${range.start}-${range.end}`;
      const written = await writeWorkspaceBuffer(
        ranges.length === 1 ? text(input.output) : "",
        label,
        "pdf",
        buffer
      );
      outputs.push({
        file: written.rel,
        path: displayPath(written.abs),
        download: downloadUrl(written.rel),
        pages: range.end - range.start + 1,
      });
    }
    return {
      ok: true,
      skill: "pdf",
      action: "split",
      source: source.rel,
      totalPages: doc.getPageCount(),
      outputs,
      message: `已按 ${ranges.length} 个页码范围拆分。`,
    };
  }

  throw new Error(`不支持的 PDF 操作：${action}`);
}

/* ---------------------------- Web prototype ---------------------------- */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildPrototype(title: string, description: string, features: Array<{ title?: unknown; desc?: unknown }>): string {
  const cards = features
    .map((feature) => {
      const name = escapeHtml(text(feature.title, "模块"));
      const desc = escapeHtml(text(feature.desc));
      return `<article class="card"><span class="dot"></span><h3>${name}</h3><p>${desc}</p></article>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:dark;--bg:#0c1412;--card:#13201d;--ink:#edf8f4;--muted:#9fb7af;--teal:#4fd1b5;--line:#24433b}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 15% 0%,#163b32 0,transparent 34%),var(--bg);color:var(--ink);font:16px/1.65 "PingFang SC",system-ui,sans-serif}
main{max-width:1100px;margin:0 auto;padding:64px 28px 80px}
.kicker{color:var(--teal);font:700 12px/1.4 ui-monospace,monospace;letter-spacing:.18em;text-transform:uppercase}
h1{font-size:clamp(36px,6vw,72px);line-height:1.08;letter-spacing:-.04em;margin:18px 0 16px;max-width:820px}
.lead{color:var(--muted);font-size:clamp(17px,2.4vw,22px);max-width:720px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:16px;margin-top:48px}
.card{position:relative;border:1px solid var(--line);border-radius:18px;padding:24px;background:linear-gradient(160deg,rgba(79,209,181,.07),transparent 60%),var(--card);min-height:170px}
.dot{display:block;width:10px;height:10px;border-radius:50%;background:var(--teal);box-shadow:0 0 18px rgba(79,209,181,.55)}
h3{margin:22px 0 8px;font-size:21px}.card p{color:var(--muted);margin:0}
.footer{margin-top:56px;display:flex;justify-content:space-between;color:var(--muted);font-size:13px;border-top:1px solid var(--line);padding-top:18px}
a{color:var(--teal)}
</style>
</head>
<body>
<main>
<span class="kicker">OAiX · WEB PROTOTYPE</span>
<h1>${escapeHtml(title)}</h1>
<p class="lead">${escapeHtml(description)}</p>
<div class="grid">${cards}</div>
<div class="footer"><span>可直接在浏览器打开，继续对话即可迭代布局与交互。</span><span>OAiX</span></div>
</main>
</body>
</html>`;
}

async function createWebPrototype(input: Record<string, unknown>) {
  const title = text(input.title, "未命名原型");
  const description = text(input.description, "一个可直接运行的网页原型。");
  const htmlInput = text(input.html);
  const features = Array.isArray(input.features) ? (input.features as Array<{ title?: unknown; desc?: unknown }>) : [];
  const html = htmlInput
    ? /<!doctype|<html/i.test(htmlInput)
      ? htmlInput
      : buildPrototype(title, description, features).replace("</main>", `${htmlInput}</main>`)
    : buildPrototype(title, description, features);
  if (Buffer.byteLength(html, "utf8") > 2 * 1024 * 1024) throw new Error("HTML 超过 2MB，请拆分资源后再生成");
  const written = await writeWorkspaceBuffer(text(input.output), title, "html", Buffer.from(html, "utf8"));
  return {
    ok: true,
    skill: "web",
    file: written.rel,
    path: displayPath(written.abs),
    download: downloadUrl(written.rel),
    bytes: written.bytes,
    preview: html.slice(0, 800),
    message: `已生成可运行的网页原型（${bytes(written.bytes)}），可在文件空间下载并打开。`,
  };
}

/* -------------------------------- tools -------------------------------- */

export const officeTools: AgentTool[] = [
  {
    name: "create_ppt",
    description:
      "生成可编辑的 PPTX 演示文稿。用户说 /ppt、要做汇报/方案/路演/课件时使用。slides 每页包含标题与 3-7 条要点，可选讲稿 notes。默认 16:9，产物写入工作区 outputs/。",
    risk: "R1",
    permissionTool: "fs.write",
    permissionTitle: "生成演示文稿",
    permissionDetail: (input) => `生成 PPT：${String(input.title ?? "未命名")}`,
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "演示文稿标题" },
        subtitle: { type: "string", description: "副标题或一句话说明" },
        author: { type: "string", description: "作者，默认 OAiX" },
        theme: { type: "string", enum: ["light", "dark"], description: "默认浅色；暗色适合技术分享" },
        slides: {
          type: "array",
          description: "内容页；封面自动生成，不需要重复第一页",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              eyebrow: { type: "string", description: "页眉编号或章节名" },
              bullets: { type: "array", items: { type: "string" }, description: "3-7 条要点，每条尽量不超过 40 字" },
              notes: { type: "string", description: "演讲备注" },
            },
            required: ["title", "bullets"],
          },
        },
        output: { type: "string", description: "可选输出相对路径，省略则自动命名" },
      },
      required: ["title", "slides"],
    },
    run: async (input) => createPpt(input),
  },
  {
    name: "create_word",
    description:
      "生成排版好的 DOCX 文档，适合公文、报告、方案与说明。可传 markdown，或 sections 数组。自动设置 A4 页边距、标题层级、页码与页脚。产物写入工作区 outputs/。",
    risk: "R1",
    permissionTool: "fs.write",
    permissionTitle: "生成 Word 文档",
    permissionDetail: (input) => `生成 Word：${String(input.title ?? "未命名")}`,
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        subtitle: { type: "string" },
        author: { type: "string", description: "默认 OAiX" },
        markdown: { type: "string", description: "Markdown 正文，支持 #/##/###、- 列表、1. 编号、**加粗**" },
        sections: {
          type: "array",
          description: "结构化正文，与 markdown 二选一",
          items: {
            type: "object",
            properties: {
              heading: { type: "string" },
              paragraphs: { type: "array", items: { type: "string" } },
            },
            required: ["heading", "paragraphs"],
          },
        },
        output: { type: "string" },
      },
      required: ["title"],
    },
    run: async (input) => createWord(input),
  },
  {
    name: "analyze_excel",
    description:
      "读取工作区内的 .xlsx/.xlsm/.csv，识别表头与列类型，计算数值列的 min/max/sum/avg、缺失值与高频文本，并生成带可编辑公式的 Excel 分析报告。用户说 /excel 或要求分析表格时使用。",
    risk: "R0",
    permissionTool: "fs.read",
    permissionTitle: "分析 Excel 表格",
    permissionDetail: (input) => `分析表格：${String(input.path ?? "")}`,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "工作区内的表格路径，例如 outputs/销售.xlsx" },
        sheet: { type: "string", description: "工作表名，省略则分析第一个非空表" },
        writeReport: { type: "boolean", description: "是否生成分析报告，默认 true" },
      },
      required: ["path"],
    },
    run: async (input) => analyzeExcel(input),
  },
  {
    name: "process_pdf",
    description:
      "处理工作区内的 PDF：info 查看页数；extract 提取正文到 txt；merge 合并多个 PDF；split 按页码范围拆分。用户说 /pdf 或要求合并、拆分、提取 PDF 时使用。",
    risk: "R1",
    permissionTool: "fs.write",
    permissionTitle: "处理 PDF 文件",
    permissionDetail: (input) => `PDF ${String(input.action ?? "info")}：${String(input.path ?? input.paths ?? "")}`,
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["info", "extract", "merge", "split"] },
        path: { type: "string", description: "单文件操作路径" },
        paths: { type: "array", items: { type: "string" }, description: "合并时的多个 PDF 路径" },
        ranges: { type: "string", description: "拆分的页码范围，例如 1-3,5；省略表示整份复制" },
        output: { type: "string", description: "可选输出路径" },
      },
      required: ["action"],
    },
    run: async (input) => processPdf(input),
  },
  {
    name: "create_web_prototype",
    description:
      "把需求变成可运行的 HTML 网页原型并写入工作区。传 html 可直接使用完整页面；不传 html 时按 title/description/features 生成响应式深色原型。用户说 /web、要落地页、Dashboard 或原型时使用。",
    risk: "R1",
    permissionTool: "fs.write",
    permissionTitle: "生成网页原型",
    permissionDetail: (input) => `生成网页：${String(input.title ?? "未命名")}`,
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        description: { type: "string" },
        html: { type: "string", description: "可选完整 HTML；省略则由 title/features 生成" },
        features: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              desc: { type: "string" },
            },
          },
        },
        output: { type: "string" },
      },
      required: ["title"],
    },
    run: async (input) => createWebPrototype(input),
  },
];
