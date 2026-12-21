import type {
  CanonicalMessage,
  CanonicalToolCall,
  ToolCall,
  ToolOutputTrust,
} from "@duoflow/contracts";
import { sanitizeSkillGuideText, sanitizeSkillParameterSchema } from "../agent/skill-guides";
import {
  base64ByteLength,
  MAX_UPLOAD_FILES,
  MAX_UPLOAD_TOTAL_BYTES,
} from "../page-control/upload-policy";

const TOOL_SOURCE_LABELS: Record<ToolOutputTrust, string> = {
  "trusted-status": "",
  page: "页面",
  web: "网络",
  server: "服务端",
  "cross-tab": "跨标签页",
  attachment: "附件",
  "local-file": "本地文件",
  "generated-data": "模型生成",
};

function truncateText(value: unknown, limit: number): string {
  const text = String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function shortPath(value: unknown, maxLen = 34): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const cleaned = raw.replace(/^\/+|\/+$/gu, "");
  if (!cleaned) return "/";
  const parts = cleaned.split("/").filter(Boolean);
  const candidate =
    parts.length <= 2 ? cleaned : `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  return candidate.length > maxLen ? `${candidate.slice(0, maxLen)}…` : candidate;
}

function shortUrl(value: unknown, maxLen = 36): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    const compact = `${parsed.host}${path}`;
    return compact.length > maxLen ? `${compact.slice(0, maxLen)}…` : compact;
  } catch {
    const stripped = raw.replace(/^https?:\/\//u, "");
    return stripped.length > maxLen ? `${stripped.slice(0, maxLen)}…` : stripped;
  }
}

export type ToolSemanticCategory =
  | "search"
  | "web"
  | "file"
  | "page"
  | "code"
  | "memory"
  | "tab"
  | "agent"
  | "tool";

export function toolSemanticCategory(name: string): ToolSemanticCategory {
  if (
    name === "web_search" ||
    name === "web_search_batch" ||
    name === "web_search_domains" ||
    name === "search_tools" ||
    name === "conversation_search" ||
    name === "page_source_search"
  ) {
    return "search";
  }
  if (
    name === "web_extract" ||
    name === "fetch_url" ||
    name === "http_fetch" ||
    name === "http_fetch_batch" ||
    name === "navigate" ||
    name === "go_back"
  ) {
    return "web";
  }
  if (
    name === "file_system" ||
    name === "filesystem_list" ||
    name === "filesystem_read" ||
    name === "filesystem_write" ||
    name === "create_file" ||
    name === "download_file" ||
    name === "save_page" ||
    name === "upload_files" ||
    name === "read_result"
  ) {
    return "file";
  }
  if (
    name === "page_snapshot" ||
    name === "get_page_text" ||
    name === "get_page_html" ||
    name === "get_element_text" ||
    name === "click_element" ||
    name === "click_at" ||
    name === "input_text" ||
    name === "press_key" ||
    name === "select_option" ||
    name === "hover_element" ||
    name === "scroll" ||
    name === "drag_element" ||
    name === "check_element" ||
    name === "wait_for" ||
    name === "take_screenshot" ||
    name === "browser_capture_visible" ||
    name === "resolve_text" ||
    name === "annotate"
  ) {
    return "page";
  }
  if (
    name === "run_js" ||
    name === "call_script" ||
    name === "verify_html" ||
    name === "verify_js" ||
    name === "console_logs" ||
    name === "network_log" ||
    name === "page_source_read" ||
    name === "page_source_capture"
  ) {
    return "code";
  }
  if (
    name === "memorize" ||
    name === "memo" ||
    name === "manage_memory" ||
    name === "record_reflection" ||
    name === "agent_storage" ||
    name === "global_store" ||
    name === "var_save" ||
    name === "var_load"
  ) {
    return "memory";
  }
  if (
    name === "open_tab" ||
    name === "browser_tab_open" ||
    name === "browser_tab_update" ||
    name === "browser_tabs_close" ||
    name === "browser_tabs_list" ||
    name === "browser_tab_group" ||
    name === "cross_page"
  ) {
    return "tab";
  }
  if (name === "spawn_sub_agent" || name === "llm_process" || name === "analyze_image") {
    return "agent";
  }
  return "tool";
}

export function firstSentence(value: unknown, limit = 90): string {
  const raw = String(value ?? "");
  const slice =
    raw.length > Math.max(limit * 4, 400) ? raw.slice(0, Math.max(limit * 4, 400)) : raw;
  const text = slice.replace(/\s+/gu, " ").trim();
  if (!text) return "";
  const first = text.match(/^[^。！？!?；;]+[。！？!?；;]?/u)?.[0] ?? text;
  return first.length > limit ? `${first.slice(0, limit)}…` : first;
}

export function toolOutputSourceLabel(outputTrust: ToolOutputTrust): string {
  return TOOL_SOURCE_LABELS[outputTrust];
}

const TOOL_LABELS: Record<string, string> = {
  agent_storage: "读写 Agent 存储",
  analyze_image: "分析图片",
  browser_capture_visible: "截取可见区域",
  browser_tab_group: "整理标签页分组",
  browser_tab_open: "打开新标签页",
  browser_tab_update: "更新标签页",
  browser_tabs_close: "关闭标签页",
  browser_tabs_list: "列出标签页",
  call_script: "运行脚本",
  check_element: "检查元素",
  compact_history: "压缩上下文",
  companion_info: "读取本地助手信息",
  console_logs: "读取控制台日志",
  conversation_get: "读取会话",
  conversation_search: "搜索会话",
  create_file: "创建文件",
  cross_page: "跨页面操作",
  download_file: "下载文件",
  drag_element: "拖动元素",
  export_conversation: "导出会话",
  file_system: "文件工作区",
  filesystem_list: "列出文件",
  filesystem_read: "读取文件",
  filesystem_write: "写入文件",
  get_mouse_activity: "读取鼠标轨迹",
  get_page_html: "读取页面 HTML",
  global_store: "读写全局存储",
  http_fetch: "HTTP 请求",
  http_fetch_batch: "批量 HTTP 请求",
  llm_process: "模型处理文本",
  manage_agent_config: "管理 Agent 配置",
  manage_cookies: "管理 Cookie",
  manage_memory: "管理记忆",
  lookup_messages: "查证历史原文",
  manage_page_automations: "管理页面自动化",
  manage_reading_aids: "管理阅读辅助",
  manage_scripts: "管理脚本",
  manage_skill_recording: "录制 skill",
  manage_system_prompt: "管理系统提示词",
  manage_tools: "管理工具",
  memo: "记录备忘",
  memorize: "保存记忆",
  monitor: "监控页面",
  network_log: "读取网络日志",
  open_tab: "打开标签页",
  page_source_capture: "抓取页面源码",
  page_source_overlay_apply: "应用源码覆盖",
  page_source_overlay_remove: "移除源码覆盖",
  page_source_read: "读取页面源码",
  page_source_search: "搜索页面源码",
  read_pdf_attachment: "读取 PDF 附件",
  read_result: "读取工具结果",
  record_reflection: "记录反思",
  resolve_text: "定位页面文本",
  run_skill_guide: "运行 skill 指南",
  save_page: "保存网页",
  storage: "读写页面存储",
  take_screenshot: "截图",
  tts: "朗读文本",
  update_agent_status: "更新状态",
  upload_files: "上传文件",
  var_clear: "清除变量",
  var_load: "读取变量",
  var_save: "保存变量",
  verify_html: "校验 HTML",
  verify_js: "校验 JS",
  wait_for: "等待页面条件",
  web_search_batch: "批量网页搜索",
  web_search_domains: "按站点搜索",
};

const TOOL_LABELS_EN: Record<string, string> = {
  agent_storage: "Agent storage",
  analyze_image: "Analyze image",
  browser_capture_visible: "Capture visible area",
  browser_tab_group: "Organize tab groups",
  browser_tab_open: "Open new tab",
  browser_tab_update: "Update tab",
  browser_tabs_close: "Close tabs",
  browser_tabs_list: "List tabs",
  call_script: "Run script",
  check_element: "Inspect element",
  click_element: "Click element",
  compact_history: "Compact history",
  companion_info: "Companion info",
  console_logs: "Read console logs",
  conversation_get: "Read conversation",
  conversation_search: "Search conversations",
  create_file: "Create file",
  cross_page: "Cross-page action",
  download_file: "Download file",
  drag_element: "Drag element",
  export_conversation: "Export conversation",
  file_system: "File workspace",
  filesystem_list: "List files",
  filesystem_read: "Read file",
  filesystem_write: "Write file",
  fill_input: "Fill input",
  get_page_html: "Read page HTML",
  http_fetch: "HTTP request",
  http_fetch_batch: "Batch HTTP requests",
  navigate_to: "Navigate to URL",
  network_log: "Read network log",
  open_tab: "Open tab",
  page_snapshot: "Read page snapshot",
  press_key: "Press key",
  read_pdf_attachment: "Read PDF attachment",
  read_result: "Read tool result",
  resolve_text: "Locate text on page",
  save_page: "Save webpage",
  scroll_page: "Scroll page",
  select_option: "Select option",
  take_screenshot: "Take screenshot",
  wait_for: "Wait for condition",
  web_extract: "Extract webpage",
  web_search: "Web search",
  web_search_batch: "Batch web search",
};

/** Localized label for any tool name; unknown tools humanize snake_case in EN or keep raw name in ZH. */
export function toolDisplayName(name: string, locale = "zh-CN"): string {
  if (!locale.toLowerCase().startsWith("zh")) {
    const mapped = TOOL_LABELS_EN[name];
    if (mapped) return mapped;
    const humanized = name.replace(/[_-]+/gu, " ").trim();
    return humanized ? humanized.charAt(0).toUpperCase() + humanized.slice(1) : name;
  }
  return TOOL_LABELS[name] ?? name;
}

const PARSED_TOOL_RESULT_CACHE_MAX = 128;
const parsedToolResultCache = new Map<string, Record<string, unknown> | undefined>();

function parseToolResult(result: string | undefined): Record<string, unknown> | undefined {
  if (!result) return undefined;
  if (parsedToolResultCache.has(result)) {
    const cached = parsedToolResultCache.get(result);
    parsedToolResultCache.delete(result);
    parsedToolResultCache.set(result, cached);
    return cached;
  }
  let resolved: Record<string, unknown> | undefined;
  try {
    const parsed: unknown = JSON.parse(result);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      resolved = record;
      for (const key of ["data", "result", "value"]) {
        const inner = record[key];
        if (inner && typeof inner === "object" && !Array.isArray(inner)) {
          resolved = { ...record, ...(inner as Record<string, unknown>) };
          break;
        }
      }
    }
  } catch {
    resolved = undefined;
  }
  if (parsedToolResultCache.size >= PARSED_TOOL_RESULT_CACHE_MAX) {
    const oldest = parsedToolResultCache.keys().next().value;
    if (oldest !== undefined) parsedToolResultCache.delete(oldest);
  }
  parsedToolResultCache.set(result, resolved);
  return resolved;
}

/** Element label reported by the page (e.g. "Submit order"), when the tool returned one. */
export function toolElementLabel(result: string | undefined): string | undefined {
  const label = parseToolResult(result)?.label;
  return typeof label === "string" && label.trim() ? label.trim().slice(0, 40) : undefined;
}

/** One short, human line describing what a finished tool returned. */
export function toolResultSummary(
  call: CanonicalToolCall,
  result: string | undefined,
): string | undefined {
  const parsed = parseToolResult(result);
  if (!parsed) {
    if (!result) return undefined;
    return result.length > 120
      ? `${result.length.toLocaleString()} 字`
      : firstSentence(result, 60) || undefined;
  }
  if (parsed.ok === false) return undefined;
  const name = call.targetName ?? call.name;
  const count = (value: unknown) => (Array.isArray(value) ? value.length : undefined);
  if (name === "save_page" && typeof parsed.filename === "string") {
    const kb =
      typeof parsed.bytes === "number" && parsed.bytes > 0
        ? ` · ${parsed.bytes >= 1024 * 1024 ? `${(parsed.bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(parsed.bytes / 1024))} KB`}`
        : "";
    return `${parsed.filename}${kb}`;
  }
  if (
    name === "read_pdf_attachment" &&
    parsed.mode === "image" &&
    typeof parsed.page === "number"
  ) {
    const total = typeof parsed.totalPages === "number" ? `/${parsed.totalPages}` : "";
    const dims =
      typeof parsed.width === "number" && typeof parsed.height === "number"
        ? ` · ${parsed.width}×${parsed.height}`
        : "";
    return `第 ${parsed.page}${total} 页图片${dims}`;
  }
  if (typeof parsed.verified === "boolean" && parsed.clicked)
    return parsed.verified ? "页面已响应" : "已点击，未观察到页面变化";
  if (parsed.input === true) return "已填入";
  if (typeof parsed.pressed === "string") return `已按下 ${parsed.pressed}`;
  const text = parsed.text ?? parsed.content ?? parsed.markdown ?? parsed.html ?? parsed.source;
  if (typeof text === "string")
    return `${text.length.toLocaleString()} 字${parsed.truncated ? "（已截断）" : ""}`;
  const elements = count(parsed.elements) ?? count(parsed.nodes) ?? count(parsed.controls);
  if (name === "page_snapshot" && elements !== undefined)
    return `${elements} 个控件${parsed.truncated ? "（已截断）" : ""}`;
  const results = count(parsed.results) ?? count(parsed.items) ?? count(parsed.elements);
  if (results !== undefined) return `${results} 条结果`;
  if (typeof parsed.title === "string" && parsed.title) return firstSentence(parsed.title, 40);
  if (typeof parsed.message === "string" && parsed.message)
    return firstSentence(parsed.message, 60);
  return undefined;
}

export function toolSummary(
  call: CanonicalToolCall,
  elementLabel?: string,
  locale = "zh-CN",
): string {
  const delegatedName = call.arguments.name;
  const name =
    call.targetName ??
    (call.name === "call_tool" && typeof delegatedName === "string" ? delegatedName : call.name);
  const delegatedArguments = call.arguments.arguments;
  const args =
    call.name === "call_tool" &&
    delegatedArguments &&
    typeof delegatedArguments === "object" &&
    !Array.isArray(delegatedArguments)
      ? (delegatedArguments as Record<string, unknown>)
      : call.arguments;
  if (!locale.toLowerCase().startsWith("zh")) {
    const base = toolDisplayName(name, locale);
    const target =
      elementLabel ||
      (typeof args.text === "string" && args.text.trim()) ||
      (typeof args.query === "string" && args.query.trim()) ||
      (typeof args.url === "string" && args.url.trim()) ||
      (typeof args.direction === "string" && args.direction.trim());
    return target ? `${base} (${String(target).slice(0, 32)})` : base;
  }
  switch (name) {
    case "page_snapshot":
      return "获取页面快照";
    case "get_page_text":
      return "读取页面正文";
    case "save_page": {
      const fmt = String(args.format ?? "html").toUpperCase();
      const fmtLabel =
        fmt === "MD" ? "Markdown" : fmt === "HTML" ? "独立 HTML" : fmt === "PDF" ? "PDF" : fmt;
      const custom =
        typeof args.filename === "string" && args.filename.trim()
          ? ` · ${args.filename.trim()}`
          : "";
      return `保存网页为 ${fmtLabel}${custom}`;
    }
    case "read_pdf_attachment": {
      const page = typeof args.page === "number" ? args.page : 1;
      if (args.mode === "image") return `渲染 PDF 第 ${page} 页为图片`;
      if (typeof args.query === "string" && args.query.trim()) {
        return `搜索 PDF「${args.query.trim().slice(0, 32)}」`;
      }
      return `读取 PDF 第 ${page} 页`;
    }
    case "get_element_text":
      return elementLabel
        ? `读取「${elementLabel}」的文本`
        : `读取元素 ${String(args.idx ?? "")} 的文本`;
    case "click_element":
      return elementLabel ? `点击「${elementLabel}」` : `点击元素 ${String(args.idx ?? "")}`;
    case "click_at":
      return `点击坐标 (${String(args.x ?? "")}, ${String(args.y ?? "")})`;
    case "manage_cookies": {
      const action = String(args.action ?? "list").toLowerCase();
      const verb = { list: "读取", set: "写入", delete: "删除" }[action] ?? "读取";
      return `${verb} Cookie${args.name ? ` ${String(args.name)}` : "列表"}`;
    }
    case "notify_user":
      return "发送系统通知";
    case "copy_text":
      return "复制文本到剪贴板";
    case "input_text":
      return elementLabel
        ? `在「${elementLabel}」中输入`
        : `向元素 ${String(args.idx ?? "")} 输入文本`;
    case "press_key":
      return `按下 ${String(args.key ?? "按键")}`;
    case "select_option":
      return `选择下拉项「${String(args.value ?? "").slice(0, 20)}」`;
    case "hover_element":
      return elementLabel ? `悬停「${elementLabel}」` : `悬停元素 ${String(args.idx ?? "")}`;
    case "scroll":
      return `滚动页面（${String(args.direction ?? "down")}）`;
    case "wait":
      return `等待 ${String(args.ms ?? "0")}ms`;
    case "navigate":
      return `跳转 ${String(args.url ?? "").slice(0, 40)}`;
    case "open_tab": {
      const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
      if (!rawUrl) return "打开后台标签页";
      try {
        return `在后台打开 ${new URL(rawUrl).host}`;
      } catch {
        return `在后台打开 ${rawUrl.slice(0, 40)}`;
      }
    }
    case "go_back":
      return "返回上一页";
    case "annotate":
      return `标注「${String(args.text ?? "").slice(0, 20)}」`;
    case "manage_annotations":
      return `管理标注（${String(args.action ?? "")}）`;
    case "manage_agent_library":
      return `管理资料库（${String(args.action ?? "")}）`;
    case "file_system": {
      const action = String(args.action ?? args.operation ?? "").toLowerCase();
      const target = shortPath(args.path ?? args.file ?? args.target ?? args.dir);
      if (action === "read" || action === "get" || action === "cat") {
        return target ? `读取 ${target}` : "读取文件";
      }
      if (action === "write" || action === "create" || action === "edit" || action === "append") {
        return target ? `写入 ${target}` : "写入文件";
      }
      if (action === "list" || action === "ls" || action === "readdir") {
        return target ? `列出 ${target}` : "列出工作区文件";
      }
      if (action === "delete" || action === "remove" || action === "rm") {
        return target ? `删除 ${target}` : "删除文件";
      }
      if (action === "search" || action === "grep" || action === "find" || action === "glob") {
        const q = truncateText(args.query ?? args.pattern, 24);
        return q ? `搜索文件「${q}」` : "搜索工作区文件";
      }
      if (action === "stat" || action === "exists" || action === "info") {
        return target ? `检查 ${target}` : "检查文件信息";
      }
      if (action === "mkdir") {
        return target ? `创建目录 ${target}` : "创建目录";
      }
      if (action === "move" || action === "rename" || action === "copy") {
        return target ? `整理 ${target}` : "整理文件";
      }
      return target ? `访问 ${target}` : "文件工作区";
    }
    case "filesystem_read": {
      const target = shortPath(args.path ?? args.file);
      return target ? `读取 ${target}` : "读取文件";
    }
    case "filesystem_write": {
      const target = shortPath(args.path ?? args.file);
      return target ? `写入 ${target}` : "写入文件";
    }
    case "filesystem_list": {
      const target = shortPath(args.path ?? args.dir);
      return target ? `列出 ${target}` : "列出文件";
    }
    case "web_search":
      return `搜索「${truncateText(args.query, 24)}」`;
    case "web_search_batch": {
      const queries = Array.isArray(args.queries) ? args.queries : [];
      if (queries.length === 1) return `搜索「${truncateText(queries[0], 24)}」`;
      return queries.length > 1 ? `批量搜索 ${queries.length} 个关键词` : "批量网页搜索";
    }
    case "search_tools":
      return `查找工具「${truncateText(args.query, 30)}」`;
    case "web_extract":
      return `提取正文 ${shortUrl(args.url, 34)}`;
    case "fetch_url":
      return `抓取 ${shortUrl(args.url, 34)}`;
    case "run_js":
      return `执行 JS：${truncateText(args.code, 40)}`;
    case "add_element":
      return "插入 HTML 元素";
    case "remove_element":
      return `移除元素 ${String(args.idx ?? "")}`;
    case "set_style":
      return `设置元素 ${String(args.idx ?? "")} 样式`;
    case "inject_css":
      return "注入全局样式";
    case "create_ui":
      return "创建 UI 组件";
    case "manage_skills":
      return `管理 skill（${String(args.action ?? "")}）`;
    case "spawn_sub_agent":
      return "启动子代理调研";
    default:
      return toolDisplayName(name);
  }
}

function formatUploadBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function safeUploadLabel(value: unknown, fallback: string): string {
  const label = String(value ?? "")
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return (label || fallback).slice(0, 160);
}

export interface ApprovalAttachmentMetadata {
  id: string;
  name?: string | undefined;
  size: number;
}

function uploadApprovalSummary(
  arguments_: Record<string, unknown>,
  attachmentMetadata: ReadonlyMap<string, ApprovalAttachmentMetadata>,
): string {
  const target =
    arguments_.target && typeof arguments_.target === "object" && !Array.isArray(arguments_.target)
      ? (arguments_.target as Record<string, unknown>)
      : {};
  const rawFiles = Array.isArray(arguments_.files) ? arguments_.files : [];
  let totalBytes = 0;
  let unknownSizeCount = 0;
  const previews = rawFiles.slice(0, MAX_UPLOAD_FILES).map((rawFile, index) => {
    const file =
      rawFile && typeof rawFile === "object" && !Array.isArray(rawFile)
        ? (rawFile as Record<string, unknown>)
        : {};
    const attachment =
      typeof file.fileRef === "string" ? attachmentMetadata.get(file.fileRef) : undefined;
    const name = safeUploadLabel(
      file.name ?? attachment?.name,
      typeof file.fileRef === "string" ? `会话附件 ${index + 1}` : `文件 ${index + 1}`,
    );
    const fileInfo =
      file.fileInfo && typeof file.fileInfo === "object" && !Array.isArray(file.fileInfo)
        ? (file.fileInfo as Record<string, unknown>)
        : {};
    const blob =
      file.blob && typeof file.blob === "object" && !Array.isArray(file.blob)
        ? (file.blob as Record<string, unknown>)
        : {};
    let size: number | undefined;
    if (typeof file.content === "string") size = new TextEncoder().encode(file.content).byteLength;
    else if (typeof file.base64 === "string") size = base64ByteLength(file.base64);
    else {
      const candidate = file.size ?? file.bytes ?? fileInfo.bytes ?? blob.size ?? attachment?.size;
      if (typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0) {
        size = candidate;
      }
    }
    if (size === undefined) {
      unknownSizeCount += 1;
      return `${name}（大小待读取校验）`;
    }
    totalBytes += size;
    return `${name}（${formatUploadBytes(size)}）`;
  });
  const targetLabel = safeUploadLabel(
    target.label ?? target.name ?? target.selector ?? arguments_.idx,
    "按页面中的唯一上传控件定位",
  );
  const sizeSummary = unknownSizeCount
    ? `已知合计 ${formatUploadBytes(totalBytes)}；${unknownSizeCount} 项附件大小待读取校验`
    : `合计 ${formatUploadBytes(totalBytes)}`;
  const omittedCount = Math.max(0, rawFiles.length - previews.length);
  return [
    `上传控件：${targetLabel}`,
    `文件（${rawFiles.length} 项）：${previews.join("；") || "（无）"}${omittedCount ? `；另有 ${omittedCount} 项` : ""}`,
    `大小：${sizeSummary}（单文件上限 30 MiB，总量上限 ${formatUploadBytes(MAX_UPLOAD_TOTAL_BYTES)}）`,
    "目标网站可能在文件填入时立即开始上传；批准后只能确认控件已填入，不代表服务端已完成接收。",
  ].join("\n");
}

export function toolApprovalAttachmentReferences(
  call: Pick<ToolCall, "name" | "arguments">,
): string[] {
  if (call.name !== "upload_files" || !Array.isArray(call.arguments.files)) return [];
  return [
    ...new Set(
      call.arguments.files.flatMap((file) =>
        file && typeof file === "object" && !Array.isArray(file) && typeof file.fileRef === "string"
          ? [file.fileRef]
          : [],
      ),
    ),
  ];
}

function skillStepSummary(value: unknown, index: number): string {
  const step =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const target =
    step.target && typeof step.target === "object" && !Array.isArray(step.target)
      ? (step.target as Record<string, unknown>)
      : {};
  const instruction = sanitizeSkillGuideText(
    step.instruction ?? target.label ?? target.name ?? "待补充",
    160,
  );
  const parameter =
    typeof step.parameter === "string" ? ` · 参数 ${safeUploadLabel(step.parameter, "")}` : "";
  return `${index + 1}. ${safeUploadLabel(step.action, "步骤")} · ${instruction || "待补充"}${parameter}`;
}

function checklistSummary(value: unknown, fallback: string): string {
  if (!Array.isArray(value)) return fallback;
  const items = value
    .filter((item): item is string => typeof item === "string")
    .slice(0, 20)
    .map((item) => sanitizeSkillGuideText(item, 200))
    .filter(Boolean);
  return items.join("；") || fallback;
}

function skillApprovalSummary(name: string, arguments_: Record<string, unknown>): string {
  const action = typeof arguments_.action === "string" ? arguments_.action : "保存";
  const scope = arguments_.scope === "global" ? "所有站点" : "当前站点";
  const skillName = safeUploadLabel(arguments_.name, "未命名技能");
  const description = sanitizeSkillGuideText(
    arguments_.newDescription ?? arguments_.description ?? "",
    400,
  );
  const rawParameters = arguments_.newParameters ?? arguments_.parameters;
  const rawSteps = arguments_.newSteps ?? arguments_.steps;
  const stepList = Array.isArray(rawSteps) ? rawSteps.slice(0, 80) : [];
  const implementation = arguments_.newImplementation ?? arguments_.implementation;
  const lines = [
    `操作：${action}`,
    `技能：${skillName}`,
    `持久化范围：${scope}`,
    ...(description ? [`用途：${description}`] : []),
  ];
  if (rawParameters !== undefined) {
    try {
      lines.push(
        `运行参数：${JSON.stringify(sanitizeSkillParameterSchema(rawParameters)).slice(0, 1200)}`,
      );
    } catch (error) {
      lines.push(`运行参数：无法安全预览（${sanitizeSkillGuideText(error, 160)}）`);
    }
  }
  lines.push(
    `前置条件：${checklistSummary(arguments_.newPreconditions ?? arguments_.preconditions, "无")}`,
  );
  lines.push(
    `成功判据：${checklistSummary(arguments_.newSuccessCriteria ?? arguments_.successCriteria, "未设置")}`,
  );
  if (stepList.length > 0) {
    lines.push("步骤：", ...stepList.slice(0, 12).map(skillStepSummary));
    if (stepList.length > 12) lines.push(`另有 ${stepList.length - 12} 步`);
  }
  if (typeof implementation === "string") {
    lines.push(
      `实现源码：${name === "save_skill_draft" ? "不执行的技能指南" : `已提供，${implementation.length} 字符；正文不在摘要中展示`}`,
    );
  }
  const origins = arguments_.newConnectOrigins ?? arguments_.connect_origins;
  if (Array.isArray(origins)) {
    lines.push(
      `声明连接 Origin：${
        origins
          .filter((origin): origin is string => typeof origin === "string")
          .slice(0, 32)
          .join(", ") || "无"
      }`,
    );
  }
  return lines.join("\n");
}

function headerNames(arguments_: Record<string, unknown>): string[] {
  if (Array.isArray(arguments_.headerNames)) {
    return arguments_.headerNames
      .filter((name): name is string => typeof name === "string")
      .slice(0, 32);
  }
  const headers = arguments_.headers;
  return headers && typeof headers === "object" && !Array.isArray(headers)
    ? Object.keys(headers)
        .filter((name) => name.trim())
        .slice(0, 32)
    : [];
}

export function toolApprovalDetails(
  call: Pick<ToolCall, "name" | "arguments" | "approvalContext">,
  attachmentMetadata: ReadonlyMap<string, ApprovalAttachmentMetadata> = new Map(),
): string {
  const details: string[] = [];
  if (call.approvalContext?.kind === "server_shell") {
    details.push(
      `命令：${sanitizeSkillGuideText(call.approvalContext.commandPreview, 1_000) || "（服务端未提供预览）"}`,
      `工作目录：${safeUploadLabel(call.approvalContext.cwdPreview, "Agent Home")}`,
      `审查意见：${sanitizeSkillGuideText(call.approvalContext.reason, 400) || "服务端要求人工确认"}`,
      `审批有效期：${new Date(call.approvalContext.expiresAt).toLocaleString("zh-CN")}`,
    );
  } else if (call.approvalContext?.kind === "page_commit") {
    const commit = call.approvalContext;
    details.push(`操作：${sanitizeSkillGuideText(commit.action, 300)}`);
    details.push(`目标元素：${sanitizeSkillGuideText(commit.target, 160)}`);
    if (commit.formAction) {
      details.push(
        `提交地址：${commit.method ?? "GET"} ${sanitizeSkillGuideText(commit.formAction, 400)}`,
      );
    }
    if (commit.fields.length) {
      details.push(
        `表单内容：\n${commit.fields
          .map(
            (field) =>
              `  ${sanitizeSkillGuideText(field.name, 80)}：${sanitizeSkillGuideText(field.value, 120) || "（空）"}`,
          )
          .join("\n")}`,
      );
    }
    return details.join("\n");
  } else if (call.approvalContext?.kind === "click_at_target") {
    details.push(`命中目标：${sanitizeSkillGuideText(call.approvalContext.hit, 240)}`);
  }

  if (call.name === "upload_files") {
    details.push(uploadApprovalSummary(call.arguments, attachmentMetadata));
  } else if (call.name === "manage_agent_config") {
    const action = String(call.arguments.action ?? "");
    const scope = call.arguments.scope === "global" ? "全局配置" : "当前站点配置";
    if (action === "rollback") {
      details.push("操作：回滚上一次 Agent 配置修改");
    } else if (
      action === "set" &&
      call.arguments.changes &&
      typeof call.arguments.changes === "object" &&
      !Array.isArray(call.arguments.changes)
    ) {
      const entries = Object.entries(call.arguments.changes as Record<string, unknown>);
      details.push(`作用域：${scope}`);
      details.push(
        `计划变更（${entries.length} 项）：\n${entries
          .map(([key, value]) => `  ${key} → ${truncateText(JSON.stringify(value), 120)}`)
          .join("\n")}`,
      );
    }
    return details.join("\n");
  } else if (call.name === "download_file") {
    let target = String(call.arguments.url ?? "");
    try {
      target = new URL(target).host || target;
    } catch {
      target = safeUploadLabel(target, "未提供");
    }
    details.push(
      `下载目标：${safeUploadLabel(target, "未提供")}`,
      `请求头：${headerNames(call.arguments).join(", ") || "无"}`,
    );
  } else if (["save_skill_draft", "manage_skills"].includes(call.name)) {
    details.push(skillApprovalSummary(call.name, call.arguments));
  } else {
    details.push(JSON.stringify(call.arguments, null, 2));
  }
  return details.join("\n\n");
}

export function conversationAttachmentIds(messages: readonly CanonicalMessage[]): string[] {
  return [
    ...new Set(
      messages
        .filter(({ role }) => role === "user")
        .flatMap(({ artifactIds }) => artifactIds ?? []),
    ),
  ];
}

export function conversationAttachmentMetadata(
  conversationArtifactIds: readonly string[],
  artifacts: readonly ApprovalAttachmentMetadata[],
  requestedIds: readonly string[],
): ReadonlyMap<string, ApprovalAttachmentMetadata> {
  const conversationIds = new Set(conversationArtifactIds);
  const requested = new Set(requestedIds.filter((id) => conversationIds.has(id)));
  return new Map(
    artifacts.filter(({ id }) => requested.has(id)).map((artifact) => [artifact.id, artifact]),
  );
}
