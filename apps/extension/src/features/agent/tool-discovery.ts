import { domainError, type ToolDefinition, toolDefinitionDigest } from "@duoflow/contracts";
import { z } from "zod";
import type { DuoFlowDatabase } from "../../platform/storage/database";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

const SearchSchema = z
  .object({
    query: z.string().trim().min(1).max(500),
    limit: z.number().int().min(1).max(20).default(8),
  })
  .strict();
const CallSchema = z
  .object({ name: z.string().min(1).max(100), arguments: z.record(z.string(), z.unknown()) })
  .strict();
const DiscoverySchema = z.object({
  binding: z.string(),
  definitions: z.record(z.string(), z.string()),
});
const capability = {
  scope: "local",
  effect: "read",
  risk: "low",
  executor: "background",
  replay: "safe",
  permissions: [],
} as const;

const PROXY_TOOL_NAMES = ["search_tools", "call_tool"];
export function toolDiscoveryKey(scopeId: string): string {
  return `tool-discovery:${scopeId}`;
}
// CJK 没有空格分词，「翻译网页」整串不会作为连续子串出现在英文 name/description 里；
// 只按空白切分再要求 every() 命中，中文查询必然被过滤成空列表。
const CJK_RUN = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]+/gu;
const LATIN_RUN = /[a-z0-9_]+/gu;

type QueryPlan = {
  /** 拉丁词之间是 AND 语义：多词查询必须全部命中，改松动会让无关工具涌进来。 */
  words: string[];
  /** 每个 CJK 连续片段一组双字 n-gram；组内任一命中即可，组间仍必须逐个命中。 */
  groups: string[][];
  /** 查询含 CJK 说明是自然语言输入，无命中时必须兜底；纯拉丁词查询按工具名精确检索，仍可返回空。 */
  cjk: boolean;
};

type MatchAttempt = {
  /** 本层要满足的 CJK n-gram 分组；空数组表示只按拉丁词匹配。 */
  groups: string[][];
  /** 本层已经放宽（命中为空时用来告诉模型这是兜底列表，而不是相关结果）。 */
  relaxed: boolean;
};

// 中文用户用空格分开的两个词仍是 AND 语义（「翻译 网页」不该列出所有翻译工具或所有网页工具），
// 所以按片段分组：组间 every、组内 some。单个片段内改用 n-gram 只解决「整句连续子串」这一条死路。
function cjkGrams(run: string, size: number): string[] {
  if (run.length <= size) return [run];
  const grams = new Set<string>();
  for (let start = 0; start + size <= run.length; start += 1) {
    grams.add(run.slice(start, start + size));
  }
  return [...grams];
}

function buildQueryPlan(query: string): QueryPlan {
  const normalized = query.toLocaleLowerCase();
  const runs = normalized.match(CJK_RUN) ?? [];
  return {
    words: [...new Set(normalized.match(LATIN_RUN) ?? [])],
    groups: runs.map((run) => cjkGrams(run, 2)),
    cjk: runs.length > 0,
  };
}

const LATIN_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "to",
  "of",
  "in",
  "on",
  "for",
  "with",
  "by",
  "and",
  "or",
  "is",
  "at",
  "from",
  "as",
  "into",
  "via",
  "using",
  "use",
  "run",
  "get",
  "set",
]);

const BILINGUAL_ALIASES: Record<string, readonly string[]> = {
  javascript: ["js", "script", "脚本"],
  js: ["javascript", "script", "脚本"],
  eval: ["js", "script", "脚本"],
  evaluate: ["js", "script", "脚本"],
  execute: ["call_script", "run_js", "执行", "脚本"],
  script: ["脚本", "js", "callable", "lifecycle"],
  scripts: ["脚本", "js", "manage_scripts"],
  dom: ["element", "html", "元素", "页面"],
  extract: ["get", "read", "提取", "读取"],
  cookie: ["cookies", "manage_cookies"],
  cookies: ["cookie", "manage_cookies"],
  tab: ["tabs", "open_tab", "switch_tab", "标签页"],
  tabs: ["tab", "open_tab", "switch_tab", "标签页"],
  css: ["style", "inject_css", "样式"],
  style: ["css", "set_style", "样式"],
  network: ["http", "network_log", "page_replay_observed_get", "网络", "接口"],
  api: ["network_log", "page_replay_observed_get", "json", "接口", "分页"],
  json: ["network_log", "page_replay_observed_get", "api", "数据"],
  console: ["log", "console_logs", "控制台"],
  download: ["file", "download_file", "save_page", "下载", "保存"],
  save: [
    "save_page",
    "export",
    "html",
    "pdf",
    "markdown",
    "md",
    "txt",
    "保存",
    "导出",
    "归档",
    "离线",
  ],
  pdf: ["save_page", "read_pdf_attachment", "导出", "打印", "扫描件", "图表", "渲染"],
  skill: ["skills", "manage_skills", "run_skill_guide", "技能"],
  skills: ["skill", "manage_skills", "run_skill_guide", "技能"],
  memory: ["memorize", "manage_memory", "lookup_messages", "记忆", "历史原文"],
  storage: ["store", "global_store", "存储"],
  record: ["recording", "manage_skill_recording", "录制"],
  notify: ["notification", "notify_user", "通知"],
  clipboard: ["copy", "copy_text", "剪贴板"],
  batch: ["page_batch_actions", "form", "批量", "填表", "事务"],
  form: ["page_batch_actions", "input_text", "select_option", "表单", "填表"],
  guide: ["guide_overlay", "coach", "teach", "指路", "指引", "教学", "引导"],
  coach: ["guide_overlay", "guide", "teach", "指路", "教学"],
  teach: ["guide_overlay", "guide", "coach", "教学", "演示"],
  exclusive: ["request_page_control", "takeover", "独占", "接管", "交出页面", "干扰"],
  takeover: ["request_page_control", "exclusive", "独占", "接管", "干扰"],
};

function searchableText(definition: ToolDefinition): string {
  const splitName = definition.name.replaceAll("_", " ");
  return `${definition.name} ${splitName} ${definition.description}`.toLocaleLowerCase();
}

function expandedTerms(words: readonly string[]): string[] {
  const out = new Set<string>();
  for (const word of words) {
    if (!word || LATIN_STOPWORDS.has(word)) continue;
    out.add(word);
    for (const part of word.split("_")) {
      if (part.length >= 2 && !LATIN_STOPWORDS.has(part)) out.add(part);
    }
    const aliases = BILINGUAL_ALIASES[word];
    if (aliases) {
      for (const alias of aliases) out.add(alias);
    }
  }
  return [...out];
}

function matches(
  definition: ToolDefinition,
  words: readonly string[],
  groups: readonly (readonly string[])[],
): boolean {
  const text = searchableText(definition);
  return (
    words.every((word) => text.includes(word)) &&
    groups.every((group) => group.some((gram) => text.includes(gram)))
  );
}

function relevance(definition: ToolDefinition, terms: readonly string[]): number {
  const name = definition.name.toLocaleLowerCase();
  const description = definition.description.toLocaleLowerCase();
  let score = 0;
  for (const term of terms) {
    if (name === term) score += 10;
    else if (name.includes(term)) score += 3;
    else if (description.includes(term)) score += 1;
  }
  return score;
}

function matchAttempts(plan: QueryPlan): MatchAttempt[] {
  if (!plan.cjk) return [{ groups: [], relaxed: false }];
  return [
    { groups: plan.groups, relaxed: false },
    // 只保留拉丁词约束：中英混排时英文工具名往往写对、中文描述没命中也算放宽；
    // 纯中文查询没有拉丁词，这一层等于列出全部可用工具，所以它本身就记为放宽结果。
    { groups: [], relaxed: plan.words.length === 0 },
  ];
}

export class ToolDiscoveryService {
  constructor(
    private readonly database: DuoFlowDatabase,
    private readonly definitions: (context: ToolExecutionContext) => Promise<ToolDefinition[]>,
  ) {}

  private binding(context: ToolExecutionContext): { key: string; binding: string } {
    if (
      !context.parentRunId ||
      (context.surface ?? "agent") !== "agent" ||
      ["runtime", "subagent", "translation", "page-ui"].includes(context.source ?? "user")
    ) {
      throw domainError("PERMISSION_DENIED", "工具发现仅供主会话 Agent 使用");
    }
    if (!context.target?.documentId) {
      throw domainError("PERMISSION_DENIED", "当前对话未绑定网页文档，无法使用工具发现");
    }
    const scopeId = context.conversationId?.trim() || context.parentRunId;
    return {
      key: toolDiscoveryKey(scopeId),
      binding: JSON.stringify([
        context.site,
        context.target.tabId,
        context.target.frameId,
        context.target.documentId,
      ]),
    };
  }

  async search(input: unknown, context: ToolExecutionContext): Promise<Record<string, unknown>> {
    const args = SearchSchema.parse(input);
    const bound = this.binding(context);
    context.signal?.throwIfAborted();
    const plan = buildQueryPlan(args.query);
    const candidates = (await this.definitions(context)).filter(
      (definition) => !PROXY_TOOL_NAMES.includes(definition.name),
    );
    let matched: ToolDefinition[] = [];
    let relaxed = false;
    for (const attempt of matchAttempts(plan)) {
      matched = candidates.filter((definition) => matches(definition, plan.words, attempt.groups));
      if (matched.length > 0) {
        relaxed = attempt.relaxed;
        break;
      }
    }
    // If the query explicitly includes one or more exact tool names (e.g. "call_script execute js"),
    // always match those named tools directly rather than failing strict AND across extra words.
    if (matched.length === 0 && plan.words.length > 0) {
      const wordSet = new Set(plan.words);
      const exactNamed = candidates.filter((definition) =>
        wordSet.has(definition.name.toLocaleLowerCase()),
      );
      if (exactNamed.length > 0) {
        matched = exactNamed;
        relaxed = false;
      }
    }
    // For multi-word natural-language Latin queries (e.g. "execute javascript evaluate on page DOM"),
    // fall back to scored bilingual/token OR matching so Chinese descriptions remain discoverable.
    const expanded = expandedTerms(plan.words);
    if (matched.length === 0 && plan.words.length >= 2 && expanded.length > 0) {
      const scored = candidates.filter((definition) => {
        const text = searchableText(definition);
        return expanded.some((term) => text.includes(term));
      });
      if (scored.length > 0) {
        matched = scored;
        relaxed = false;
      }
    }
    if (matched.length === 0 && plan.cjk) {
      // 中文自然语言查询即使一个词都没命中也不能返回空列表：空列表让模型看不到任何工具名，
      // 之后的 call_tool 必然因无 grant 报 PERMISSION_DENIED，发现→调用链直接断裂。
      matched = candidates;
      relaxed = true;
    }
    const signals = [...new Set([...plan.words, ...expanded, ...plan.groups.flat()])];
    const definitions = [...matched]
      .sort(
        (left, right) =>
          Number(right.name === args.query) - Number(left.name === args.query) ||
          relevance(right, signals) - relevance(left, signals) ||
          left.name.localeCompare(right.name),
      )
      .slice(0, args.limit);
    const grants = Object.fromEntries(
      await Promise.all(
        (relaxed ? [] : definitions).map(async (definition) => [
          definition.name,
          await toolDefinitionDigest(definition),
        ]),
      ),
    );
    context.signal?.throwIfAborted();
    let alreadyDiscovered = false;
    await this.database.transaction("rw", this.database.globalState, async () => {
      const stored = DiscoverySchema.safeParse(
        (await this.database.globalState.get(bound.key))?.value,
      );
      const prior =
        stored.success && stored.data.binding === bound.binding ? stored.data.definitions : {};
      const grantEntries = Object.entries(grants);
      alreadyDiscovered =
        !relaxed &&
        grantEntries.length > 0 &&
        grantEntries.every(([name, digest]) => prior[name] === digest);
      await this.database.globalState.put({
        key: bound.key,
        value: { binding: bound.binding, definitions: { ...prior, ...grants } },
        updatedAt: Date.now(),
      });
      // Abort the transaction if cancellation arrived while the IndexedDB write was pending.
      context.signal?.throwIfAborted();
    });
    return {
      ok: true,
      tools: definitions.map(({ name, description, parameters }) =>
        relaxed ? { name, description } : { name, description, parameters },
      ),
      count: definitions.length,
      matched: !relaxed,
      ...(alreadyDiscovered ? { alreadyDiscovered: true } : {}),
      instruction: relaxed
        ? "没有工具命中当前用词，这里按名称列出候选工具，尚未授权调用；请用目标工具的准确名称再次搜索后再调用 call_tool。"
        : alreadyDiscovered
          ? "这些工具在当前会话和当前文档中已发现并授权，无需重复 search_tools；请直接调用 call_tool({ name, arguments }) 执行目标工具。"
          : "按完整参数定义调用 call_tool；审批、权限与取消规则仍按真实目标工具执行。",
    };
  }

  async resolve(
    input: unknown,
    context: ToolExecutionContext,
  ): Promise<{ name: string; arguments: Record<string, unknown> }> {
    const args = CallSchema.parse(input);
    const bound = this.binding(context);
    const stored = DiscoverySchema.safeParse(
      (await this.database.globalState.get(bound.key))?.value,
    );
    if (
      !stored.success ||
      stored.data.binding !== bound.binding ||
      !stored.data.definitions[args.name]
    )
      throw domainError(
        "PERMISSION_DENIED",
        "先在当前会话和当前文档中通过 search_tools 发现目标工具",
      );
    const definition = (await this.definitions(context)).find((item) => item.name === args.name);
    if (
      !definition ||
      ["call_tool", "search_tools"].includes(args.name) ||
      stored.data.definitions[args.name] !== (await toolDefinitionDigest(definition))
    )
      throw domainError("STALE_TOOL_DEFINITION", "发现后工具定义或权限已变化，请重新 search_tools");
    context.signal?.throwIfAborted();
    return args;
  }
}

export function registerToolDiscovery(
  registry: ToolRegistry,
  service?: ToolDiscoveryService,
): ToolRegistry {
  registry.register(
    defineTool(
      "search_tools",
      "搜索当前可用工具并读取完整定义；发现绑定当前会话和文档，下一步用 call_tool 调用。",
      objectParameters(
        {
          query: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 20, default: 8 },
        },
        ["query"],
      ),
      {
        ...capability,
        permissions: [],
        runtime: { outputTrust: "generated-data", timeoutMs: 30000, surfaces: ["agent"] },
      },
    ),
    async (call, context) => {
      if (!service) throw domainError("INVALID_CONFIGURATION", "工具发现服务不可用");
      return { observation: JSON.stringify(await service.search(call.arguments, context)) };
    },
  );
  return registry.register(
    defineTool(
      "call_tool",
      "调用当前会话和当前文档中已通过 search_tools 发现的工具；参数、权限、审批和恢复按实际目标工具执行。",
      objectParameters({ name: { type: "string" }, arguments: { type: "object" } }, [
        "name",
        "arguments",
      ]),
      {
        ...capability,
        permissions: [],
        runtime: { outputTrust: "generated-data", timeoutMs: 30000, surfaces: ["agent"] },
      },
    ),
    async () => {
      throw domainError(
        "PERMISSION_DENIED",
        "工具尚未通过当前会话和当前文档的发现与版本检查，请重新 search_tools",
      );
    },
  );
}
