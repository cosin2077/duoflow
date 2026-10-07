import { canonicalSha256Digest, domainError } from "@web-assist/contracts";
import { type Node, parse } from "acorn";

const SENSITIVE_NAME =
  /(?:token|secret|password|passwd|credential|authorization|api[_-]?key|access[_-]?key|private[_-]?key)/iu;
const SENSITIVE_VALUE =
  /(?:\b(?:Bearer|Basic)\s+\S+|https?:\/\/[^\s/]+:[^\s/]+@|[?&](?:token|key|password|secret)=|-----BEGIN .*PRIVATE KEY-----|(?:token|secret|password|api[_-]?key)[\s'"`]*[:=]\s*\S+)/iu;
const MARKER = "__WA_KEEP_";
interface Replacement {
  marker: string;
  original: string;
}
interface SourceView {
  resource: string;
  revision: string;
  original: string;
  replacements: Replacement[];
  expiresAt: number;
}
interface AstNode extends Node {
  [key: string]: unknown;
}

export async function extensionRevision(value: unknown): Promise<string> {
  return `sha256:${await canonicalSha256Digest(value)}`;
}

function nameOf(value: unknown, staticOnly = false): string {
  if (!value || typeof value !== "object") return "";
  const node = value as AstNode;
  if (typeof node.name === "string") return staticOnly ? "" : node.name;
  if (typeof node.value === "string") return node.value;
  if (node.type === "MemberExpression") return staticOnly ? "" : nameOf(node.property);
  if (
    node.type === "TemplateLiteral" &&
    Array.isArray(node.quasis) &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0
  )
    return node.quasis
      .map((quasi) =>
        String(
          (quasi as { value: { cooked?: string; raw: string } }).value.cooked ??
            (quasi as { value: { raw: string } }).value.raw,
        ),
      )
      .join("");
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = nameOf(node.left, staticOnly);
    const right = nameOf(node.right, staticOnly);
    return staticOnly && (!left || !right) ? "" : left + right;
  }
  return "";
}
function children(node: AstNode): AstNode[] {
  return Object.values(node).flatMap((value) => {
    const values = Array.isArray(value) ? value : [value];
    return values.filter(
      (item): item is AstNode =>
        !!item && typeof item === "object" && "type" in item && typeof item.type === "string",
    );
  });
}
function fail(message: string): never {
  throw domainError("INVALID_CONFIGURATION", message);
}

/** AST ranges preserve the exact original tokens; no source is evaluated during projection. */
export class ExtensionSourceProtection {
  private readonly views = new Map<string, SourceView>();
  constructor(private readonly now: () => number = Date.now) {}

  private view(
    resource: string,
    revision: string,
    original: string,
    replacements: Replacement[],
    token: string,
  ) {
    for (const [key, view] of this.views) if (view.expiresAt <= this.now()) this.views.delete(key);
    this.views.set(token, {
      resource,
      revision,
      original,
      replacements,
      expiresAt: this.now() + 30 * 60_000,
    });
    while (this.views.size > 100) {
      const first = this.views.keys().next().value;
      if (first !== undefined) this.views.delete(first);
    }
  }

  source(source: string, resource: string, revision: string) {
    if (source.includes(MARKER)) fail("源码包含保留标记，请在用户编辑器修复");
    const comments: { start: number; end: number; value: string }[] = [];
    let ast: AstNode;
    try {
      ast = parse(source, {
        ecmaVersion: "latest",
        sourceType: "script",
        onComment: (_block, value, start, end) => comments.push({ start, end, value }),
      }) as unknown as AstNode;
    } catch {
      comments.length = 0;
      try {
        ast = parse(`(\n${source}\n)`, {
          ecmaVersion: "latest",
          sourceType: "script",
          onComment: (_block, value, start, end) =>
            comments.push({ start: start - 2, end: end - 2, value }),
        }) as unknown as AstNode;
        const shift = (value: unknown) => {
          if (!value || typeof value !== "object") return;
          if (Array.isArray(value)) {
            for (const child of value) shift(child);
            return;
          }
          const node = value as Record<string, unknown>;
          if (typeof node.start === "number") node.start -= 2;
          if (typeof node.end === "number") node.end -= 2;
          for (const child of Object.values(node)) shift(child);
        };
        shift(ast);
      } catch {
        fail("源码无法安全遮蔽，请在用户编辑器修复；不会返回原始源码");
      }
    }
    const ranges: { start: number; end: number; comment?: boolean }[] = [];
    const secrets = new Set<string>();
    const walk = (node: AstNode, sensitive = false) => {
      if (node.type === "Property" && node.computed === true && !nameOf(node.key, true))
        fail("动态计算字段无法安全判断凭据，请在用户编辑器编辑");
      if (node.type === "AssignmentExpression" && node.left && typeof node.left === "object") {
        const target = node.left as AstNode;
        if (
          target.type === "MemberExpression" &&
          target.computed === true &&
          !nameOf(target.property, true)
        )
          fail("动态写入字段无法安全判断凭据，请在用户编辑器编辑");
      }
      const assigned =
        node.type === "VariableDeclarator"
          ? nameOf(node.id)
          : node.type === "AssignmentExpression"
            ? nameOf(node.left)
            : node.type === "Property"
              ? nameOf(node.key)
              : "";
      const inherited = sensitive || SENSITIVE_NAME.test(assigned);
      if (node.type === "Literal" || node.type === "TemplateLiteral") {
        const value = node.type === "Literal" ? node.value : source.slice(node.start, node.end);
        if (inherited || (typeof value === "string" && SENSITIVE_VALUE.test(value))) {
          ranges.push({ start: node.start, end: node.end });
          if (node.type === "Literal" && typeof value === "string" && value) secrets.add(value);
          const discover = (part: AstNode) => {
            if (part.type === "Literal" && typeof part.value === "string" && part.value)
              secrets.add(part.value);
            if (part.type === "TemplateElement" && part.value && typeof part.value === "object") {
              const quasi = part.value as { cooked?: string; raw: string };
              const decoded = quasi.cooked ?? quasi.raw;
              if (decoded) secrets.add(decoded);
            }
            for (const child of children(part)) discover(child);
          };
          if (node.type === "TemplateLiteral") discover(node);
          return;
        }
      }
      // Headers.set("Authorization", value), Map entries and other key/value pairs.
      const arguments_ = Array.isArray(node.arguments)
        ? node.arguments
        : node.type === "ArrayExpression" && Array.isArray(node.elements)
          ? node.elements
          : [];
      const sensitivePair = SENSITIVE_NAME.test(nameOf(arguments_[0]));
      for (const child of children(node)) {
        const isKey = child === node.id || child === node.left || child === node.key;
        walk(child, (!isKey && inherited) || (sensitivePair && arguments_.indexOf(child) > 0));
      }
    };
    walk(ast);
    for (const comment of comments)
      if (SENSITIVE_NAME.test(comment.value) || SENSITIVE_VALUE.test(comment.value))
        ranges.push({ ...comment, comment: true });
    // A known credential may also be repeated in a non-sensitive field.
    const repeated = (node: AstNode) => {
      const templateText =
        node.type === "TemplateLiteral" && Array.isArray(node.quasis)
          ? node.quasis
              .map((quasi) =>
                String(
                  (quasi as { value: { cooked?: string; raw: string } }).value.cooked ??
                    (quasi as { value: { raw: string } }).value.raw,
                ),
              )
              .join("")
          : undefined;
      const text =
        node.type === "Literal" && typeof node.value === "string" ? node.value : templateText;
      if (text !== undefined && [...secrets].some((secret) => text.includes(secret))) {
        ranges.push({ start: node.start, end: node.end });
      }
      for (const child of children(node)) repeated(child);
    };
    repeated(ast);
    for (const comment of comments)
      if ([...secrets].some((secret) => comment.value.includes(secret)))
        ranges.push({ ...comment, comment: true });
    const token = crypto.randomUUID();
    const replacements: Replacement[] = [];
    let cursor = 0;
    let masked = "";
    for (const range of ranges.sort((a, b) => a.start - b.start || b.end - a.end)) {
      if (range.start < cursor) continue;
      const marker = range.comment
        ? `/*${MARKER}${token}_${replacements.length}__*/`
        : JSON.stringify(`${MARKER}${token}_${replacements.length}__`);
      masked += source.slice(cursor, range.start) + marker;
      replacements.push({ marker, original: source.slice(range.start, range.end) });
      cursor = range.end;
    }
    masked += source.slice(cursor);
    this.view(resource, revision, source, replacements, token);
    return { source: masked, sourceEditToken: token, secrets: [...secrets] };
  }

  json(value: unknown, resource: string, revision: string, knownSecrets: readonly string[] = []) {
    const token = crypto.randomUUID();
    const replacements: Replacement[] = [];
    const mask = (value_: unknown): string => {
      const marker = `${MARKER}${token}_${replacements.length}__`;
      replacements.push({ marker: JSON.stringify(marker), original: JSON.stringify(value_) });
      return marker;
    };
    const walk = (input: unknown, sensitive = false, depth = 0, dataValue = false): unknown => {
      if (depth > 32) fail("受保护配置嵌套超过32层");
      if (
        typeof input === "string" &&
        (SENSITIVE_VALUE.test(input) ||
          knownSecrets.some((secret) => secret && input.includes(secret)))
      )
        return mask(input);
      if (Array.isArray(input))
        return input.map((item) => walk(item, sensitive, depth + 1, dataValue));
      if (!input || typeof input !== "object") return input;
      return Object.fromEntries(
        Object.entries(input).map(([key, child]) => [
          key,
          (sensitive && ["default", "const", "examples", "example", "enum"].includes(key)) ||
          (SENSITIVE_NAME.test(key) && (dataValue || child === null || typeof child !== "object"))
            ? mask(child)
            : walk(
                child,
                sensitive || SENSITIVE_NAME.test(key),
                depth + 1,
                dataValue || ["default", "const", "examples", "example", "enum"].includes(key),
              ),
        ]),
      );
    };
    const projected = walk(value);
    this.view(resource, revision, JSON.stringify(value), replacements, token);
    return { value: projected, editToken: token };
  }

  restoreSource(
    value: string,
    current: string,
    resource: string,
    revision: string,
    token?: string,
  ): string {
    return this.restore(value, current, resource, revision, token);
  }
  restoreJson(
    value: unknown,
    current: unknown,
    resource: string,
    revision: string,
    token?: string,
  ): unknown {
    return JSON.parse(
      this.restore(JSON.stringify(value), JSON.stringify(current), resource, revision, token),
    );
  }
  private restore(
    value: string,
    current: string,
    resource: string,
    revision: string,
    token?: string,
  ): string {
    const view = token === undefined ? undefined : this.views.get(token);
    if (
      token !== undefined &&
      (!view ||
        view.expiresAt <= this.now() ||
        view.resource !== resource ||
        view.revision !== revision ||
        view.original !== current)
    )
      fail("受保护视图已过期或版本不匹配，请重新 get");
    if (!view) {
      if (value.includes(MARKER)) fail("未知凭据标记，需要 get 返回的编辑 token");
      return value;
    }
    // Validate all markers before substitution, so restored raw text is never re-scanned.
    let remaining = value;
    for (const { marker } of view.replacements) {
      if (remaining.split(marker).length !== 2)
        fail("每个凭据标记必须原样保留一次，不能删除或复制");
      remaining = remaining.replace(marker, "");
    }
    if (remaining.includes(MARKER)) fail("存在未知凭据标记");
    for (const { marker, original } of view.replacements)
      value = value.replace(marker, () => original);
    return value;
  }
}
