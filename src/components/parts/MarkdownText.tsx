import React, { useEffect, useState } from "react";
import { formatTableCell } from "../../lib/format";

/**
 * 轻量 Markdown 渲染：仅覆盖聊天回复常用语法（标题、列表、代码块、行内代码、
 * 加粗/斜体、链接、引用、换行）。全部产出 React 元素，不使用 innerHTML，避免 XSS。
 */

type InlineNode = React.ReactNode;

const INLINE_RE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(\[[^\]]+\]\([^)]+\))/g;

function renderInline(text: string, keyPrefix: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let i = 0;
  INLINE_RE.lastIndex = 0;

  while ((match = INLINE_RE.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(text.slice(last, match.index));
    }
    const token = match[0];

    if (token.startsWith("`")) {
      nodes.push(
        <code key={`${keyPrefix}-c${i}`} className="ll-md-code">
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("**")) {
      nodes.push(
        <strong key={`${keyPrefix}-b${i}`}>{token.slice(2, -2)}</strong>
      );
    } else if (token.startsWith("*")) {
      nodes.push(
        <em key={`${keyPrefix}-i${i}`}>{token.slice(1, -1)}</em>
      );
    } else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (link) {
        nodes.push(
          <a key={`${keyPrefix}-a${i}`} href={link[2]} target="_blank" rel="noreferrer noopener">
            {link[1]}
          </a>
        );
      } else {
        nodes.push(token);
      }
    }
    last = match.index + token.length;
    i++;
  }

  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

interface ListItemNode {
  ordered: boolean;
  depth: number;
  start: number;
  text: string;
}

interface Block {
  type: "heading" | "list" | "code" | "quote" | "table" | "hr" | "paragraph";
  level?: number;
  lines: string[];
  items?: ListItemNode[];
  code?: string;
}

function parseBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  const lines = markdown.split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 空行直接跳过（不形成段落，避免索引不推进）
    if (line.trim() === "") {
      i++;
      continue;
    }

    if (/^```/.test(line.trim())) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        code.push(lines[i]);
        i++;
      }
      i++; // 跳过结束围栏
      blocks.push({ type: "code", lines: [], code: code.join("\n") });
      continue;
    }

    // 表格：连续的 | 行，第二行为分隔行（--- / :--:）
    if (line.trim().startsWith("|")) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        tableLines.push(lines[i].trim());
        i++;
      }
      blocks.push({ type: "table", lines: tableLines });
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, lines: [heading[2]] });
      i++;
      continue;
    }

    // 水平分隔线（--- / *** / ___）
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push({ type: "hr", lines: [] });
      i++;
      continue;
    }

    // 列表：允许有序与无序、嵌套层级混排
    const listMatch = /^(\s*)([-•*+]|(\d+)[.)])\s+(.*)$/.exec(line);
    if (listMatch) {
      const items: ListItemNode[] = [];
      while (i < lines.length) {
        const m = /^(\s*)([-•*+]|(\d+)[.)])\s+(.*)$/.exec(lines[i]);
        if (!m) break;
        const indent = m[1].replace(/\t/g, "  ").length;
        const depth = indent >= 4 ? 2 : indent >= 2 ? 1 : 0;
        const ordered = Boolean(m[3]);
        items.push({
          ordered,
          depth,
          start: ordered ? Number(m[3]) : 0,
          text: m[4],
        });
        i++;
        // 紧随其后的缩进续行并入当前条目
        while (i < lines.length) {
          const next = lines[i];
          if (next.trim() === "" || /^(\s*)([-•*+]|\d+[.)])\s+/.test(next)) break;
          if (!/^\s{2,}/.test(next)) break;
          items[items.length - 1].text += ` ${next.trim()}`;
          i++;
        }
      }
      blocks.push({ type: "list", lines: [], items });
      continue;
    }

    if (/^>\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^>\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^>\s+/, ""));
        i++;
      }
      blocks.push({ type: "quote", lines: items });
      continue;
    }

    // 普通段落：收集到空行为止
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].trim().startsWith("|") &&
      !/^(#{1,4}\s|```|\s*[-•*+]\s|\s*\d+[.)]\s|>\s)/.test(lines[i]) &&
      !/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    blocks.push({ type: "paragraph", lines: para });
  }

  return blocks;
}

function tableCells(line: string): string[] {
  return line
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

const TABLE_PAGE_SIZE = 8;

function MarkdownTable({
  head,
  body,
  tableKey,
}: {
  head: string[];
  body: string[][];
  tableKey: string;
}) {
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(body.length / TABLE_PAGE_SIZE));

  useEffect(() => {
    setPage((current) => Math.min(current, pageCount - 1));
  }, [pageCount]);

  const start = page * TABLE_PAGE_SIZE;
  const rows = body.slice(start, start + TABLE_PAGE_SIZE);

  return (
    <div className="ll-md-table-block">
      <div className="ll-md-table-wrap">
        <table className="ll-md-table">
          <thead>
            <tr>
              {head.map((cell, ci) => (
                <th key={ci}>{renderInline(cell, `${tableKey}-h${ci}`)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr key={start + ri}>
                {head.map((header, ci) => {
                  const value = row[ci] ?? "";
                  const formatted = formatTableCell(header, value);
                  return (
                    <td key={ci}>{renderInline(formatted, `${tableKey}-r${start + ri}c${ci}`)}</td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pageCount > 1 && (
        <div className="ll-md-table-pager">
          <span>共 {body.length} 条</span>
          <span className="ll-md-table-page">
            第 {page + 1} / {pageCount} 页
          </span>
          <div className="ll-md-table-page-btns">
            <button
              type="button"
              disabled={page === 0}
              onClick={() => setPage((current) => Math.max(0, current - 1))}
            >
              上一页
            </button>
            <button
              type="button"
              disabled={page >= pageCount - 1}
              onClick={() => setPage((current) => Math.min(pageCount - 1, current + 1))}
            >
              下一页
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function MarkdownText({ text }: { text: string }) {
  if (!text) return null;
  const blocks = parseBlocks(text);

  return (
    <div className="ll-md">
      {blocks.map((block, bi) => {
        const key = `b${bi}`;
        switch (block.type) {
          case "code":
            return (
              <pre key={key} className="ll-md-pre">
                <code>{block.code}</code>
              </pre>
            );
          case "heading": {
            const Tag = (`h${block.level}`) as keyof React.JSX.IntrinsicElements;
            return <Tag key={key}>{renderInline(block.lines[0], key)}</Tag>;
          }
          case "list": {
            const counters: Record<number, number> = {};
            return (
              <ul key={key} className="ll-md-list">
                {(block.items ?? []).map((item, li) => {
                  const depth = Math.min(item.depth, 2);
                  if (item.ordered) {
                    if (counters[depth] === undefined) counters[depth] = item.start || 1;
                    else counters[depth] += 1;
                  }
                  for (const level of Object.keys(counters)) {
                    if (Number(level) > depth) delete counters[Number(level)];
                  }
                  const marker = item.ordered ? `${counters[depth]}.` : "•";
                  return (
                    <li key={li} className={`ll-md-list-item depth-${depth}`}>
                      <span className="ll-md-list-marker">{marker}</span>
                      <span className="ll-md-list-text">{renderInline(item.text, `${key}-${li}`)}</span>
                    </li>
                  );
                })}
              </ul>
            );
          }
          case "hr":
            return <hr key={key} className="ll-md-hr" />;
          case "table": {
            const head = tableCells(block.lines[0] ?? "");
            const body = block.lines
              .slice(2)
              .map(tableCells)
              .map((row) => Array.from({ length: head.length }, (_, ci) => row[ci] ?? ""));
            return <MarkdownTable key={key} head={head} body={body} tableKey={key} />;
          }
          case "quote":
            return (
              <blockquote key={key}>
                {block.lines.map((item, li) => (
                  <React.Fragment key={li}>{renderInline(item, `${key}-${li}`)}</React.Fragment>
                ))}
              </blockquote>
            );
          default:
            return (
              <p key={key}>
                {block.lines.map((line, li) => (
                  <React.Fragment key={li}>
                    {li > 0 && <br />}
                    {renderInline(line, `${key}-${li}`)}
                  </React.Fragment>
                ))}
              </p>
            );
        }
      })}
    </div>
  );
}
