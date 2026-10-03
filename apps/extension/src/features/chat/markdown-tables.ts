import remarkParse from "remark-parse";
import { unified } from "unified";

const parser = unified().use(remarkParse);
interface MarkdownNode {
  type: string;
  position?:
    | { start: { offset?: number | undefined }; end: { offset?: number | undefined } }
    | undefined;
  children?: MarkdownNode[] | undefined;
}

/** Escape table code pipes using CommonMark nodes so code blocks and containers stay intact. */
export function prepareMarkdownTables(markdown: string): string {
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const visit = (node: MarkdownNode, tableParagraph = false) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    if (node.type === "paragraph") {
      const lines = markdown
        .slice(start, end)
        .split(/\r?\n/u)
        .map((line) => line.replace(/^(?: {0,3}>[ \t]?)+/u, ""));
      tableParagraph = lines.some(
        (line, index) =>
          index > 0 &&
          lines[index - 1]?.includes("|") &&
          /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/u.test(line),
      );
    }
    if (tableParagraph && node.type === "inlineCode") {
      const source = markdown.slice(start, end);
      const text = source.replace(/(?<!\\)(?:\\\\)*\|/gu, (pipe) => `${pipe.slice(0, -1)}\\|`);
      if (text !== source) edits.push({ start, end, text });
    }
    for (const child of node.children ?? []) visit(child, tableParagraph);
  };
  if (!markdown.includes("|")) return markdown;
  visit(parser.parse(markdown));
  let result = markdown;
  for (const edit of edits.sort((left, right) => right.start - left.start))
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  return result;
}
