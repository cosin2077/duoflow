import { t } from "./i18n.js";
import { esc, icon } from "./utils.js";

function isSafeMarkdownHref(rawUrl) {
  const value = String(rawUrl || "").trim();
  if (!value) return false;
  if (value.startsWith("#") || value.startsWith("/")) return true;
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

function renderInlineMarkdown(rawLine) {
  if (!rawLine) return "";
  const tokens = [];
  const stash = (html) => {
    const idx = tokens.length;
    tokens.push(html);
    return `@@DFMD${idx}@@`;
  };

  // 1. Protect inline code spans first so inner punctuation is never formatted
  let text = String(rawLine).replace(/`([^`\n]+)`/g, (_m, code) => {
    return stash(`<code class="df-md-code">${esc(code)}</code>`);
  });

  // 2. Escape all remaining raw HTML
  text = esc(text);

  // 3. Markdown links [label](url) — handle balanced single-level parens in URL (e.g. javascript:alert(1))
  text = text.replace(
    /\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+&quot;([^&]*)&quot;)?\)/g,
    (_m, label, rawUrl) => {
      const unescapedUrl = rawUrl.replace(/&amp;/g, "&");
      if (!isSafeMarkdownHref(unescapedUrl)) {
        return label;
      }
      return stash(
        `<a class="df-md-link" href="${esc(unescapedUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`,
      );
    },
  );

  // 4. Bare http(s) autolinks
  text = text.replace(/(^|[\s(])((?:https?:\/\/)[^\s<>()]+[^\s<>().,;:!?'"])/g, (_m, lead, url) => {
    const unescapedUrl = url.replace(/&amp;/g, "&");
    if (!isSafeMarkdownHref(unescapedUrl)) return `${lead}${url}`;
    return `${lead}${stash(
      `<a class="df-md-link" href="${esc(unescapedUrl)}" target="_blank" rel="noopener noreferrer">${url}</a>`,
    )}`;
  });

  // 5. Bold + Italic, Bold, Italic, Strikethrough
  text = text.replace(/\*\*\*([^*\n]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  text = text.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  text = text.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

  // 6. Restore stashed HTML tokens
  return text.replace(/@@DFMD(\d+)@@/g, (_m, idx) => tokens[Number(idx)] ?? "");
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line) {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function renderCodeBlock(lang, codeLines) {
  const cleanLang = String(lang || "")
    .trim()
    .slice(0, 32);
  const rawCode = codeLines.join("\n");
  return `<div class="df-md-pre-wrap"><div class="df-md-pre-head"><span class="df-md-pre-lang mono">${esc(cleanLang || "text")}</span><button type="button" class="df-btn df-btn-ghost df-btn-sm df-md-copy-btn" data-md-copy-code="${esc(rawCode)}" aria-label="${esc(t("common.copy"))}">${icon("copy")}<span>${esc(t("common.copy"))}</span></button></div><pre class="df-md-pre"><code>${esc(rawCode)}</code></pre></div>`;
}

const MD_CACHE_MAX_ENTRIES = 256;
const MD_CACHE_MAX_CHARS = 3_000_000;
const mdRenderCache = new Map();
let mdRenderCacheChars = 0;

function getCachedMarkdown(key) {
  const hit = mdRenderCache.get(key);
  if (hit === undefined) return null;
  mdRenderCache.delete(key);
  mdRenderCache.set(key, hit);
  return hit;
}

function setCachedMarkdown(key, html) {
  const weight = key.length + html.length;
  if (weight > 400_000) return;
  const prev = mdRenderCache.get(key);
  if (prev !== undefined) {
    mdRenderCacheChars -= key.length + prev.length;
    mdRenderCache.delete(key);
  }
  mdRenderCache.set(key, html);
  mdRenderCacheChars += weight;
  while (mdRenderCache.size > MD_CACHE_MAX_ENTRIES || mdRenderCacheChars > MD_CACHE_MAX_CHARS) {
    const oldest = mdRenderCache.keys().next().value;
    if (oldest === undefined) break;
    const oldVal = mdRenderCache.get(oldest) || "";
    mdRenderCache.delete(oldest);
    mdRenderCacheChars = Math.max(0, mdRenderCacheChars - (oldest.length + oldVal.length));
  }
}

export function renderSafeMarkdown(source) {
  const normalized = String(source ?? "").replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return "";
  const cacheKey = `${t("common.copy")}\0${normalized}`;
  const cached = getCachedMarkdown(cacheKey);
  if (cached !== null) return cached;

  const lines = normalized.split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block (supports unclosed fence while streaming)
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})\s*([^\s`~]*)\s*$/);
    if (fenceMatch) {
      const markerChar = fenceMatch[1][0];
      const markerLen = fenceMatch[1].length;
      const lang = fenceMatch[2] || "";
      const closeRe = new RegExp(`^\\s*${markerChar}{${markerLen},}\\s*$`);
      const codeLines = [];
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing fence
      out.push(renderCodeBlock(lang, codeLines));
      continue;
    }

    // Heading (# .. ######)
    const headingMatch = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      const level = Math.min(6, Math.max(1, headingMatch[1].length));
      out.push(
        `<h${level} class="df-md-h df-md-h${level}">${renderInlineMarkdown(headingMatch[2])}</h${level}>`,
      );
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      out.push('<hr class="df-md-hr">');
      i += 1;
      continue;
    }

    // Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headerCells = splitTableRow(line);
      const alignments = splitTableRow(lines[i + 1]).map((cell) => {
        if (cell.startsWith(":") && cell.endsWith(":")) return "center";
        if (cell.endsWith(":")) return "right";
        return "left";
      });
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        bodyRows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const headHtml = headerCells
        .map(
          (cell, idx) =>
            `<th style="text-align:${alignments[idx] || "left"}">${renderInlineMarkdown(cell)}</th>`,
        )
        .join("");
      const bodyHtml = bodyRows
        .map(
          (row) =>
            `<tr>${headerCells
              .map(
                (_h, idx) =>
                  `<td style="text-align:${alignments[idx] || "left"}">${renderInlineMarkdown(row[idx] ?? "")}</td>`,
              )
              .join("")}</tr>`,
        )
        .join("");
      out.push(
        `<div class="df-md-table-wrap"><table class="df-md-table"><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`,
      );
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      out.push(
        `<blockquote class="df-md-quote">${renderSafeMarkdown(quoteLines.join("\n"))}</blockquote>`,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        let itemText = lines[i].replace(/^\s*[-*+]\s+/, "");
        let taskPrefix = "";
        const taskMatch = itemText.match(/^\[([ xX])\]\s+(.*)$/);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === "x";
          taskPrefix = `<span class="df-md-check ${checked ? "is-checked" : ""}" aria-hidden="true">${checked ? "✓" : ""}</span>`;
          itemText = taskMatch[2];
        }
        items.push(`<li>${taskPrefix}${renderInlineMarkdown(itemText)}</li>`);
        i += 1;
      }
      out.push(`<ul class="df-md-list">${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*\d+\.\s+/, "");
        items.push(`<li>${renderInlineMarkdown(itemText)}</li>`);
        i += 1;
      }
      out.push(`<ol class="df-md-list df-md-ol">${items.join("")}</ol>`);
      continue;
    }

    // Paragraph (consume consecutive plain lines until next block syntax)
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(`{3,}|~{3,})/.test(lines[i]) &&
      !/^\s*#{1,6}\s+/.test(lines[i]) &&
      !/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    out.push(`<p class="df-md-p">${paraLines.map(renderInlineMarkdown).join("<br>")}</p>`);
  }

  const html = `<div class="df-md">${out.join("")}</div>`;
  setCachedMarkdown(cacheKey, html);
  return html;
}

export function bindMarkdownCopyButtons(root, safeCopy) {
  if (!root || typeof safeCopy !== "function") return;
  root.querySelectorAll("[data-md-copy-code]").forEach((btn) => {
    if (btn.dataset.mdCopyBound === "1") return;
    btn.dataset.mdCopyBound = "1";
    btn.addEventListener("click", async () => {
      await safeCopy(btn.getAttribute("data-md-copy-code") || "", btn);
    });
  });
}
