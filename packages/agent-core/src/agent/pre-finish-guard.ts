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

export interface PageLoadingSignal {
  toolName: string;
  indicator: string;
}

export interface PreFinishAuditInput {
  userInstruction: string;
  assistantDraft: string;
  browserInteractionCalls: number;
  browserMutationCalls: number;
  lastMutationIssue?: MutationCausalIssue | undefined;
  lastPageLoadingSignal?: PageLoadingSignal | undefined;
  statusInput?: AgentStatusProjectionInput | undefined;
  excludedReasons?: ReadonlySet<PreFinishAuditResult["reason"]> | undefined;
}

export interface PreFinishAuditResult {
  reason:
    | "json_format"
    | "mutation_causal_error"
    | "pending_page_loading"
    | "open_notebook_todo"
    | "multi_constraint_audit";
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

const STANDALONE_LOADING_LINE_PATTERN =
  /^(?:loading(?:\s+(?:data|results?|more|page|content|reviews?|products?|listings?|items?|charts?|map|search|options?|filters?|details?|comments?|table|feed|prices?|availability|offers?|deals?))?|fetching(?:\s+(?:data|results?|more|listings?|products?|prices?|offers?|details?|availability))?|searching(?:\s+(?:for\s+[\w\s-]{1,24}|results?|listings?|products?))?|updating(?:\s+(?:results?|prices?|filters?|listings?|cart|page))?|refreshing(?:\s+(?:results?|data|page))?|applying\s+filters?|calculating(?:\s+(?:results?|prices?|shipping|totals?))?|please\s+wait(?:\s+(?:a\s+moment|while\s+[\w\s]{1,32}))?|one\s+moment(?:\s+please)?|working\s+on\s+it)(?:\s*(?:\.{1,3}|…))?$|^正在(?:加载|获取|搜索|查询|刷新|更新|计算)(?:[\u4e00-\u9fa5a-zA-Z0-9\s]{0,12})(?:\.{1,3}|…)?$|^(?:数据)?加载中(?:\.{1,3}|…)?$|^请稍[候等](?:\.{1,3}|…)?$/iu;

const LIVE_STATUS_LOADING_PATTERN =
  /\b(loading data|loading results?|loading more|loading page|loading reviews?|loading listings?|loading products?|loading charts?|fetching results?|fetching data|updating results?|applying filters?|please wait while|still loading)\b|正在加载|数据加载中|正在获取结果|加载中/iu;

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

function normalizeLoadingCandidate(raw: string): string {
  return raw
    .replace(/^\s*(?:#{1,6}\s+|[-*•>]\s+)/u, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function matchStandaloneLoadingText(raw: string): string | undefined {
  const normalized = normalizeLoadingCandidate(raw);
  if (normalized.length < 3 || normalized.length > 72) return undefined;
  if (/^\[\d+\]/u.test(normalized)) return undefined;
  return STANDALONE_LOADING_LINE_PATTERN.test(normalized) ? normalized : undefined;
}

function matchLiveStatusLoadingText(raw: string): string | undefined {
  const normalized = normalizeLoadingCandidate(raw);
  if (normalized.length < 3 || normalized.length > 100) return undefined;
  if (
    STANDALONE_LOADING_LINE_PATTERN.test(normalized) ||
    LIVE_STATUS_LOADING_PATTERN.test(normalized)
  ) {
    return normalized.slice(0, 80);
  }
  return undefined;
}

/**
 * High-precision detector for active page-loading / async-fetching placeholder states
 * (e.g. "Loading Data", "Fetching Results...", ARIA live loading banners, or busy progressbars)
 * so the agent does not conclude or finish before asynchronous results settle.
 */
export function detectPendingLoadingSignal(
  toolName: string,
  observation: string | undefined,
): PageLoadingSignal | undefined {
  if (!observation) return undefined;
  const trimmed = observation.trim();
  if (!trimmed) return undefined;

  if (toolName === "get_page_text" && !trimmed.startsWith("{")) {
    if (trimmed.length <= 400) {
      for (const line of trimmed.split(/\r?\n/u)) {
        const matched = matchStandaloneLoadingText(line);
        if (matched) return { toolName, indicator: matched };
      }
    }
    return undefined;
  }

  if (!trimmed.startsWith("{")) return undefined;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return undefined;
  }

  const snapshotObj =
    parsed.snapshot && typeof parsed.snapshot === "object" && !Array.isArray(parsed.snapshot)
      ? (parsed.snapshot as Record<string, unknown>)
      : toolName === "page_snapshot"
        ? parsed
        : undefined;

  if (snapshotObj) {
    if (snapshotObj.pendingLoading === true || snapshotObj.readyState === "loading") {
      return { toolName, indicator: "document readyState=loading" };
    }
    if (Array.isArray(snapshotObj.alerts)) {
      for (const item of snapshotObj.alerts) {
        if (typeof item !== "string") continue;
        const matched = matchLiveStatusLoadingText(item);
        if (matched) return { toolName, indicator: matched };
      }
    }
    if (Array.isArray(snapshotObj.nodes)) {
      for (const node of snapshotObj.nodes) {
        if (!node || typeof node !== "object") continue;
        const record = node as Record<string, unknown>;
        const role = typeof record.role === "string" ? record.role.toLowerCase() : "";
        const name = typeof record.name === "string" ? record.name.trim() : "";
        if (record.busy === true) {
          return { toolName, indicator: name ? `${role || "element"}: ${name}` : "aria-busy" };
        }
        if (role === "progressbar" && name) {
          const matched = matchLiveStatusLoadingText(name);
          if (matched) return { toolName, indicator: matched };
        }
      }
    }
    if (typeof snapshotObj.outline === "string" && snapshotObj.outline.trim()) {
      for (const line of snapshotObj.outline.split(/\r?\n/u)) {
        const matched = matchStandaloneLoadingText(line);
        if (matched) return { toolName, indicator: matched };
      }
    }
  }

  if (BROWSER_MUTATION_TOOLS.has(toolName)) {
    const delta =
      parsed.causalDelta && typeof parsed.causalDelta === "object"
        ? (parsed.causalDelta as Record<string, unknown>)
        : undefined;
    if (delta) {
      if (Array.isArray(delta.toasts)) {
        for (const item of delta.toasts) {
          if (typeof item !== "string") continue;
          const matched = matchLiveStatusLoadingText(item);
          if (matched) return { toolName, indicator: matched };
        }
      }
      if (Array.isArray(delta.added)) {
        for (const item of delta.added) {
          if (typeof item !== "string") continue;
          const matched = matchStandaloneLoadingText(item);
          if (matched) return { toolName, indicator: matched };
        }
      }
    }
  }

  return undefined;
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
 * Deterministic, bounded pre-finish verification gate for multi-step browser tasks.
 * Never triggers on simple non-browser Q&A or explicit block/handoff replies.
 */
export function evaluatePreFinishAudit(
  input: PreFinishAuditInput,
): PreFinishAuditResult | undefined {
  if (input.browserInteractionCalls <= 0) return undefined;
  const draft = input.assistantDraft.trim();
  const userText = input.userInstruction.trim();
  const excluded = input.excludedReasons;
  const isExcluded = (reason: PreFinishAuditResult["reason"]) => excluded?.has(reason) === true;

  // Check 1: User explicitly requested JSON output, but final reply contains no valid JSON.
  if (
    !isExcluded("json_format") &&
    userText &&
    JSON_REQUIRED_PATTERN.test(userText) &&
    !containsValidJsonStructure(draft)
  ) {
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
  if (!isExcluded("mutation_causal_error") && input.lastMutationIssue) {
    const details = [
      ...input.lastMutationIssue.validationErrors.map((e) => `表单校验错误: ${e}`),
      ...input.lastMutationIssue.failedRequests.map((r) => `失败请求: ${r}`),
    ].join("；");
    return {
      reason: "mutation_causal_error",
      controlMessage: `<duoflow_control source="pre-finish-audit" trust="runtime">最近一次页面写操作（${input.lastMutationIssue.toolName}）返回了未解决的异常信号（${details}）。请先核实当前页面实际状态：若提交/保存未生效请立即修复并重试确认，确认生效后再回复完成。</duoflow_control>`,
    };
  }

  // Check 3: The last page observation/mutation still showed an active loading/fetching placeholder.
  if (!isExcluded("pending_page_loading") && input.lastPageLoadingSignal) {
    return {
      reason: "pending_page_loading",
      controlMessage: `<duoflow_control source="pre-finish-audit" trust="runtime">最近一次页面观察（${input.lastPageLoadingSignal.toolName}）仍检测到加载中占位状态（"${input.lastPageLoadingSignal.indicator}"）。请先短暂等待（约 2–4 秒）并重新获取 page_snapshot 确认数据或筛选结果已完全加载，再基于已稳定的页面内容继续操作或给出最终答复；若确认该提示仅为页面常驻元素而非主内容加载，请直接说明并交付。</duoflow_control>`,
    };
  }

  // Soft audits (todo / multi-constraint) run at most once only if no prior audit already ran.
  if (excluded && excluded.size > 0) {
    return undefined;
  }

  // Check 4: Agent's own notebook still has open/pending constraints or todos.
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

  // Check 5: High-complexity multi-constraint browser run without explicit verified status.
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
