import type { ProviderProfile, ServiceSettings, SettingsSnapshot } from "@duoflow/contracts";
import { LOCALE_METADATA, type Translator } from "@duoflow/i18n";
import type { OptionsFocus } from "../../platform/messaging/background-handler";
import { COMPOSER_SLASH_COMMANDS } from "../chat/slash-commands";
import { parseAnySearchKeys } from "../search/anysearch";
import { searchEndpoint, searchKey } from "../search/config";
import { extensionVersion } from "./model";
import type { OptionsSearchItem, OptionsSummaryRow } from "./OptionsSettingsLayout";

export type SettingsCategoryId = "agent" | "model" | "extensions" | "services" | "integrations";

export type SettingsSectionId =
  | "status"
  | "provider"
  | "slash-commands"
  | "starter-templates"
  | "capabilities"
  | "extension-state"
  | "shortcuts"
  | "conversation-export"
  | "reflections"
  | "runtime"
  | "browser-control"
  | "page-source-control"
  | "page-extensions"
  | "trajectory"
  | "extensions"
  | "services"
  | "native-services"
  | "local-backup"
  | "about";

export interface SettingsSectionMeta {
  category: SettingsCategoryId;
  advanced: boolean;
}

/**
 * Single source of truth for the 19 Options settings sections, their parent category, and whether
 * the entire section lives behind the "Show advanced options" toggle.
 */
export const SETTINGS_SECTION_META: Record<SettingsSectionId, SettingsSectionMeta> = {
  status: { category: "services", advanced: true },
  provider: { category: "model", advanced: false },
  "slash-commands": { category: "extensions", advanced: false },
  "starter-templates": { category: "extensions", advanced: false },
  capabilities: { category: "agent", advanced: false },
  "extension-state": { category: "services", advanced: false },
  shortcuts: { category: "services", advanced: false },
  "conversation-export": { category: "services", advanced: true },
  reflections: { category: "services", advanced: true },
  runtime: { category: "services", advanced: true },
  "browser-control": { category: "agent", advanced: true },
  "page-source-control": { category: "extensions", advanced: true },
  "page-extensions": { category: "extensions", advanced: true },
  trajectory: { category: "services", advanced: true },
  extensions: { category: "extensions", advanced: true },
  services: { category: "integrations", advanced: false },
  "native-services": { category: "integrations", advanced: false },
  "local-backup": { category: "services", advanced: false },
  about: { category: "services", advanced: true },
};

export function getSettingsSectionMeta(sectionId: string): SettingsSectionMeta | undefined {
  return Object.hasOwn(SETTINGS_SECTION_META, sectionId)
    ? SETTINGS_SECTION_META[sectionId as SettingsSectionId]
    : undefined;
}

export function getSettingsSectionCategory(sectionId: string): SettingsCategoryId {
  return getSettingsSectionMeta(sectionId)?.category ?? "services";
}

export function isAdvancedSettingsSection(sectionId: string): boolean {
  return getSettingsSectionMeta(sectionId)?.advanced ?? false;
}

export function countStaticAdvancedSections(category: string): number {
  let count = 0;
  for (const meta of Object.values(SETTINGS_SECTION_META)) {
    if (meta.advanced && meta.category === category) count += 1;
  }
  return count;
}

export function resolveSettingsCategory(
  category: string | undefined,
  surface: "sidepanel" | "options",
): SettingsCategoryId {
  if (
    category === "model" ||
    category === "agent" ||
    category === "extensions" ||
    category === "integrations"
  ) {
    return category;
  }
  if (category !== undefined) return "services";
  return surface === "sidepanel" ? "model" : "agent";
}

export interface OptionsFocusTarget {
  initialCategory: string;
  initialSection?: SettingsSectionId;
  initialExtensionSection?: "tools" | "memory";
  initialTrajectoryManagerOpen?: boolean;
  initialElementId?: string;
  initialShowAdvanced?: boolean;
}

const OPTIONS_FOCUS_MAP: Partial<Record<OptionsFocus, OptionsFocusTarget>> = {
  model: { initialCategory: "model", initialSection: "provider" },
  search: {
    initialCategory: "model",
    initialSection: "provider",
    initialElementId: "wa-provider-search-settings",
    initialShowAdvanced: true,
  },
  agent: { initialCategory: "agent", initialSection: "capabilities" },
  live: {
    initialCategory: "agent",
    initialSection: "capabilities",
    initialElementId: "wa-duplex-vision-config",
    initialShowAdvanced: true,
  },
  commands: { initialCategory: "extensions", initialSection: "slash-commands" },
  "starter-templates": { initialCategory: "extensions", initialSection: "starter-templates" },
  general: { initialCategory: "services", initialSection: "extension-state" },
  "page-source": { initialCategory: "extensions", initialSection: "page-source-control" },
  trajectory: {
    initialCategory: "interaction",
    initialSection: "trajectory",
    initialTrajectoryManagerOpen: true,
  },
  "custom-tools": { initialCategory: "extensions", initialExtensionSection: "tools" },
  memory: {
    initialCategory: "extensions",
    initialSection: "extensions",
    initialExtensionSection: "memory",
    initialElementId: "wa-cognitive-memory-toggle",
    initialShowAdvanced: true,
  },
};

export function resolveOptionsFocus(
  focus: string | null | undefined,
): OptionsFocusTarget | undefined {
  if (!focus || !Object.hasOwn(OPTIONS_FOCUS_MAP, focus)) return undefined;
  return OPTIONS_FOCUS_MAP[focus as OptionsFocus];
}

export function formatProtocolLabel(kind: ProviderProfile["kind"], t: Translator): string {
  switch (kind) {
    case "anthropic":
      return "Anthropic";
    case "gemini":
      return "Gemini";
    case "openai-responses":
      return t("settings.protocol.openaiResponses");
    default:
      return t("settings.protocol.openaiCompatible");
  }
}

export function summarizeWebSearch(
  search: ServiceSettings["search"],
  t: Translator,
  options?: { includeConfiguredSuffix?: boolean },
): { text: string; configured: boolean } {
  const configuredSuffix = options?.includeConfiguredSuffix
    ? ` · ${t("settings.status.configured")}`
    : "";
  if (search.provider === "anysearch") {
    const count = parseAnySearchKeys(searchKey(search)).keys.length;
    return count > 0
      ? { text: `AnySearch · ${count} Key`, configured: true }
      : { text: t("settings.summaryUnconfigured"), configured: false };
  }
  if (search.provider === "searxng") {
    return searchEndpoint(search).trim()
      ? { text: `SearXNG${configuredSuffix}`, configured: true }
      : { text: t("settings.summaryUnconfigured"), configured: false };
  }
  if (searchKey(search).trim()) {
    const name =
      search.provider === "deepseek"
        ? "DeepSeek"
        : search.provider === "tavily"
          ? "Tavily"
          : "Brave";
    return { text: `${name}${configuredSuffix}`, configured: true };
  }
  return { text: t("settings.summaryUnconfigured"), configured: false };
}

export function buildOptionsSearchItems({
  t,
  isZh,
  jumpToSection,
  openCompanion,
  openServer,
}: {
  t: Translator;
  isZh: boolean;
  jumpToSection(
    category: SettingsCategoryId,
    sectionId: SettingsSectionId,
    focusSelector?: string,
  ): void;
  openCompanion(): void;
  openServer?(): void;
}): OptionsSearchItem[] {
  const integrationsLabel = isZh ? "服务与集成" : "Integrations";
  return [
    {
      id: "model",
      label: t("settings.cat.model"),
      categoryLabel: t("settings.cat.model"),
      keywords: [
        "model",
        "api",
        "key",
        "provider",
        "openai",
        "anthropic",
        "claude",
        "gemini",
        "deepseek",
        "openrouter",
        "ollama",
        "baseurl",
        "base url",
        "endpoint",
        "proxy",
        "relay",
        "max tokens",
        "max_tokens",
        "output",
        "preset",
        "protocol",
        "模型",
        "密钥",
        "预设",
        "端点",
        "代理",
        "中转",
        "输出上限",
        "接口",
        "协议",
      ],
      onSelect: () => jumpToSection("model", "provider"),
    },
    {
      id: "max-tokens",
      label: isZh ? "Max Tokens（最大输出上限）" : "Max Tokens (output limit)",
      categoryLabel: t("settings.cat.model"),
      keywords: [
        "max tokens",
        "max_tokens",
        "max_completion_tokens",
        "output",
        "limit",
        "token",
        "输出上限",
        "最大输出",
        "推理参数",
      ],
      onSelect: () => jumpToSection("model", "provider", "#wa-output-limit"),
    },
    {
      id: "web-search",
      label: isZh ? "联网搜索源" : "Web search provider",
      categoryLabel: t("settings.cat.model"),
      keywords: [
        "search",
        "web search",
        "deepseek",
        "tavily",
        "brave",
        "serper",
        "anysearch",
        "searxng",
        "搜索",
        "联网",
        "搜索引擎",
        "搜索源",
        "搜索密钥",
      ],
      onSelect: () => jumpToSection("model", "provider"),
    },
    {
      id: "starter-templates",
      label: isZh ? "快速开始模板" : "Quick start templates",
      categoryLabel: t("settings.cat.extensions"),
      keywords: ["starter", "template", "quick start", "快速开始", "模板", "开场白"],
      onSelect: () => jumpToSection("extensions", "starter-templates"),
    },
    {
      id: "safety",
      label: isZh ? "执行模式与完全权限" : "Execution mode & full access",
      categoryLabel: t("settings.cat.agent"),
      keywords: [
        "execution",
        "mode",
        "permission",
        "safety",
        "approval",
        "guarded",
        "autonomous",
        "read only",
        "full access",
        "权限",
        "安全",
        "确认",
        "按需确认",
        "只读",
        "自动执行",
        "完全权限",
      ],
      onSelect: () => jumpToSection("agent", "capabilities"),
    },
    {
      id: "capabilities-matrix",
      label: isZh
        ? "工具权限矩阵（DOM / run_js / 自动续跑 / 操作指针）"
        : "Tool matrix (DOM / run_js / Auto Steering / Pointer)",
      categoryLabel: t("settings.cat.agent"),
      keywords: [
        "dom",
        "run_js",
        "userscript",
        "auto steering",
        "resume",
        "cross tab",
        "pointer",
        "cursor",
        "pace",
        "usage",
        "token",
        "lesson",
        "自动续跑",
        "操作指针",
        "演示速度",
        "用量",
        "跨标签",
        "修改页面",
        "失败总结",
      ],
      onSelect: () => jumpToSection("agent", "capabilities"),
    },
    {
      id: "browser-control",
      label: isZh ? "浏览器控制（标签页与调试器）" : "Browser control (tabs & debugger)",
      categoryLabel: t("settings.cat.agent"),
      keywords: ["browser", "debugger", "tab", "window", "浏览器控制", "调试器", "标签页管理"],
      onSelect: () => jumpToSection("agent", "browser-control"),
    },
    {
      id: "page-source",
      label: isZh ? "页面源码与 CSS 覆盖" : "Page source & CSS overlay",
      categoryLabel: t("settings.cat.extensions"),
      keywords: ["page source", "source", "html", "css", "overlay", "页面源码", "源码", "样式覆盖"],
      onSelect: () => jumpToSection("extensions", "page-source-control"),
    },
    {
      id: "page-extensions",
      label: isZh ? "页面扩展与用户脚本" : "Page extensions & user scripts",
      categoryLabel: t("settings.cat.extensions"),
      keywords: [
        "page extension",
        "userscript",
        "chrome",
        "native",
        "页面扩展",
        "用户脚本",
        "原生授权",
      ],
      onSelect: () => jumpToSection("extensions", "page-extensions"),
    },
    {
      id: "slash-commands",
      label: isZh ? "内置 Slash 斜杠指令" : "Built-in Slash commands",
      categoryLabel: t("settings.cat.extensions"),
      keywords: ["slash", "command", "research", "斜杠", "指令", "命令"],
      onSelect: () => jumpToSection("extensions", "slash-commands"),
    },
    {
      id: "custom-extensions",
      label: isZh ? "自定义工具、技能、提示词与记忆" : "Custom tools, skills, prompts & memory",
      categoryLabel: t("settings.cat.extensions"),
      keywords: [
        "tool",
        "custom tool",
        "mcp",
        "plugin",
        "extension",
        "skill",
        "prompt",
        "system prompt",
        "memory",
        "script",
        "hook",
        "lifecycle",
        "automation",
        "工具",
        "自定义工具",
        "技能",
        "提示词",
        "系统提示词",
        "记忆",
        "脚本",
        "钩子",
        "生命周期",
        "自动化",
      ],
      onSelect: () => jumpToSection("extensions", "extensions"),
    },
    {
      id: "language-theme",
      label: isZh ? "界面语言与外观主题" : "Interface language & theme",
      categoryLabel: t("settings.cat.services"),
      keywords: [
        "language",
        "locale",
        "i18n",
        "english",
        "theme",
        "dark",
        "light",
        "appearance",
        "中文",
        "英文",
        "语言",
        "主题",
        "深色",
        "暗色",
        "浅色",
        "外观",
      ],
      onSelect: () => jumpToSection("services", "extension-state"),
    },
    {
      id: "notifications",
      label: isZh ? "桌面通知与提示音" : "Desktop notifications & sound",
      categoryLabel: t("settings.cat.services"),
      keywords: [
        "notification",
        "desktop",
        "alert",
        "sound",
        "audio",
        "chime",
        "test",
        "通知",
        "提醒",
        "桌面通知",
        "提示音",
        "声音",
      ],
      onSelect: () => jumpToSection("services", "extension-state"),
    },
    {
      id: "auto-tab-group",
      label: t("settings.general.autoTabGroup"),
      categoryLabel: t("settings.cat.services"),
      keywords: [
        "tab group",
        "auto tab group",
        "group",
        "tab",
        "标签页",
        "标签页组",
        "自动分组",
        "紫色分组",
        "分组",
      ],
      onSelect: () => jumpToSection("services", "extension-state"),
    },
    {
      id: "fab-and-enable",
      label: isZh
        ? "扩展开关、悬浮按钮、划词面板与默认附带当前页"
        : "Extension toggle, page button, selection toolbar & attach page",
      categoryLabel: t("settings.cat.services"),
      keywords: [
        "enable",
        "pause",
        "fab",
        "floating",
        "status button",
        "selection",
        "selection toolbar",
        "attach page",
        "启用",
        "暂停",
        "悬浮按钮",
        "状态按钮",
        "划词",
        "划词操作面板",
        "选区",
        "附带当前页",
      ],
      onSelect: () => jumpToSection("services", "extension-state"),
    },
    {
      id: "page-network-hook",
      label: isZh ? "捕获页面接口正文（Hook fetch / XHR）" : "Capture page fetch / XHR bodies",
      categoryLabel: t("settings.cat.services"),
      keywords: [
        "fetch",
        "xhr",
        "hook",
        "network",
        "network_log",
        "body",
        "main world",
        "捕获",
        "接口正文",
        "网络钩子",
        "劫持",
      ],
      onSelect: () => jumpToSection("services", "extension-state"),
    },
    {
      id: "excluded-sites",
      label: isZh
        ? "敏感网站排除名单（不注入页面脚本）"
        : "Excluded sites (no page script injection)",
      categoryLabel: t("settings.cat.services"),
      keywords: [
        "excluded",
        "exclude",
        "excluded sites",
        "site",
        "domain",
        "blocklist",
        "blacklist",
        "whitelist",
        "sensitive",
        "injection",
        "排除站点",
        "排除名单",
        "敏感网站",
        "排除域名",
        "黑名单",
        "白名单",
        "不注入",
      ],
      onSelect: () => jumpToSection("services", "extension-state"),
    },
    {
      id: "shortcuts",
      label: t("settings.general.editShortcuts"),
      categoryLabel: t("settings.cat.services"),
      keywords: [
        "shortcut",
        "hotkey",
        "keyboard",
        "highlight",
        "annotation",
        "capture",
        "快捷键",
        "标注",
        "高亮",
        "截图",
      ],
      onSelect: () => jumpToSection("services", "extension-state"),
    },
    {
      id: "chat-export",
      label: isZh ? "对话发送模式与导出格式" : "Chat send mode & export format",
      categoryLabel: t("settings.cat.services"),
      keywords: [
        "queue",
        "steer",
        "send",
        "export",
        "markdown",
        "json",
        "trace",
        "attachment",
        "发送",
        "排队",
        "插话",
        "导出",
        "会话导出",
        "附件",
      ],
      onSelect: () => jumpToSection("services", "conversation-export"),
    },
    {
      id: "reflection",
      label: isZh ? "反思记录" : "Reflection logs",
      categoryLabel: t("settings.cat.services"),
      keywords: ["reflection", "lesson", "log", "反思", "反思记录", "经验"],
      onSelect: () => jumpToSection("services", "reflections"),
    },
    {
      id: "runtime",
      label: isZh ? "定时任务" : "Scheduled tasks",
      categoryLabel: t("settings.cat.services"),
      keywords: ["schedule", "cron", "task", "runtime", "定时", "定时任务", "任务"],
      onSelect: () => jumpToSection("services", "runtime"),
    },
    {
      id: "trajectory",
      label: isZh ? "会话执行记录（执行轨迹）" : "Execution trajectory logs",
      categoryLabel: t("settings.cat.services"),
      keywords: [
        "trajectory",
        "trace",
        "record",
        "history",
        "retention",
        "storage",
        "json",
        "upload",
        "server",
        "training",
        "执行轨迹",
        "执行记录",
        "会话执行记录",
        "轨迹",
        "轨迹上传",
        "日志",
        "保留时间",
        "训练",
      ],
      onSelect: () => jumpToSection("services", "trajectory"),
    },
    {
      id: "backup",
      label: isZh ? "本地配置备份与恢复" : "Local backup & restore",
      categoryLabel: t("settings.cat.services"),
      keywords: [
        "backup",
        "local backup",
        "export",
        "import",
        "restore",
        "merge",
        "replace",
        "diagnostic",
        "passphrase",
        "data",
        "备份",
        "本地备份",
        "配置迁移",
        "导出",
        "导入",
        "恢复",
        "合并",
        "覆盖",
        "诊断",
      ],
      onSelect: () => jumpToSection("services", "local-backup"),
    },
    {
      id: "about",
      label: isZh ? "关于与版本信息" : "About & version",
      categoryLabel: t("settings.cat.services"),
      keywords: ["about", "version", "build", "commit", "关于", "版本", "版本号"],
      onSelect: () => jumpToSection("services", "about"),
    },
    {
      id: "github-sync",
      label: isZh ? "GitHub 加密跨端同步" : "GitHub Encrypted Sync",
      categoryLabel: integrationsLabel,
      keywords: [
        "github",
        "gist",
        "oauth",
        "device",
        "sync",
        "e2ee",
        "passphrase",
        "跨端同步",
        "加密同步",
        "一键连接",
        "同步口令",
      ],
      onSelect: () => jumpToSection("integrations", "services"),
    },
    {
      id: "server",
      label: isZh ? "DuoFlow Server（自部署云端服务）" : "DuoFlow Server (Self-hosted)",
      categoryLabel: integrationsLabel,
      keywords: [
        "server",
        "http",
        "url",
        "token",
        "auth",
        "bearer",
        "basic",
        "vps",
        "duoflow-server",
        "服务",
        "本地服务",
        "自部署服务",
        "服务器",
        "地址",
        "令牌",
        "鉴权",
      ],
      onSelect: () => {
        openServer?.();
        jumpToSection("integrations", "services");
      },
    },
    {
      id: "cloud-sync",
      label: isZh ? "云端加密配置同步与快照管理" : "Cloud config sync & backups",
      categoryLabel: integrationsLabel,
      keywords: [
        "cloud",
        "sync",
        "config sync",
        "snapshot",
        "backup",
        "prune",
        "delete",
        "restore",
        "云端",
        "云端同步",
        "云端备份",
        "加密同步",
        "快照",
        "清理旧备份",
        "管理备份",
        "一键上传",
        "一键还原",
      ],
      onSelect: () => {
        openServer?.();
        jumpToSection("integrations", "services");
      },
    },
    {
      id: "server-trajectory-upload",
      label: isZh
        ? "自动上传运行轨迹（JSON）到 Server"
        : "Auto-upload runtime trajectories (JSON) to Server",
      categoryLabel: integrationsLabel,
      keywords: [
        "trajectory",
        "trace",
        "json",
        "upload",
        "server",
        "training",
        "eval",
        "轨迹",
        "运行轨迹",
        "上传轨迹",
        "服务端轨迹",
        "训练",
      ],
      onSelect: () => {
        openServer?.();
        jumpToSection("integrations", "services");
      },
    },
    {
      id: "archive-v5",
      label: isZh ? "会话全量自动归档" : "Session auto-archive",
      categoryLabel: integrationsLabel,
      keywords: ["archive", "auto backup", "v5", "归档", "自动归档", "会话备份", "全量归档"],
      onSelect: () => {
        openServer?.();
        jumpToSection("integrations", "services");
      },
    },
    {
      id: "remote-control",
      label: isZh ? "远程控制（Remote Control）" : "Remote Control",
      categoryLabel: integrationsLabel,
      keywords: ["remote", "remote control", "client", "device", "远程", "远程控制", "设备名称"],
      onSelect: () => {
        openServer?.();
        jumpToSection("integrations", "services");
      },
    },
    {
      id: "shared-store",
      label: isZh ? "共享资料库（Shared Store）" : "Shared Store",
      categoryLabel: t("settings.cat.services"),
      keywords: ["shared", "shared store", "knowledge", "file", "共享", "共享资料", "资料库"],
      onSelect: () => jumpToSection("services", "local-backup"),
    },
    {
      id: "native-companion",
      label: isZh ? "Native Companion 本机宿主" : "Native Companion host",
      categoryLabel: integrationsLabel,
      keywords: [
        "companion",
        "native",
        "native messaging",
        "com.duoflow.companion",
        "host",
        "tts",
        "local",
        "伴侣",
        "本机宿主",
        "本地能力",
      ],
      onSelect: () => {
        openCompanion();
        jumpToSection("integrations", "native-services");
      },
    },
  ];
}

export function buildOptionsSummary({
  settings,
  profile,
  t,
  executionModeLabel,
  navigateToCategory,
  jumpToSection,
}: {
  settings: SettingsSnapshot;
  profile: ProviderProfile | undefined;
  t: Translator;
  executionModeLabel: string;
  navigateToCategory(category: SettingsCategoryId): void;
  jumpToSection(
    category: SettingsCategoryId,
    sectionId: SettingsSectionId,
    focusSelector?: string,
  ): void;
}): OptionsSummaryRow[] {
  const protocolLabel = profile ? formatProtocolLabel(profile.kind, t) : undefined;
  const searchSummary = summarizeWebSearch(settings.services.search, t);
  const localeSummary =
    settings.agent.uiLocale === "system"
      ? t("settings.language.system")
      : LOCALE_METADATA[settings.agent.uiLocale].nativeLabel;
  return [
    {
      label: t("settings.summaryStatus"),
      value: settings.agent.extensionEnabled
        ? t("settings.summaryRunning")
        : t("settings.summaryPaused"),
      tone: settings.agent.extensionEnabled ? "success" : "warning",
      onClick: () => navigateToCategory("services"),
    },
    {
      label: t("settings.summaryMode"),
      value: executionModeLabel,
      tone: "accent",
      onClick: () => navigateToCategory("agent"),
    },
    {
      label: t("settings.summaryModel"),
      value: profile?.model ?? t("settings.summaryUnconfigured"),
      mono: true,
      tone: profile?.model ? "neutral" : "warning",
      ...(profile?.model ? { title: profile.model } : {}),
      onClick: () => navigateToCategory("model"),
    },
    ...(protocolLabel
      ? [
          {
            label: t("settings.summaryProtocol"),
            value: protocolLabel,
            onClick: () => navigateToCategory("model"),
          },
        ]
      : []),
    {
      label: t("settings.summarySearch"),
      value: searchSummary.text,
      tone: searchSummary.configured ? "neutral" : "muted",
      onClick: () => navigateToCategory("model"),
    },
    {
      label: t("settings.summaryLanguage"),
      value: localeSummary,
      onClick: () => jumpToSection("services", "extension-state"),
    },
    {
      label: t("settings.summaryCommands"),
      value: t("settings.summaryCount", { count: COMPOSER_SLASH_COMMANDS.length }),
      mono: true,
      onClick: () => navigateToCategory("extensions"),
    },
    {
      label: t("settings.summaryVersion"),
      value: `v${extensionVersion()}`,
      mono: true,
      tone: "muted",
      onClick: () => navigateToCategory("services"),
    },
  ];
}
