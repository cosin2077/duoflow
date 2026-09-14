import type { CanonicalToolCall, ToolOutputTrust } from "@web-assist/contracts";

const TOOL_SOURCE_LABELS: Record<ToolOutputTrust, string> = {
  "trusted-status": "",
  page: "页面",
  web: "网络",
  server: "服务端",
  "cross-tab": "跨标签页",
  "local-file": "本地文件",
  "generated-data": "模型生成",
};

function truncateText(value: unknown, limit: number): string {
  const text = String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

export function firstSentence(value: unknown, limit = 90): string {
  const text = String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  if (!text) return "";
  const first = text.match(/^[^。！？!?；;]+[。！？!?；;]?/u)?.[0] ?? text;
  return first.length > limit ? `${first.slice(0, limit)}…` : first;
}

export function toolOutputSourceLabel(outputTrust: ToolOutputTrust): string {
  return TOOL_SOURCE_LABELS[outputTrust];
}

export function toolSummary(call: CanonicalToolCall): string {
  const args = call.arguments;
  switch (call.name) {
    case "page_snapshot":
      return "获取页面快照";
    case "get_page_text":
      return "读取页面正文";
    case "get_element_text":
      return `读取元素 ${String(args.idx ?? "")} 的文本`;
    case "click_element":
      return `点击元素 ${String(args.idx ?? "")}`;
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
      return `向元素 ${String(args.idx ?? "")} 输入文本`;
    case "press_key":
      return `按下 ${String(args.key ?? "按键")}`;
    case "select_option":
      return `选择下拉项「${String(args.value ?? "").slice(0, 20)}」`;
    case "hover_element":
      return `悬停元素 ${String(args.idx ?? "")}`;
    case "scroll":
      return `滚动页面（${String(args.direction ?? "down")}）`;
    case "wait":
      return `等待 ${String(args.ms ?? "0")}ms`;
    case "navigate":
      return `跳转 ${String(args.url ?? "").slice(0, 40)}`;
    case "go_back":
      return "返回上一页";
    case "annotate":
      return `标注「${String(args.text ?? "").slice(0, 20)}」`;
    case "manage_annotations":
      return `管理标注（${String(args.action ?? "")}）`;
    case "web_search":
      return `搜索「${String(args.query ?? "").slice(0, 20)}」`;
    case "web_extract":
      return `提取正文 ${String(args.url ?? "")
        .replace(/^https?:\/\//u, "")
        .slice(0, 30)}`;
    case "fetch_url":
      return `抓取 ${String(args.url ?? "")
        .replace(/^https?:\/\//u, "")
        .slice(0, 30)}`;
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
    case "save_skill":
      return `固化 skill「${String(args.name ?? "")}」`;
    case "manage_skills":
      return `管理 skill（${String(args.action ?? "")}）`;
    case "spawn_sub_agent":
      return "启动子代理调研";
    default:
      return call.name;
  }
}
