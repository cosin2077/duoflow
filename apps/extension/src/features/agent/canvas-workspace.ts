import type { CanonicalMessage, ToolDefinition } from "@duoflow/contracts";

const CANVAS_WORKSPACE_URL_PATTERNS: readonly RegExp[] = [
  // OnlyOffice Document Server & embedded OnlyOffice task editors
  /\/web-apps\/apps\/(?:spreadsheeteditor|documenteditor|presentationeditor|pdfeditor)\b/iu,
  /\bonlyoffice\b/iu,
  /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/task\/[^/?#]+/iu,
  // Google Workspace editors
  /^https?:\/\/docs\.google\.com\/(?:document|spreadsheets|presentation|drawings)\//iu,
  // Microsoft Office Web / OneDrive / SharePoint editors
  /^https?:\/\/[^/]*\.officeapps\.live\.com\//iu,
  /^https?:\/\/onedrive\.live\.com\/edit(?:\.aspx)?\b/iu,
  /^https?:\/\/[^/]*\.sharepoint\.com\/:(?:w|x|p):/iu,
  // Visual design & whiteboard canvas apps
  /^https?:\/\/(?:www\.)?figma\.com\/(?:file|design|board|slides)\//iu,
  /^https?:\/\/miro\.com\/app\/board\//iu,
  /^https?:\/\/(?:www\.)?excalidraw\.com(?:\/|$)/iu,
  /^https?:\/\/(?:www\.)?canva\.com\/design\//iu,
  /^https?:\/\/app\.diagrams\.net(?:\/|$)/iu,
  /^https?:\/\/lucid\.app\/lucidchart\//iu,
];

export const CANVAS_WORKSPACE_DIRECT_TOOL_NAMES = new Set([
  // High-efficiency CDP visual & batch interaction
  "cdp_batch_actions",
  "take_screenshot",
  "send_keys",
  "click_at",
  "hover_at",
  "drag_path",
  "scroll",
  "press_key",
  "input_text",
  "wait",
  // Multi-tab & navigation
  "navigate",
  "go_back",
  "switch_tab",
  "browser_tabs_list",
  "browser_tab_open",
  "browser_tab_update",
  "browser_tabs_close",
  // Lightweight DOM/file/search fallbacks
  "page_snapshot",
  "get_page_text",
  "click_element",
  "file_system",
  "web_search",
]);

export const CANVAS_WORKSPACE_RUNTIME_SYSTEM_NOTE = [
  "## Canvas / 在线文档编辑器工作模式",
  "当前页面属于画布或跨域文档编辑器（如 OnlyOffice、Office Web、Google Docs/Sheets/Slides、Figma 等），主体内容渲染在 Canvas 或跨域 iframe 中：",
  "- **禁止无效 DOM/抓包折腾**：不要浪费轮次调用 DOM 源码抓取、网络抓包、页面注入或 `page_batch_actions` 试图读取编辑器内部数据，直接通过视觉与真实 CDP 键鼠操作完成任务。",
  "- **单轮批处理 + 自动截图**：优先使用 `cdp_batch_actions` 将多步操作（`click` / `double_click` / `send_keys` / `drag` / `scroll` / `wait`）合并在**同一回合**执行，其默认在步骤末尾附带最新截图（`screenshot='viewport'`），切勿每点一次就额外消耗一轮单独 `take_screenshot`。",
  "- **局部高清放大（不破坏缩放）**：需要看清小字、手写/正字标记、斜体/粗体/下划线/灰字格式或密集单元格时，直接调用 `take_screenshot({ area: 'region', region: { x, y, width, height } })` 1:1 放大观察，**不要反复调整编辑器缩放百分比或来回拖滚动条**。",
  "- **复合键入与快捷键**：使用 `send_keys` 或 `cdp_batch_actions` 中的 `send_keys` 一次发送组合键或连续录入（如 `['Control+a', 'Backspace', '13', 'Enter']`、`['Control+g', 'Sheet1!C3', 'Enter']`、`['Control+f']`、`['Control+s']`，文本中的 `\\n` 自动回车、`\\t` 自动切格）。",
  "- **系统检查隐藏信息**：在电子表格和文档中主动留意底部工作表标签、左上角大纲折叠按钮（`1`/`2`、`+`）、隐藏行列、被悬浮图表/形状遮挡的区域（用 `drag` 移开图表），以及显示不全被截断的列宽或单元格（选中后看上方编辑栏）。",
  "- **保存并复核**：所有修改完成后务必按 `Control+s` 保存，并通过截图确认目标单元格/段落内容准确无误再结束回复。",
].join("\n");

export function isCanvasWorkspaceUrl(url: string | undefined): boolean {
  if (!url) return false;
  return CANVAS_WORKSPACE_URL_PATTERNS.some((pattern) => pattern.test(url));
}

export function hasCanvasWorkspaceSignal(messages: readonly CanonicalMessage[]): boolean {
  let inspected = 0;
  for (let i = messages.length - 1; i >= 0 && inspected < 12; i -= 1) {
    const message = messages[i];
    if (!message || message.role !== "tool") continue;
    inspected += 1;
    const text = message.content;
    if (
      text.includes("som_marks=0/0") &&
      text.includes("grid=") &&
      text.includes("coord_space=viewport")
    ) {
      return true;
    }
    if (
      text.includes("onlyoffice") ||
      text.includes("frameEditor") ||
      (text.includes("<iframe") && text.includes("cross-origin"))
    ) {
      return true;
    }
  }
  return false;
}

export function isCanvasWorkspaceActive(
  targetUrl: string | undefined,
  messages?: readonly CanonicalMessage[],
): boolean {
  if (isCanvasWorkspaceUrl(targetUrl)) return true;
  if (messages && hasCanvasWorkspaceSignal(messages)) return true;
  return false;
}

export const CANVAS_WORKSPACE_EXCLUDED_OPTIONAL_TOOLS = new Set([
  "add_element",
  "remove_element",
  "set_style",
  "inject_css",
  "create_ui",
  "run_js",
  "page_source_capture",
  "page_source_search",
  "page_source_read",
  "page_source_overlay_apply",
  "page_source_overlay_remove",
  "browser_capture_visible",
  "browser_tab_group",
]);

export function filterToolsForCanvasWorkspace(
  tools: readonly ToolDefinition[],
  alwaysKeepNames?: ReadonlySet<string>,
): ToolDefinition[] {
  return tools.filter(
    (tool) =>
      CANVAS_WORKSPACE_DIRECT_TOOL_NAMES.has(tool.name) ||
      (Boolean(alwaysKeepNames?.has(tool.name)) &&
        !CANVAS_WORKSPACE_EXCLUDED_OPTIONAL_TOOLS.has(tool.name)),
  );
}
