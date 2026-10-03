import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const commonMark = unified().use(remarkParse);
const gfm = unified().use(remarkParse).use(remarkGfm);
interface MarkdownNode {
  type: string;
  position?:
    | {
        start: { offset?: number | undefined; line: number };
        end: { offset?: number | undefined; line: number };
      }
    | undefined;
  children?: MarkdownNode[] | undefined;
}

/** Preserve upstream table code pipes while keeping CommonMark prose and code blocks intact. */
export function prepareMarkdownTables(markdown: string): string {
  if (!markdown.includes("|")) return markdown;
  const edits: Array<{ start: number; end: number; line: number; endLine: number; text: string }> =
    [];
  const walk = (node: MarkdownNode, visit: (node: MarkdownNode) => void) => {
    visit(node);
    for (const child of node.children ?? []) walk(child, visit);
  };
  walk(commonMark.parse(markdown), (node) => {
    if (node.type !== "inlineCode") return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined || !node.position) return;
    const source = markdown.slice(start, end);
    const text = source.replace(/(?<!\\)(?:\\\\)*\|/gu, (pipe) => `${pipe.slice(0, -1)}\\|`);
    if (source !== text)
      edits.push({
        start,
        end,
        line: node.position.start.line,
        endLine: node.position.end.line,
        text,
      });
  });
  if (!edits.length) return markdown;
  const apply = (selected: typeof edits) => {
    let result = markdown;
    for (const edit of selected.toSorted((left, right) => right.start - left.start))
      result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
    return result;
  };
  // Added backslashes do not change line numbers. GFM supplies actual table boundaries,
  // including column counts and quote/list containers, rather than guessing from pipes.
  const tables: Array<{ start: number; end: number }> = [];
  walk(gfm.parse(apply(edits)), (node) => {
    if (node.type === "table" && node.position)
      tables.push({ start: node.position.start.line, end: node.position.end.line });
  });
  return apply(
    edits.filter((edit) =>
      tables.some((table) => edit.line >= table.start && edit.endLine <= table.end),
    ),
  );
}
