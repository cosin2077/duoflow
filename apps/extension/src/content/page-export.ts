import { PageControlError } from "../features/page-control/types";

export type PageExportScope = "article" | "page" | "selection" | "selector" | "element";

export interface PendingExportImage {
  id: string;
  url: string;
}

export interface ExtractedPageContent {
  title: string;
  url: string;
  siteName?: string;
  author?: string;
  publishedTime?: string;
  excerpt?: string;
  lang?: string;
  scope: PageExportScope;
  resolvedScope: string;
  contentHtml: string;
  markdownBody: string;
  plainTextBody: string;
  pendingImages: PendingExportImage[];
  inlinedImageCount: number;
  charCount: number;
}

export interface ExtractPageContentOptions {
  scope: PageExportScope;
  selector?: string;
  targetElement?: Element;
  embedImages?: boolean;
  maxPendingImages?: number;
}

const DUOFLOW_UI_SELECTOR = [
  "[data-duoflow-owned]",
  "[data-duoflow-root]",
  "#duoflow-page-shell-host",
  "#webassist-agent-pointer",
  "#webassist-human-takeover-guard",
  "#webassist-coach-overlay",
  "#webassist-skill-recording-bar",
].join(", ");

const STRIP_ALWAYS_SELECTOR = [
  DUOFLOW_UI_SELECTOR,
  "script",
  "noscript",
  "template",
  "style",
  "link",
  "meta",
  "base",
  "object",
  "embed",
  "applet",
  "iframe",
  "audio",
  "video",
  "source",
  "track",
  "dialog:not([open])",
  "[hidden]",
  '[aria-hidden="true"]',
].join(", ");

const ARTICLE_BOILERPLATE_SELECTOR = [
  "nav",
  "footer",
  "aside",
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[role="complementary"]',
  '[role="search"]',
].join(", ");

const POSITIVE_CONTAINER_HINT =
  /(?:article|post|entry|story|content|markdown|prose|doc-?body|rich-?text|js_content|main-?content)/iu;
const NEGATIVE_CONTAINER_HINT =
  /(?:sidebar|side-?bar|nav|menu|footer|header|breadcrumb|comment|related|recommend|promo|banner|cookie|consent|share|social|toolbar|ad-|ads-|advert)/iu;

const ALLOWED_TAGS = new Set([
  "A",
  "ABBR",
  "ARTICLE",
  "B",
  "BLOCKQUOTE",
  "BR",
  "CAPTION",
  "CITE",
  "CODE",
  "DD",
  "DEL",
  "DETAILS",
  "DFN",
  "DIV",
  "DL",
  "DT",
  "EM",
  "FIGCAPTION",
  "FIGURE",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HR",
  "I",
  "IMG",
  "INS",
  "KBD",
  "LI",
  "MAIN",
  "MARK",
  "OL",
  "P",
  "PRE",
  "Q",
  "S",
  "SAMP",
  "SECTION",
  "SMALL",
  "SPAN",
  "STRONG",
  "SUB",
  "SUMMARY",
  "SUP",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TIME",
  "TR",
  "U",
  "UL",
]);

const LAZY_IMAGE_ATTRS = [
  "data-src",
  "data-original",
  "data-actualsrc",
  "data-lazy-src",
  "data-lazyload",
  "data-url",
];

function readMeta(document: Document, selectors: readonly string[]): string | undefined {
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    const value = el?.getAttribute("content")?.replace(/\s+/gu, " ").trim();
    if (value) return value;
  }
  return undefined;
}

function isSafeUrl(raw: string, baseURI: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^(?:javascript|vbscript|file):/iu.test(trimmed)) return undefined;
  if (trimmed.startsWith("data:")) {
    return /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,/iu.test(trimmed)
      ? trimmed
      : undefined;
  }
  try {
    const parsed = new URL(trimmed, baseURI);
    if (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    ) {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function isVisuallyHidden(el: Element, view: Window | null): boolean {
  if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return true;
  if (el.matches(DUOFLOW_UI_SELECTOR)) return true;
  if (!view) return false;
  try {
    const style = view.getComputedStyle(el);
    return style.display === "none" || style.visibility === "hidden";
  } catch {
    return false;
  }
}

function measureLinkDensity(el: Element): number {
  const totalLen = (el.textContent ?? "").replace(/\s+/gu, " ").trim().length;
  if (totalLen === 0) return 1;
  let linkLen = 0;
  for (const link of el.querySelectorAll("a")) {
    linkLen += (link.textContent ?? "").replace(/\s+/gu, " ").trim().length;
  }
  return Math.min(1, linkLen / totalLen);
}

function selectArticleRoot(document: Document): { element: Element; resolvedScope: string } {
  const body = document.body ?? document.documentElement;
  if (!body) {
    throw new PageControlError("NOT_FOUND", "当前页面没有可提取的文档内容");
  }
  const view = document.defaultView;
  const bodyTextLen = (body.textContent ?? "").replace(/\s+/gu, " ").trim().length;

  const preferredSelectors = [
    "#js_content",
    ".markdown-body",
    "article",
    "main article",
    '[role="main"] article',
    ".article-content",
    ".post-content",
    ".entry-content",
    ".RichContent-inner",
    "main",
    '[role="main"]',
  ];

  const candidateSet = new Set<Element>();
  for (const selector of preferredSelectors) {
    for (const el of document.querySelectorAll(selector)) {
      if (!el.matches(DUOFLOW_UI_SELECTOR) && !isVisuallyHidden(el, view)) {
        candidateSet.add(el);
      }
    }
  }
  // Also consider large content sections/divs if semantic landmarks are absent
  if (candidateSet.size === 0) {
    for (const el of body.querySelectorAll("section, div")) {
      if (candidateSet.size >= 40) break;
      if (el.matches(DUOFLOW_UI_SELECTOR) || isVisuallyHidden(el, view)) continue;
      const pCount = el.querySelectorAll("p, pre, table, li").length;
      if (pCount >= 3) candidateSet.add(el);
    }
  }

  let bestEl: Element | undefined;
  let bestScore = 0;

  for (const el of candidateSet) {
    const text = (el.textContent ?? "").replace(/\s+/gu, " ").trim();
    if (text.length < 80) continue;
    const linkDensity = measureLinkDensity(el);
    if (linkDensity > 0.65 && text.length < 600) continue;

    const hintTokens = `${el.id} ${typeof el.className === "string" ? el.className : ""}`;
    let score = text.length * (1 - linkDensity * 0.8);
    score += Math.min(30, el.querySelectorAll("p, pre, blockquote, table").length) * 45;
    if (el.tagName === "ARTICLE") score *= 1.35;
    else if (el.tagName === "MAIN" || el.getAttribute("role") === "main") score *= 1.15;
    if (POSITIVE_CONTAINER_HINT.test(hintTokens)) score *= 1.25;
    if (NEGATIVE_CONTAINER_HINT.test(hintTokens)) score *= 0.45;
    // Prefer focused article node over wrapping the entire body when text coverage is similar
    if (el === body) score *= 0.7;

    if (score > bestScore) {
      bestScore = score;
      bestEl = el;
    }
  }

  if (bestEl) {
    const bestTextLen = (bestEl.textContent ?? "").replace(/\s+/gu, " ").trim().length;
    if (bestTextLen >= 140 || (bodyTextLen > 0 && bestTextLen >= bodyTextLen * 0.35)) {
      const desc = bestEl.id
        ? `${bestEl.tagName.toLowerCase()}#${bestEl.id}`
        : bestEl.tagName.toLowerCase();
      return { element: bestEl, resolvedScope: `article:${desc}` };
    }
  }
  return { element: body, resolvedScope: "article:body-fallback" };
}

function extractLanguageHint(el: Element): string {
  const sources = [
    el.getAttribute("class") ?? "",
    el.getAttribute("data-lang") ?? "",
    el.getAttribute("data-language") ?? "",
    el.parentElement?.getAttribute("class") ?? "",
  ].join(" ");
  const match = /(?:^|\s)(?:language|lang)-([a-z0-9_+#.-]{1,24})\b/iu.exec(sources);
  return match?.[1]?.toLowerCase() ?? "";
}

function trySnapshotCanvas(canvas: HTMLCanvasElement): string | undefined {
  try {
    if (canvas.width <= 0 || canvas.height <= 0) return undefined;
    const dataUrl = canvas.toDataURL("image/png");
    // Cap inline canvas snapshots at 500 KiB base64
    return dataUrl.length <= 680_000 ? dataUrl : undefined;
  } catch {
    return undefined;
  }
}

function sanitizeClonedSubtree(
  root: HTMLElement,
  document: Document,
  options: {
    scope: PageExportScope;
    baseURI: string;
    embedImages: boolean;
    maxPendingImages: number;
  },
): { pendingImages: PendingExportImage[]; inlinedImageCount: number } {
  const pendingImages: PendingExportImage[] = [];
  const pendingByUrl = new Map<string, string>();
  let inlinedImageCount = 0;

  // Convert live canvases before stripping/normalizing (when root was cloned from live DOM,
  // caller already stamped data-duoflow-canvas-src if available).
  for (const el of root.querySelectorAll(STRIP_ALWAYS_SELECTOR)) {
    el.remove();
  }
  if (options.scope === "article") {
    for (const el of root.querySelectorAll(ARTICLE_BOILERPLATE_SELECTOR)) {
      if (el !== root) el.remove();
    }
  }

  // Walk snapshot safely (root is detached, so check root.contains rather than isConnected)
  const elements = [...root.querySelectorAll("*")];
  for (const el of elements) {
    if (!root.contains(el)) continue;
    const tag = el.tagName.toUpperCase();

    // Replace SVG icons/decorations or keep simple empty removal
    if (tag === "SVG") {
      el.remove();
      continue;
    }

    if (tag === "CANVAS") {
      const snap = el.getAttribute("data-duoflow-canvas-src");
      if (snap) {
        const img = document.createElement("img");
        img.setAttribute("src", snap);
        img.setAttribute("alt", el.getAttribute("aria-label") || "画布截图");
        el.replaceWith(img);
        inlinedImageCount += 1;
      } else {
        el.remove();
      }
      continue;
    }

    // Handle checkbox inputs inside task lists
    if (tag === "INPUT") {
      const inputType = (el.getAttribute("type") || "text").toLowerCase();
      if (inputType === "checkbox") {
        const checked = (el as HTMLInputElement).checked || el.hasAttribute("checked");
        const span = document.createElement("span");
        span.setAttribute("data-task-checked", checked ? "true" : "false");
        span.textContent = checked ? "[x] " : "[ ] ";
        el.replaceWith(span);
      } else {
        el.remove();
      }
      continue;
    }

    if (!ALLOWED_TAGS.has(tag)) {
      // Unwrap unknown custom elements while preserving their text/children
      const frag = document.createDocumentFragment();
      while (el.firstChild) frag.appendChild(el.firstChild);
      el.replaceWith(frag);
      continue;
    }

    // Normalize attributes strictly
    const attrs = [...el.attributes];
    let resolvedHref: string | undefined;
    let resolvedSrc: string | undefined;
    let langClass: string | undefined;

    if (tag === "A") {
      const rawHref = el.getAttribute("href") ?? "";
      resolvedHref = isSafeUrl(rawHref, options.baseURI);
    } else if (tag === "IMG") {
      let rawSrc = el.getAttribute("src") ?? "";
      for (const lazyAttr of LAZY_IMAGE_ATTRS) {
        const candidate = el.getAttribute(lazyAttr);
        if (
          candidate &&
          (!rawSrc || rawSrc.startsWith("data:image/svg") || rawSrc.includes("placeholder"))
        ) {
          rawSrc = candidate;
          break;
        }
      }
      resolvedSrc = isSafeUrl(rawSrc, options.baseURI);
    } else if (tag === "CODE" || tag === "PRE") {
      const lang = extractLanguageHint(el);
      if (lang) langClass = `language-${lang}`;
    }

    const keepAttrs = new Map<string, string>();
    if (resolvedHref) keepAttrs.set("href", resolvedHref);
    if (resolvedSrc) {
      if (resolvedSrc.startsWith("data:")) {
        keepAttrs.set("src", resolvedSrc);
        inlinedImageCount += 1;
      } else {
        keepAttrs.set("src", resolvedSrc);
        if (options.embedImages && pendingImages.length < options.maxPendingImages) {
          let imgId = pendingByUrl.get(resolvedSrc);
          if (!imgId) {
            imgId = `img_${pendingImages.length + 1}`;
            pendingByUrl.set(resolvedSrc, imgId);
            pendingImages.push({ id: imgId, url: resolvedSrc });
          }
          keepAttrs.set("data-duoflow-img-id", imgId);
        }
      }
    }
    if (langClass) keepAttrs.set("class", langClass);

    for (const attr of attrs) {
      const name = attr.name.toLowerCase();
      if (
        (tag === "IMG" && (name === "alt" || name === "title")) ||
        (tag === "A" && name === "title") ||
        ((tag === "TD" || tag === "TH") && (name === "colspan" || name === "rowspan")) ||
        (tag === "OL" && name === "start") ||
        (tag === "TIME" && name === "datetime") ||
        (tag === "SPAN" && name === "data-task-checked")
      ) {
        if (attr.value.trim()) keepAttrs.set(name, attr.value.trim());
      }
      el.removeAttribute(attr.name);
    }
    for (const [k, v] of keepAttrs.entries()) {
      el.setAttribute(k, v);
    }

    if (tag === "IMG" && !resolvedSrc) {
      el.remove();
    }
  }

  return { pendingImages, inlinedImageCount };
}

function escapeMdInline(text: string): string {
  return text.replace(/([\\`*_{}[\]()#+\-!|])/gu, "\\$1");
}

function renderTableMarkdown(table: Element): string {
  const rows: string[][] = [];
  for (const tr of table.querySelectorAll("tr")) {
    const cells: string[] = [];
    for (const cell of tr.children) {
      if (cell.tagName !== "TH" && cell.tagName !== "TD") continue;
      const cellText = (cell.textContent ?? "").replace(/\s+/gu, " ").trim().replace(/\|/gu, "\\|");
      cells.push(cellText);
    }
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length === 0) return "";
  const colCount = Math.max(...rows.map((r) => r.length));
  const padRow = (r: string[]) => {
    const padded = [...r];
    while (padded.length < colCount) padded.push("");
    return `| ${padded.join(" | ")} |`;
  };
  const header = padRow(rows[0]!);
  const sep = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  const body = rows.slice(1).map(padRow);
  return [header, sep, ...body].join("\n");
}

function nodeToMarkdown(node: Node, listDepth = 0): string {
  if (node.nodeType === 3) {
    return (node.textContent ?? "").replace(/\s+/gu, " ");
  }
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  const tag = el.tagName.toUpperCase();

  const childrenMd = (nextDepth = listDepth) =>
    [...el.childNodes].map((child) => nodeToMarkdown(child, nextDepth)).join("");

  switch (tag) {
    case "H1":
    case "H2":
    case "H3":
    case "H4":
    case "H5":
    case "H6": {
      const level = Number(tag.slice(1));
      const text = childrenMd().replace(/\s+/gu, " ").trim();
      return text ? `\n\n${"#".repeat(level)} ${text}\n\n` : "";
    }
    case "P": {
      const text = childrenMd().trim();
      return text ? `\n\n${text}\n\n` : "";
    }
    case "BR":
      return "  \n";
    case "HR":
      return "\n\n---\n\n";
    case "STRONG":
    case "B": {
      const text = childrenMd().trim();
      return text ? `**${text}**` : "";
    }
    case "EM":
    case "I": {
      const text = childrenMd().trim();
      return text ? `*${text}*` : "";
    }
    case "DEL":
    case "S": {
      const text = childrenMd().trim();
      return text ? `~~${text}~~` : "";
    }
    case "CODE": {
      if (el.parentElement?.tagName.toUpperCase() === "PRE") {
        return el.textContent ?? "";
      }
      const code = (el.textContent ?? "").replace(/\n+/gu, " ").trim();
      if (!code) return "";
      const fence = code.includes("`") ? "``" : "`";
      return `${fence}${code}${fence}`;
    }
    case "PRE": {
      const codeEl = el.querySelector("code");
      const lang = extractLanguageHint(codeEl ?? el);
      const rawCode = (codeEl ?? el).textContent ?? "";
      const trimmed = rawCode.replace(/^\n+|\n+$/gu, "");
      if (!trimmed) return "";
      const fence = trimmed.includes("```") ? "~~~~" : "```";
      return `\n\n${fence}${lang}\n${trimmed}\n${fence}\n\n`;
    }
    case "BLOCKQUOTE": {
      const inner = childrenMd().trim();
      if (!inner) return "";
      const quoted = inner
        .split("\n")
        .map((line) => `> ${line}`.trimEnd())
        .join("\n");
      return `\n\n${quoted}\n\n`;
    }
    case "A": {
      const href = el.getAttribute("href");
      const label = childrenMd().replace(/\s+/gu, " ").trim();
      if (!href) return label;
      if (!label) return `<${href}>`;
      return `[${label}](${href})`;
    }
    case "IMG": {
      const src = el.getAttribute("src");
      if (!src) return "";
      const alt = escapeMdInline((el.getAttribute("alt") ?? "").replace(/\s+/gu, " ").trim());
      // Avoid dumping huge inline data-URIs into Markdown unless tiny
      const mdSrc = src.startsWith("data:") && src.length > 256 ? "" : src;
      return mdSrc ? `![${alt}](${mdSrc})` : alt ? `[图片: ${alt}]` : "";
    }
    case "UL":
    case "OL": {
      const ordered = tag === "OL";
      let index = Number(el.getAttribute("start") ?? "1") || 1;
      const lines: string[] = [];
      const indent = "  ".repeat(listDepth);
      for (const child of el.children) {
        if (child.tagName.toUpperCase() !== "LI") continue;
        const prefix = ordered ? `${index++}. ` : "- ";
        const itemText = [...child.childNodes]
          .map((n) => nodeToMarkdown(n, listDepth + 1))
          .join("")
          .trim()
          .replace(/\n{2,}/gu, `\n${indent}  `);
        if (itemText) lines.push(`${indent}${prefix}${itemText}`);
      }
      return lines.length > 0 ? `\n\n${lines.join("\n")}\n\n` : "";
    }
    case "TABLE": {
      const md = renderTableMarkdown(el);
      return md ? `\n\n${md}\n\n` : "";
    }
    case "FIGCAPTION": {
      const text = childrenMd().trim();
      return text ? `\n*${text}*\n` : "";
    }
    case "SECTION":
    case "ARTICLE":
    case "DIV":
    case "MAIN":
    case "FIGURE":
    case "DETAILS":
    case "SUMMARY": {
      const inner = childrenMd().trim();
      return inner ? `\n\n${inner}\n\n` : "";
    }
    default:
      return childrenMd();
  }
}

function nodeToPlainText(node: Node): string {
  if (node.nodeType === 3) {
    return (node.textContent ?? "").replace(/\s+/gu, " ");
  }
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  const tag = el.tagName.toUpperCase();
  if (tag === "BR") return "\n";
  if (tag === "HR") return "\n----------------------------------------\n";
  if (tag === "PRE") {
    const raw = (el.textContent ?? "").replace(/^\n+|\n+$/gu, "");
    return raw ? `\n\n${raw}\n\n` : "";
  }
  if (tag === "TABLE") {
    const lines: string[] = [];
    for (const tr of el.querySelectorAll("tr")) {
      const cells = [...tr.children]
        .filter((c) => c.tagName === "TH" || c.tagName === "TD")
        .map((c) => (c.textContent ?? "").replace(/\s+/gu, " ").trim());
      if (cells.length > 0) lines.push(cells.join("\t|\t"));
    }
    return lines.length > 0 ? `\n\n${lines.join("\n")}\n\n` : "";
  }
  if (tag === "LI") {
    const text = [...el.childNodes].map(nodeToPlainText).join("").trim();
    return text ? `\n- ${text}` : "";
  }
  const inner = [...el.childNodes].map(nodeToPlainText).join("");
  if (
    [
      "H1",
      "H2",
      "H3",
      "H4",
      "H5",
      "H6",
      "P",
      "DIV",
      "SECTION",
      "ARTICLE",
      "BLOCKQUOTE",
      "UL",
      "OL",
    ].includes(tag)
  ) {
    const trimmed = inner.trim();
    return trimmed ? `\n\n${trimmed}\n\n` : "";
  }
  return inner;
}

function normalizeMultiline(text: string): string {
  return text
    .replace(/\r\n?/gu, "\n")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export function extractReadablePageContent(
  document: Document,
  options: ExtractPageContentOptions,
): ExtractedPageContent {
  const view = document.defaultView;
  const url = document.location?.href ?? document.URL ?? "";
  const baseURI = document.baseURI || url || "https://example.invalid/";
  const title =
    readMeta(document, ['meta[property="og:title"]', 'meta[name="twitter:title"]']) ||
    document.title?.trim() ||
    document.querySelector("h1")?.textContent?.replace(/\s+/gu, " ").trim() ||
    "Untitled Page";
  const siteName = readMeta(document, [
    'meta[property="og:site_name"]',
    'meta[name="application-name"]',
  ]);
  const author = readMeta(document, [
    'meta[name="author"]',
    'meta[property="article:author"]',
    'meta[name="twitter:creator"]',
  ]);
  const publishedTime = readMeta(document, [
    'meta[property="article:published_time"]',
    'meta[name="pubdate"]',
    'meta[name="publishdate"]',
  ]);
  const excerpt = readMeta(document, [
    'meta[name="description"]',
    'meta[property="og:description"]',
  ]);
  const lang = document.documentElement?.getAttribute("lang")?.trim() || undefined;

  let container = document.createElement("div");
  let resolvedScope: string = options.scope;

  if (options.scope === "selection") {
    const sel = view?.getSelection?.() ?? document.getSelection?.();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      throw new PageControlError(
        "NOT_FOUND",
        "当前页面没有选中任何文本或内容；请改用 scope='article'、'page' 或指定 selector/idx",
      );
    }
    for (let i = 0; i < sel.rangeCount; i += 1) {
      container.appendChild(sel.getRangeAt(i).cloneContents());
    }
    resolvedScope = "selection";
  } else {
    let sourceEl: Element;
    if (options.scope === "element") {
      if (!options.targetElement) {
        throw new PageControlError("NOT_FOUND", "scope='element' 需要提供有效的页面元素 idx");
      }
      sourceEl = options.targetElement;
      resolvedScope = `element:${sourceEl.tagName.toLowerCase()}`;
    } else if (options.scope === "selector") {
      const sel = options.selector?.trim();
      if (!sel) {
        throw new PageControlError("NOT_FOUND", "scope='selector' 需要提供 CSS selector");
      }
      const matched = document.querySelector(sel);
      if (!matched) {
        throw new PageControlError("NOT_FOUND", `未找到匹配 selector "${sel}" 的元素`);
      }
      sourceEl = matched;
      resolvedScope = `selector:${sel.slice(0, 64)}`;
    } else if (options.scope === "page") {
      sourceEl = document.body ?? document.documentElement;
      resolvedScope = "page:body";
    } else {
      const picked = selectArticleRoot(document);
      sourceEl = picked.element;
      resolvedScope = picked.resolvedScope;
    }

    // Snapshot live canvases onto temporary attributes before cloning so drawn charts survive export
    const liveCanvases = [
      ...(sourceEl.tagName.toUpperCase() === "CANVAS" ? [sourceEl] : []),
      ...sourceEl.querySelectorAll("canvas"),
    ] as HTMLCanvasElement[];
    const stampedCanvases: HTMLCanvasElement[] = [];
    for (const c of liveCanvases) {
      if (isVisuallyHidden(c, view)) continue;
      const snap = trySnapshotCanvas(c);
      if (snap) {
        c.setAttribute("data-duoflow-canvas-src", snap);
        stampedCanvases.push(c);
      }
    }
    // Also mark visually hidden descendants so cloning preserves visibility filtering
    const hiddenMarked: Element[] = [];
    try {
      for (const desc of sourceEl.querySelectorAll("*")) {
        if (desc.matches(STRIP_ALWAYS_SELECTOR)) continue;
        if (isVisuallyHidden(desc, view)) {
          desc.setAttribute("data-duoflow-export-hidden", "1");
          hiddenMarked.push(desc);
        }
      }
      const cloned = sourceEl.cloneNode(true) as Element;
      if (cloned.tagName.toUpperCase() === "BODY") {
        container = document.createElement("div");
        while (cloned.firstChild) container.appendChild(cloned.firstChild);
      } else {
        container.appendChild(cloned);
      }
      for (const h of container.querySelectorAll('[data-duoflow-export-hidden="1"]')) {
        h.remove();
      }
    } finally {
      for (const c of stampedCanvases) c.removeAttribute("data-duoflow-canvas-src");
      for (const h of hiddenMarked) h.removeAttribute("data-duoflow-export-hidden");
    }
  }

  const { pendingImages, inlinedImageCount } = sanitizeClonedSubtree(container, document, {
    scope: options.scope,
    baseURI,
    embedImages: options.embedImages !== false,
    maxPendingImages: options.maxPendingImages ?? 40,
  });

  const contentHtml = container.innerHTML.trim();
  const markdownBody = normalizeMultiline(nodeToMarkdown(container, 0));
  const plainTextBody = normalizeMultiline(nodeToPlainText(container));

  return {
    title,
    url,
    ...(siteName ? { siteName } : {}),
    ...(author ? { author } : {}),
    ...(publishedTime ? { publishedTime } : {}),
    ...(excerpt ? { excerpt } : {}),
    ...(lang ? { lang } : {}),
    scope: options.scope,
    resolvedScope,
    contentHtml,
    markdownBody,
    plainTextBody,
    pendingImages,
    inlinedImageCount,
    charCount: plainTextBody.length,
  };
}
