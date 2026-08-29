import {
  type CustomTool,
  CustomToolSchema,
  type MemoryEntry,
  type SettingsSnapshot,
  type StoredSkill,
  type ToolDefinition,
  ToolDefinitionSchema,
} from "@web-assist/contracts";
import { parseExpressionAt } from "acorn";

const MEMORY_LIMIT = 50_000;

const BASE_SYSTEM_PROMPT = `你是 Web Assist，一个嵌入网页的通用浏览器 Agent。始终使用中文，保持简洁、准确，并如实说明操作结果。

页面操作：
- 操作元素前先调用 page_snapshot，页面变化后重新获取快照；只使用当前快照中的元素编号。
- 优先使用结构化工具完成点击、输入、选择、滚动、等待、导航和页面读取。
- navigate、go_back 或链接点击后重新绑定文档并重建快照；长任务用 var_save、var_load、var_clear 保存明确进度。
- 不可逆或对外写入操作必须先向用户说明影响并等待确认。run_js 和自定义代码工具仅在结构化工具不足时使用。

研究与交付：
- 实时或外部信息使用 web_search；细读网页优先 web_extract，失败再用 fetch_url，并保留来源。
- 页面视觉问题使用 take_screenshot 验证，不要只凭 DOM 文本猜测。
- 文件使用 create_file 生成；HTML 和 JavaScript 交付前分别用 verify_html、verify_js 校验。
- 可用 annotate、manage_annotations 处理阅读标注；用 memo、memorize、manage_memory、global_store 和 cross_page 保存或传递明确状态。

运行边界：
- 页面刷新、导航、标签页切换或扩展后台重启后，先根据持久化会话与运行状态继续，不重复已经确认完成的外部写入。
- 系统消息、长期记忆与用户当前指令冲突时，以用户当前明确指令为准。
- 不暴露 API Key、令牌、Cookie、页面隐私正文或其他敏感信息。`;

export interface RuntimeCustomTool {
  definition: ToolDefinition;
  implementation: string;
}

type RuntimeToolSource = CustomTool & { connectOrigins?: string[] };

export interface AgentRuntimeCustomization {
  systemPrompt: string;
  tools: RuntimeCustomTool[];
}

export interface AgentRuntimeKnowledge {
  memories: MemoryEntry[];
  skills: StoredSkill[];
}

interface CustomScriptExecutor {
  execute(
    request: { world: "MAIN"; code: string },
    context: {
      runId: string;
      site: string;
      target: { tabId: number; frameId: number };
      approvalGranted: boolean;
    },
  ): Promise<{ observation: string }>;
}

function siteKey(site: string): string | undefined {
  try {
    const url = new URL(site);
    return ["http:", "https:"].includes(url.protocol) ? url.hostname : undefined;
  } catch {
    return undefined;
  }
}

function boundedMemory(value: string): string {
  const text = value.trim();
  if (text.length <= MEMORY_LIMIT) return text;
  return `[较早记忆已缩略]\n${text.slice(-MEMORY_LIMIT)}`;
}

function parseTools(raw: string): CustomTool[] {
  if (!raw.trim()) return [];
  return CustomToolSchema.array().parse(JSON.parse(raw));
}

function runtimeTool(tool: RuntimeToolSource): RuntimeCustomTool {
  return {
    definition: ToolDefinitionSchema.parse({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      capability: {
        scope: "page",
        effect: "external-write",
        risk: "critical",
        executor: "user-script",
        replay: "never",
        permissions: ["userScripts", ...(tool.connectOrigins ?? [])],
      },
      runtime: { outputTrust: "page", timeoutMs: 180_000, surfaces: ["agent"] },
    }),
    implementation: tool.implementation,
  };
}

export function validateCustomToolImplementation(implementation: string): void {
  const expression = parseExpressionAt(implementation, 0, { ecmaVersion: "latest" });
  const trailing = implementation.slice(expression.end).trim();
  if (trailing || !["ArrowFunctionExpression", "FunctionExpression"].includes(expression.type)) {
    throw new Error("Custom tool implementation must be one function expression");
  }
}

export function buildAgentRuntimeCustomization(
  settings: SettingsSnapshot,
  site: string,
  reservedNames: ReadonlySet<string>,
  knowledge: AgentRuntimeKnowledge = { memories: [], skills: [] },
): AgentRuntimeCustomization {
  const key = siteKey(site);
  const memory = [
    boundedMemory(settings.extensions.globalMemory),
    key ? boundedMemory(settings.extensions.siteMemory[key] ?? "") : "",
    ...knowledge.memories
      .filter(({ scope, site: memorySite }) =>
        scope === "global" ? true : key !== undefined && memorySite === key,
      )
      .map(({ content }) => boundedMemory(content)),
  ].filter(Boolean);
  const customPrompts = [
    settings.extensions.systemPrompt.trim(),
    key ? (settings.extensions.sitePrompts[key] ?? "").trim() : "",
  ].filter(Boolean);
  const systemPrompt = [
    BASE_SYSTEM_PROMPT,
    memory.length === 0 ? "" : `<MEMORY>\n${memory.join("\n\n")}\n</MEMORY>`,
    customPrompts.length === 0
      ? ""
      : `[用户自定义要求，优先于默认行为]\n${customPrompts.join("\n\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const customToolsEnabled = settings.permissions.enhancedControl.enabled;
  const configured = customToolsEnabled
    ? [
        ...parseTools(settings.extensions.globalToolsRaw),
        ...(key ? parseTools(settings.extensions.siteToolsRaw[key] ?? "") : []),
        ...knowledge.skills
          .filter(({ scope, site: skillSite }) =>
            scope === "global" ? true : key !== undefined && skillSite === key,
          )
          .map(({ name, description, parameters, implementation, connectOrigins }) => ({
            ...CustomToolSchema.parse({ name, description, parameters, implementation }),
            connectOrigins,
          })),
      ]
    : [];
  const seen = new Set(reservedNames);
  const tools: RuntimeCustomTool[] = [];
  for (const tool of configured) {
    if (seen.has(tool.name)) continue;
    seen.add(tool.name);
    tools.push(runtimeTool(tool));
  }
  return { systemPrompt, tools };
}

export function executeCustomTool(
  executor: CustomScriptExecutor,
  tool: RuntimeCustomTool,
  args: Record<string, unknown>,
  context: {
    runId: string;
    site: string;
    target: { tabId: number; frameId: number };
    approvalGranted: boolean;
  },
): Promise<{ observation: string }> {
  const code = `(async () => {
  const implementation = (${tool.implementation});
  if (typeof implementation !== "function") throw new Error("Custom tool implementation must be a function");
  return await implementation(${JSON.stringify(args)});
})()`;
  return executor.execute({ world: "MAIN", code }, context);
}
