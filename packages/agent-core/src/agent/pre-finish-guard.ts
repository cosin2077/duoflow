import type { AgentStatusProjectionInput } from "./agent-status";

export const BROWSER_INTERACTION_TOOLS = new Set([
  "page_snapshot",
  "click_element",
  "click_at",
  "input_text",
  "select_option",
  "check_element",
  "scroll",
  "press_key",
  "hover_element",
  "drag_element",
  "page_batch_actions",
  "navigate",
  "go_back",
  "go_forward",
  "browser_tab_open",
  "switch_tab",
  "get_page_text",
  "get_page_html",
  "resolve_text",
  "run_js",
]);

export const BROWSER_MUTATION_TOOLS = new Set([
  "click_element",
  "click_at",
  "input_text",
  "select_option",
  "check_element",
  "press_key",
  "drag_element",
  "page_batch_actions",
]);

export interface EnvironmentBlockSignal {
  kind: "captcha" | "waf_access_denied" | "geo_restricted" | "site_error";
  host?: string;
  reason: string;
}

export interface MutationCausalIssue {
  toolName: string;
  validationErrors: string[];
  failedRequests: string[];
}

export interface PreFinishAuditInput {
  userInstruction: string;
  assistantDraft: string;
  browserInteractionCalls: number;
  browserMutationCalls: number;
  lastMutationIssue?: MutationCausalIssue | undefined;
  statusInput?: AgentStatusProjectionInput | undefined;
}

export interface PreFinishAuditResult {
  reason: "json_format" | "mutation_causal_error" | "open_notebook_todo" | "multi_constraint_audit";
  controlMessage: string;
}

const CAPTCHA_PATTERN =
  /\b(verify you are human|verify that you are human|are you a robot|human verification|press\s*&\s*hold|press and hold|cloudflare|turnstile|recaptcha|hcaptcha|perimeterx|datadome|captcha|bot detection|unusual traffic)\b|人机验证|请完成验证|安全验证/iu;

const WAF_ACCESS_DENIED_PATTERN =
  /\b(access denied|error 1020|error 1015|403 forbidden|request blocked|you have been blocked|sorry, you have been blocked|reference #\d|incident id|automated access|edgecast|akamai|imperva)\b|拒绝访问|访问被拒绝/iu;

const GEO_RESTRICTED_PATTERN =
  /\b(not available in your (country|region|area|location)|unavailable in your (country|region)|outside the united states|geo-?restricted|service is not available in your area|we are sorry, but this site is not available)\b|您所在的地区无法访问|仅限.*地区/iu;

const SITE_ERROR_PATTERN =
  /\b(502 bad gateway|503 service unavailable|504 gateway timeout|500 internal server error|this page isn['’]t working|site can['’]t be reached|application error: a client-side exception)\b/iu;

const BLOCKER_OR_HANDOFF_DRAFT_PATTERN =
  /\b(captcha|cloudflare|access denied|blocked|geo-?restrict|not available in your|login required|sign in|please log in|manual|human takeover|cannot access|unable to access|unreachable|403|503|rate limit)\b|人机验证|验证码|访问受限|地区限制|无法访问|被拦截|被封禁|请.*登录|人工接管|请确认/iu;

const JSON_REQUIRED_PATTERN =
  /\b(return (a |the )?(valid )?json|output (only )?(valid )?json|in json format|json object|return a list of objects with keys|respond with json)\b|返回\s*JSON|以\s*JSON\s*格式/iu;

const CONSTRAINT_SIGNAL_PATTERNS: readonly RegExp[] = [
  /\b(under|below|less than|at least|at most|minimum|maximum|max|min|between|more than|over|cheapest|lowest|highest|most expensive|most recent|latest|newest|oldest|earliest|top \d+|first \d+)\b|至少|不超过|低于|高于|最便宜|最低|最高|最新|最早/iu,
  /\b(sort(ed)? by|filter(ed)? by|order(ed)? by|ascending|descending|low to high|high to low)\b|排序|筛选|升序|降序/iu,
  /\b(near|within \d+|zip ?code|in [A-Z][a-z]+,\s*[A-Z]{2}|county|state of|nearby)\b|附近|邮编|以内/iu,
  /\b(\d+\s*stars?|rating|reviews?|hours? of playtime|good condition|in stock|free parking|pet|gym|washer|gluten[- ]free|part[- ]time|full[- ]time|all time|past hour|corporate)\b|星以上|评分|评论|条件/iu,
  /\b(check[- ]in|check[- ]out|nights?|adults?|children|before \d{4}|after \d{4}|in \d{4}|YYYY-MM-DD|tomorrow|next week)\b|入住|退房|日期|年份/iu,
  /\b(size|color|brand|model|category|breed|specialty|price|width|inches|seats|leather|miles)\b|尺码|颜色|品牌|类别|价格/iu,
];

function extractHostFromUrl(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return undefined;
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * High-precision detector for unmistakable WAF / CAPTCHA / geo-block / dead-site pages.
 * Requires low interactive node density (or explicit alert/title match) so normal pages
 * that merely mention "captcha" or "blocked" in an article never trigger false positives.
 */
export function detectEnvironmentBlockSignal(
  observation: string | undefined,
): EnvironmentBlockSignal | undefined {
  if (!observation?.startsWith("{")) return undefined;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(observation) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const snapshotObj =
    parsed.snapshot && typeof parsed.snapshot === "object" && !Array.isArray(parsed.snapshot)
      ? (parsed.snapshot as Record<string, unknown>)
      : parsed;
  const url = typeof snapshotObj.url === "string" ? snapshotObj.url : "";
  const host = extractHostFromUrl(url);
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return undefined;

  const title = typeof snapshotObj.title === "string" ? snapshotObj.title : "";
  const outline = typeof snapshotObj.outline === "string" ? snapshotObj.outline : "";
  const alerts = Array.isArray(snapshotObj.alerts)
    ? snapshotObj.alerts.filter((a): a is string => typeof a === "string").join(" ")
    : "";
  const nodesCount = Array.isArray(snapshotObj.nodes)
    ? snapshotObj.nodes.length
    : typeof snapshotObj.nodeCount === "number"
      ? snapshotObj.nodeCount
      : undefined;

  const headText = `${title}\n${alerts}\n${outline.slice(0, 1200)}`;
  const isSparsePage = nodesCount !== undefined ? nodesCount <= 14 : outline.length < 900;
  if (!isSparsePage) return undefined;

  if (CAPTCHA_PATTERN.test(headText)) {
    return {
      kind: "captcha",
      ...(host ? { host } : {}),
      reason: "检测到人机验证（CAPTCHA / 反爬挑战页）",
    };
  }
  if (WAF_ACCESS_DENIED_PATTERN.test(headText)) {
    return {
      kind: "waf_access_denied",
      ...(host ? { host } : {}),
      reason: "检测到站点访问拒绝（403 / WAF 拦截页）",
    };
  }
  if (GEO_RESTRICTED_PATTERN.test(headText)) {
    return {
      kind: "geo_restricted",
      ...(host ? { host } : {}),
      reason: "检测到地区访问限制（Geo-restriction）",
    };
  }
  if (outline.length < 600 && SITE_ERROR_PATTERN.test(headText)) {
    return {
      kind: "site_error",
      ...(host ? { host } : {}),
      reason: "检测到目标站点服务端报错或不可用页面",
    };
  }
  return undefined;
}

/**
 * Extracts explicit form validation errors or failed HTTP (>=400) calls from a browser
 * mutation tool's `causalDelta` observation.
 */
export function extractMutationCausalIssue(
  toolName: string,
  observation: string | undefined,
): MutationCausalIssue | undefined {
  if (!BROWSER_MUTATION_TOOLS.has(toolName) || !observation?.startsWith("{")) return undefined;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(observation) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const delta =
    parsed.causalDelta && typeof parsed.causalDelta === "object"
      ? (parsed.causalDelta as Record<string, unknown>)
      : undefined;
  if (!delta) return undefined;

  const validationErrors = Array.isArray(delta.validationErrors)
    ? delta.validationErrors
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .slice(0, 4)
    : [];

  const failedRequests: string[] = [];
  if (Array.isArray(delta.network)) {
    for (const item of delta.network) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      const status = typeof entry.status === "number" ? entry.status : undefined;
      const method = typeof entry.method === "string" ? entry.method.toUpperCase() : "";
      const isMutationMethod =
        method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
      if ((status !== undefined && status >= 400 && isMutationMethod) || entry.error) {
        const path = typeof entry.urlPath === "string" ? entry.urlPath : "";
        const preview = typeof entry.errorPreview === "string" ? ` (${entry.errorPreview})` : "";
        failedRequests.push(`${method || "HTTP"} ${path} -> ${status ?? entry.error}${preview}`);
      }
      if (failedRequests.length >= 3) break;
    }
  }

  if (validationErrors.length === 0 && failedRequests.length === 0) return undefined;
  return { toolName, validationErrors, failedRequests };
}

function containsValidJsonStructure(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/iu);
  const candidates = [trimmed];
  if (fenced?.[1]) candidates.unshift(fenced[1].trim());
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  const firstBracket = trimmed.indexOf("[");
  const lastBracket = trimmed.lastIndexOf("]");
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    candidates.push(trimmed.slice(firstBracket, lastBracket + 1));
  }
  for (const candidate of candidates) {
    if (!candidate.startsWith("{") && !candidate.startsWith("[")) continue;
    try {
      const value = JSON.parse(candidate);
      if (value !== null && typeof value === "object") return true;
    } catch {
      /* Try next candidate */
    }
  }
  return false;
}

export function countPromptConstraintSignals(userInstruction: string): number {
  let count = 0;
  for (const pattern of CONSTRAINT_SIGNAL_PATTERNS) {
    if (pattern.test(userInstruction)) count += 1;
  }
  return count;
}

/**
 * Deterministic, bounded (max 1x per run) pre-finish verification gate for multi-step
 * browser tasks. Never triggers on simple non-browser Q&A or explicit block/handoff replies.
 */
export function evaluatePreFinishAudit(
  input: PreFinishAuditInput,
): PreFinishAuditResult | undefined {
  if (input.browserInteractionCalls <= 0) return undefined;
  const draft = input.assistantDraft.trim();
  const userText = input.userInstruction.trim();

  // Check 1: User explicitly requested JSON output, but final reply contains no valid JSON.
  if (userText && JSON_REQUIRED_PATTERN.test(userText) && !containsValidJsonStructure(draft)) {
    return {
      reason: "json_format",
      controlMessage:
        '<duoflow_control source="pre-finish-audit" trust="runtime">用户指令明确要求返回结构化 JSON，但你刚才的草稿未包含有效 JSON 对象或数组。请立即按要求输出完整、合法的 JSON（如任务尚未完成，请先补齐操作再按 JSON 格式交付）。</duoflow_control>',
    };
  }

  // Respect explicit blocker/CAPTCHA/login-handoff replies — do not force retries on blocked sites.
  if (BLOCKER_OR_HANDOFF_DRAFT_PATTERN.test(draft)) {
    return undefined;
  }

  // Check 2: The last mutation tool reported unresolved validation errors or failed write HTTP calls.
  if (input.lastMutationIssue) {
    const details = [
      ...input.lastMutationIssue.validationErrors.map((e) => `表单校验错误: ${e}`),
      ...input.lastMutationIssue.failedRequests.map((r) => `失败请求: ${r}`),
    ].join("；");
    return {
      reason: "mutation_causal_error",
      controlMessage: `<duoflow_control source="pre-finish-audit" trust="runtime">最近一次页面写操作（${input.lastMutationIssue.toolName}）返回了未解决的异常信号（${details}）。请先核实当前页面实际状态：若提交/保存未生效请立即修复并重试确认，确认生效后再回复完成。</duoflow_control>`,
    };
  }

  // Check 3: Agent's own notebook still has open/pending constraints or todos.
  const notebook = input.statusInput?.notebook;
  const openTodos = (notebook?.todo ?? []).filter(
    (item) => item.status === "pending" || item.status === "in_progress",
  );
  if (openTodos.length > 0 && input.browserInteractionCalls >= 2) {
    const todoList = openTodos
      .slice(0, 4)
      .map((item) => item.text)
      .join("；");
    return {
      reason: "open_notebook_todo",
      controlMessage: `<duoflow_control source="pre-finish-audit" trust="runtime">你的任务记事本仍有未完成的待办约束（${todoList}）。请先核实这些条件是否已在页面上全部落实并生效；若已全部满足可直接确认交付，若有遗漏请立即补齐。</duoflow_control>`,
    };
  }

  // Check 4: High-complexity multi-constraint browser run without explicit verified status.
  const alreadyVerified = notebook?.verification === "verified";
  if (
    !alreadyVerified &&
    input.browserInteractionCalls >= 6 &&
    userText.length >= 24 &&
    countPromptConstraintSignals(userText) >= 3
  ) {
    return {
      reason: "multi_constraint_audit",
      controlMessage:
        '<duoflow_control source="pre-finish-audit" trust="runtime">交卷前快速自检（仅此 1 次）：请逐条对照用户原始指令中的全部约束（筛选维度、隐藏/二级筛选器、排序方式、时间范围、评分/数量阈值、地区/地点、以及写入/提交生效状态），核对当前页面实际可见结果是否 100% 满足。若全部已满足请直接给出最终答复；若漏掉任一条件请立即调用工具补齐后再交付。</duoflow_control>',
    };
  }

  return undefined;
}
