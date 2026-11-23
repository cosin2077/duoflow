import {
  type PAGE_AUTOMATION_ACTIONS,
  PAGE_AUTOMATION_TRIGGERS,
  PageAutomationRuleInputSchema,
} from "./page-automation-schema";

export {
  ManagePageAutomationsCommandSchema,
  PAGE_AUTOMATION_ACTIONS,
  PAGE_AUTOMATION_RULE_JSON_SCHEMA,
  PAGE_AUTOMATION_TRIGGERS,
  PageAutomationCommandSchema,
  PageAutomationRuleInputSchema,
} from "./page-automation-schema";

export const PAGE_AUTOMATION_STORAGE_KEY = "page-automation.rules.v1";
export type PageAutomationTrigger = (typeof PAGE_AUTOMATION_TRIGGERS)[number];
export type PageAutomationAction = (typeof PAGE_AUTOMATION_ACTIONS)[number];

export interface PageAutomationRule {
  schemaVersion: 1;
  id: string;
  name: string;
  scope: { origins: string[]; paths: string[] };
  triggers: PageAutomationTrigger[];
  match: { selectors: string[] };
  action: { type: PageAutomationAction };
  options: { maxMatches: number; debounceMs: number; oncePerDocument: boolean };
  enabled: boolean;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface PageAutomationEvent {
  type: PageAutomationTrigger;
  documentId?: string;
  navigationId?: number;
  url?: string;
  addedRoots?: Element[];
  persisted?: boolean;
}

export interface PageAutomationResult {
  ok: boolean;
  ruleId?: string;
  documentId?: string;
  navigationId?: number;
  trigger?: PageAutomationTrigger;
  matched?: number;
  changed?: number;
  skippedProtected?: number;
  truncated?: boolean;
  durationMs?: number;
  skipped?: "once_per_document";
  code?: string;
  error?: string;
  warnings?: string[];
  selectorPreviews?: Array<{
    selector: string;
    matched: number;
    truncated: boolean;
    samples: Array<{ tag: string; text: string }>;
  }>;
}

export type PageAutomationCommand =
  | { action: "list" }
  | { action: "create"; rule: unknown }
  | {
      action: "update";
      id: string;
      rule: unknown;
      expectedRevision?: number;
    }
  | {
      action: "delete" | "enable" | "disable" | "run_now";
      id: string;
      expectedRevision?: number;
    }
  | { action: "test"; id?: string; rule?: unknown; expectedRevision?: number };

export interface PageAutomationStorage {
  load(): Promise<unknown> | unknown;
  save(
    value: PageAutomationRule[],
    options?: { deletedIds?: string[] },
  ): Promise<unknown> | unknown;
}

export interface PageAutomationManagerOptions {
  document: Document;
  window: Window;
  storage: PageAutomationStorage;
  documentId?: string;
  now?: () => number;
  randomString?: () => string;
  observeMutations?: boolean;
  observeLifecycle?: boolean;
  logger?: (event: string, details?: unknown) => void;
}

export interface PageAutomationManager {
  start(): Promise<{ ok: true; count: number } | { ok: false; code: string; error: string }>;
  reload(): Promise<{ ok: true; count: number } | { ok: false; code: string; error: string }>;
  manage(command: PageAutomationCommand, context?: { confirmed?: boolean }): Promise<unknown>;
  handleLifecycle(event: PageAutomationEvent): Promise<PageAutomationResult[]>;
  dispose(reason?: string): void;
  list(): PageAutomationRule[];
  identity(): { documentId: string; navigationId: number };
}

const MAX_RULES = 50;
const MAX_PATHS = 20;
const MAX_SELECTOR_LENGTH = 512;
const MAX_SELECTOR_BYTES = 8 * 1024;
const MAX_RULE_BYTES = 256 * 1024;
const HIDDEN_CLASS = "wa-page-auto-hidden";
const STYLE_ID = "wa-page-automation-style";
const PROTECTED_SELECTOR = '[data-wa-owned="web-assist"],[data-web-assist-root]';

function clone<T>(value: T): T {
  return typeof structuredClone === "function"
    ? structuredClone(value)
    : (JSON.parse(JSON.stringify(value)) as T);
}

function bytes(value: unknown): number {
  const text = JSON.stringify(value);
  return new TextEncoder().encode(text).byteLength;
}

function invalid(message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code: "invalid_rule" });
}

function exactOrigin(value: unknown): string {
  try {
    const url = new URL(String(value ?? ""));
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hostname.includes("*") ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      return "";
    }
    return url.origin;
  } catch {
    return "";
  }
}

function pathMatches(pathname: string, pattern: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(pathname);
}

function scopeMatches(rule: PageAutomationRule, url: URL): boolean {
  return (
    rule.scope.origins.includes(url.origin) &&
    rule.scope.paths.some((path) => pathMatches(url.pathname, path))
  );
}

function idConflicts(left: PageAutomationRule, right: PageAutomationRule): boolean {
  return (
    left.id === right.id &&
    left.scope.origins.some((origin) => right.scope.origins.includes(origin))
  );
}

function ruleIdentity(rule: PageAutomationRule): string {
  return JSON.stringify([rule.id, rule.scope.origins, rule.scope.paths]);
}

function normalizeRule(
  raw: unknown,
  document: Document,
  now: () => number,
  randomString: () => string,
  metadata: { preserveMetadata?: boolean; preserveCreatedAt?: number } = {},
): PageAutomationRule {
  const parsed = PageAutomationRuleInputSchema.safeParse(raw);
  if (!parsed.success) throw invalid(parsed.error.issues.map((issue) => issue.message).join("；"));
  const input = parsed.data as Record<string, unknown>;
  const name = input.name as string;
  const scope = input.scope as { origins: string[]; paths: string[] };
  const originsRaw = scope.origins;
  const origins = [...new Set(originsRaw.map(exactOrigin))];
  if (origins.length !== originsRaw.length || origins.some((origin) => !origin))
    throw invalid("scope.origins 含有非法 origin");
  const paths = [...new Set(scope.paths.map((path) => path.trim()))];
  if (
    paths.length === 0 ||
    paths.length > MAX_PATHS ||
    paths.some((path) => !path.startsWith("/") || path.length > 256)
  )
    throw invalid(`scope.paths 必须是 1-${MAX_PATHS} 个 pathname glob`);
  const triggers = [...new Set(input.triggers as PageAutomationTrigger[])];
  if (
    triggers.some((trigger) => !PAGE_AUTOMATION_TRIGGERS.includes(trigger as PageAutomationTrigger))
  )
    throw invalid("triggers 包含未知生命周期触发器");
  if (triggers.length === 1 && triggers[0] === "document_start")
    throw invalid("document_start 不能作为唯一 DOM 动作触发器");
  const selectors = [...new Set((input.match as { selectors: string[] }).selectors)];
  let selectorBytes = 0;
  for (const selector of selectors) {
    if (!selector || selector.length > MAX_SELECTOR_LENGTH)
      throw invalid("selector 不能为空或过长");
    try {
      document.querySelector(selector);
    } catch {
      throw invalid(`selector 无效：${selector}`);
    }
    selectorBytes += bytes(selector);
  }
  if (selectorBytes > MAX_SELECTOR_BYTES) throw invalid("selector 总大小超过限制");
  const actionType = (input.action as { type: PageAutomationAction }).type;
  const options = input.options as {
    maxMatches: number;
    debounceMs: number;
    oncePerDocument: boolean;
  };
  const { maxMatches, debounceMs } = options;
  const id = String(input.id ?? `page_auto_${randomString()}`).trim();
  if (!/^[a-z][a-z0-9_-]{1,63}$/u.test(id)) throw invalid("规则 id 格式非法");
  const nowValue = Number(now());
  const timestamp = Number.isFinite(nowValue) && nowValue > 0 ? nowValue : Date.now();
  const preserveMetadata = metadata.preserveMetadata === true;
  const storedCreatedAt = Number(input.createdAt);
  const requestedCreatedAt = metadata.preserveCreatedAt ?? storedCreatedAt;
  const createdAt =
    (metadata.preserveCreatedAt !== undefined || preserveMetadata) &&
    Number.isFinite(requestedCreatedAt) &&
    requestedCreatedAt > 0 &&
    requestedCreatedAt <= timestamp
      ? requestedCreatedAt
      : timestamp;
  const storedUpdatedAt = Number(input.updatedAt);
  const normalized: PageAutomationRule = {
    schemaVersion: 1,
    id,
    name,
    scope: { origins: origins.sort(), paths: paths.sort() },
    triggers: triggers as PageAutomationTrigger[],
    match: { selectors },
    action: { type: actionType as PageAutomationAction },
    options: {
      maxMatches,
      debounceMs,
      oncePerDocument: options.oncePerDocument === true,
    },
    enabled: input.enabled !== false,
    revision:
      Number.isInteger(input.revision) && Number(input.revision) > 0 ? Number(input.revision) : 1,
    createdAt,
    updatedAt:
      preserveMetadata &&
      Number.isFinite(storedUpdatedAt) &&
      storedUpdatedAt > 0 &&
      storedUpdatedAt <= timestamp
        ? storedUpdatedAt
        : timestamp,
  };
  if (bytes(normalized) > MAX_RULE_BYTES) throw invalid("页面自动化规则总大小超过限制");
  return normalized;
}

export function createPageAutomationManager(
  options: PageAutomationManagerOptions,
): PageAutomationManager {
  const { document, window, storage } = options;
  const now = options.now ?? Date.now;
  const timestampNow = () => {
    const value = Number(now());
    return Number.isFinite(value) && value > 0 ? value : Date.now();
  };
  const randomString = options.randomString ?? (() => Math.random().toString(36).slice(2, 10));
  const logger = options.logger ?? (() => undefined);
  const observeMutations = options.observeMutations === true;
  const observeLifecycle = options.observeLifecycle === true;
  let rules: PageAutomationRule[] = [];
  let ready = false;
  let disposed = false;
  let observer: MutationObserver | undefined;
  const observerTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let lastUrl = window.location.href;
  let navigationId = 0;
  const documentId = options.documentId ?? `doc_${randomString()}_${now().toString(36)}`;
  const pendingRootsByRule = new Map<string, Set<Element>>();
  const executedOnce = new Set<string>();
  const blockedRuleIds = new Set<string>();
  const listeners: Array<() => void> = [];
  const currentUrl = () => new URL(window.location.href || lastUrl);
  const parseLifecycleUrl = (value: string | undefined): URL | undefined => {
    try {
      return new URL(value ?? currentUrl().href);
    } catch {
      return undefined;
    }
  };
  const eventFor = (
    type: PageAutomationTrigger,
    extra: Partial<PageAutomationEvent> = {},
  ): PageAutomationEvent => ({
    type,
    documentId,
    navigationId,
    url: currentUrl().href,
    ...extra,
  });
  const isProtected = (element: Element): boolean => {
    if (
      element === document.documentElement ||
      element === document.head ||
      element === document.body
    )
      return true;
    try {
      return (
        element.closest(PROTECTED_SELECTOR) !== null ||
        element.querySelector(PROTECTED_SELECTOR) !== null
      );
    } catch {
      return true;
    }
  };
  const ensureStyle = () => {
    if (document.querySelector(`style[data-wa-page-automation="${STYLE_ID}"]`)) return;
    const style = document.createElement("style");
    style.dataset.waPageAutomation = STYLE_ID;
    style.dataset.waOwned = "web-assist";
    style.textContent = `.${HIDDEN_CLASS}{display:none !important;}`;
    (document.documentElement ?? document.head ?? document.body)?.append(style);
  };
  const findCandidates = (
    event: PageAutomationEvent,
    rule: PageAutomationRule,
  ): {
    elements: Element[];
    truncated: boolean;
    selectorPreviews: PageAutomationResult["selectorPreviews"];
  } => {
    const found = new Set<Element>();
    const roots =
      event.type === "elements_available" && event.addedRoots?.length
        ? event.addedRoots
        : [document.documentElement ?? document.body];
    const scanLimit = rule.options.maxMatches + 1;
    const showElement = document.defaultView?.NodeFilter?.SHOW_ELEMENT ?? 1;
    const selectorPreviews: NonNullable<PageAutomationResult["selectorPreviews"]> = [];
    const collectSelector = (selector: string): Element[] => {
      const matches: Element[] = [];
      const seen = new Set<Element>();
      const visit = (element: Element) => {
        if (seen.has(element)) return false;
        let matched = false;
        try {
          matched = element.matches(selector);
        } catch {
          return false;
        }
        if (!matched) return false;
        seen.add(element);
        matches.push(element);
        return matches.length >= scanLimit;
      };
      for (const root of roots) {
        if (!(root instanceof Element) || !root.isConnected || root.ownerDocument !== document)
          continue;
        if (visit(root)) break;
        const walker = document.createTreeWalker(root, showElement);
        let node = walker.nextNode();
        while (node) {
          if (node instanceof Element && visit(node)) break;
          node = walker.nextNode();
        }
        if (matches.length >= scanLimit) break;
      }
      return matches;
    };
    for (const selector of rule.match.selectors) {
      const matches = collectSelector(selector);
      for (const element of matches) {
        found.add(element);
        if (found.size >= scanLimit) break;
      }
      selectorPreviews.push({
        selector,
        matched: Math.min(matches.length, rule.options.maxMatches),
        truncated: matches.length > rule.options.maxMatches,
        samples: matches.slice(0, 3).map((element) => ({
          tag: element.tagName.toLowerCase(),
          text: (element.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 120),
        })),
      });
      if (found.size >= scanLimit) break;
    }
    return {
      elements: [...found].slice(0, rule.options.maxMatches),
      truncated: found.size > rule.options.maxMatches,
      selectorPreviews,
    };
  };
  const execute = async (
    rule: PageAutomationRule,
    event: PageAutomationEvent,
    dryRun = false,
  ): Promise<PageAutomationResult> => {
    const started = Date.now();
    const identity = ruleIdentity(rule);
    if (
      !dryRun &&
      rules.find((candidate) => ruleIdentity(candidate) === identity)?.revision !== rule.revision
    )
      return { ok: false, code: "stale_rule", ruleId: rule.id, durationMs: Date.now() - started };
    const url = parseLifecycleUrl(event.url);
    if (!url)
      return {
        ok: false,
        code: "invalid_event",
        error: "生命周期 URL 无效",
        ruleId: rule.id,
        durationMs: Date.now() - started,
      };
    if (!scopeMatches(rule, url))
      return {
        ok: false,
        code: "scope_mismatch",
        ruleId: rule.id,
        durationMs: Date.now() - started,
      };
    if (rule.options.oncePerDocument && executedOnce.has(identity))
      return {
        ok: true,
        ruleId: rule.id,
        skipped: "once_per_document",
        matched: 0,
        changed: 0,
        durationMs: Date.now() - started,
      };
    const found = findCandidates(event, rule);
    let changed = 0;
    let skippedProtected = 0;
    let errors = 0;
    for (const element of found.elements) {
      if (isProtected(element)) {
        skippedProtected++;
        continue;
      }
      if (dryRun) continue;
      try {
        const htmlElement = element as HTMLElement;
        if (rule.action.type === "remove") element.remove();
        else {
          ensureStyle();
          if (
            element.classList.contains(HIDDEN_CLASS) &&
            htmlElement.dataset.waPageAutomationHidden === "1"
          )
            continue;
          element.classList.add(HIDDEN_CLASS);
          element.setAttribute("hidden", "");
          htmlElement.dataset.waPageAutomationHidden = "1";
        }
        changed++;
      } catch {
        errors++;
      }
    }
    if (!dryRun && rule.options.oncePerDocument && changed > 0) executedOnce.add(identity);
    return {
      ok: errors === 0,
      ruleId: rule.id,
      documentId,
      navigationId,
      trigger: event.type,
      matched: found.elements.length,
      changed: dryRun ? 0 : changed,
      skippedProtected,
      truncated: found.truncated,
      durationMs: Date.now() - started,
      warnings: errors > 0 ? [`${errors} 个元素处理失败`] : [],
      ...(dryRun ? { selectorPreviews: found.selectorPreviews ?? [] } : {}),
    };
  };
  const clearRuleObserverQueue = (identity: string) => {
    const timer = observerTimers.get(identity);
    if (timer !== undefined) clearTimeout(timer);
    observerTimers.delete(identity);
    pendingRootsByRule.delete(identity);
  };
  const clearObserverQueue = () => {
    for (const timer of observerTimers.values()) clearTimeout(timer);
    observerTimers.clear();
    pendingRootsByRule.clear();
  };
  const scheduleElementRule = (rule: PageAutomationRule) => {
    const identity = ruleIdentity(rule);
    const previousTimer = observerTimers.get(identity);
    if (previousTimer !== undefined) clearTimeout(previousTimer);
    const timer = setTimeout(() => {
      observerTimers.delete(identity);
      const roots = [...(pendingRootsByRule.get(identity) ?? [])];
      pendingRootsByRule.delete(identity);
      const currentRule = rules.find((candidate) => ruleIdentity(candidate) === identity);
      if (
        !currentRule?.enabled ||
        blockedRuleIds.has(identity) ||
        !currentRule?.triggers.includes("elements_available")
      )
        return;
      void execute(currentRule, eventFor("elements_available", { addedRoots: roots })).catch(
        (error) => logger("execution_failed", error),
      );
    }, rule.options.debounceMs);
    observerTimers.set(identity, timer);
  };
  const installObserver = () => {
    if (
      !observeMutations ||
      observer !== undefined ||
      typeof MutationObserver !== "function" ||
      !document.documentElement
    )
      return;
    observer = new MutationObserver((records) => {
      if (
        !rules.some(
          (rule) =>
            rule.enabled &&
            rule.triggers.includes("elements_available") &&
            !blockedRuleIds.has(ruleIdentity(rule)),
        )
      ) {
        return;
      }
      const addedRoots = records.flatMap((record) =>
        [...record.addedNodes]
          .filter((node) => node.nodeType === Node.ELEMENT_NODE)
          .map((node) => node as Element),
      );
      if (!addedRoots.length) return;
      const url = currentUrl();
      for (const rule of rules) {
        const identity = ruleIdentity(rule);
        if (
          blockedRuleIds.has(identity) ||
          !rule.enabled ||
          !rule.triggers.includes("elements_available") ||
          !scopeMatches(rule, url)
        )
          continue;
        const roots = pendingRootsByRule.get(identity) ?? new Set<Element>();
        for (const root of addedRoots) {
          if (roots.size >= 200) break;
          roots.add(root);
        }
        pendingRootsByRule.set(identity, roots);
        scheduleElementRule(rule);
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  };
  const handleLifecycle = async (event: PageAutomationEvent): Promise<PageAutomationResult[]> => {
    if (disposed || !ready)
      return [{ ok: false, code: "storage_unavailable", error: "页面自动化规则尚未可靠加载" }];
    if (!PAGE_AUTOMATION_TRIGGERS.includes(event.type))
      return [{ ok: false, code: "invalid_event", error: `未知生命周期事件：${event.type}` }];
    if (event.documentId !== undefined && event.documentId !== documentId)
      return [{ ok: false, code: "document_stale", documentId: event.documentId }];
    const eventUrl = parseLifecycleUrl(event.url);
    if (!eventUrl) return [{ ok: false, code: "invalid_event", error: "生命周期 URL 无效" }];
    installObserver();
    if (event.type === "document_start") return [];
    if (event.type === "spa_navigation") {
      const nextUrl = eventUrl.href;
      if (nextUrl === lastUrl) return [];
      clearObserverQueue();
      lastUrl = nextUrl;
      navigationId++;
    }
    const active = rules.filter(
      (rule) =>
        rule.enabled &&
        !blockedRuleIds.has(ruleIdentity(rule)) &&
        rule.triggers.includes(event.type) &&
        scopeMatches(rule, eventUrl),
    );
    return Promise.all(
      active.map((rule) =>
        execute(rule, { ...event, url: eventUrl.href, documentId, navigationId }),
      ),
    );
  };
  const persist = async (next: PageAutomationRule[], deletedIds: string[] = []) => {
    if (next.length > MAX_RULES || bytes(next) > MAX_RULE_BYTES)
      throw Object.assign(new Error("页面自动化规则超过存储限制"), { code: "storage_unavailable" });
    if ((await storage.save(clone(next), { deletedIds })) === false)
      throw Object.assign(new Error("页面自动化规则保存失败，请重试"), {
        code: "storage_unavailable",
      });
  };
  const manage = async (command: PageAutomationCommand, context: { confirmed?: boolean } = {}) => {
    if (!ready)
      return { ok: false, code: "storage_unavailable", error: "页面自动化规则存储不可用" };
    if (command.action === "list")
      return { ok: true, rules: clone(rules.filter((rule) => scopeMatches(rule, currentUrl()))) };
    if (
      ["create", "update", "delete", "enable", "disable"].includes(command.action) &&
      context.confirmed !== true
    )
      return { ok: false, code: "confirmation_required", need_confirmation: true };
    if (command.action === "test" && command.rule !== undefined) {
      try {
        const candidate = normalizeRule(command.rule, document, now, randomString);
        const result = await execute(candidate, eventFor("dom_ready"), true);
        return { ok: true, rule: clone(candidate), result };
      } catch (error) {
        return {
          ok: false,
          code: (error as { code?: string }).code ?? "invalid_rule",
          error: (error as Error).message,
        };
      }
    }
    const target =
      command.action === "create"
        ? undefined
        : rules.find((rule) => rule.id === command.id && scopeMatches(rule, currentUrl()));
    if (command.action !== "create" && target === undefined)
      return { ok: false, code: "rule_not_found", error: "规则不存在" };
    if (command.action === "test" || command.action === "run_now") {
      const result = await execute(
        target as PageAutomationRule,
        eventFor("dom_ready"),
        command.action === "test",
      );
      return result.code === "scope_mismatch" ? result : { ok: true, rule: clone(target), result };
    }
    if (command.action === "create") {
      let normalized: PageAutomationRule;
      try {
        normalized = normalizeRule(command.rule, document, now, randomString);
      } catch (error) {
        return {
          ok: false,
          code: (error as { code?: string }).code ?? "invalid_rule",
          error: (error as Error).message,
        };
      }
      if (rules.some((rule) => idConflicts(rule, normalized)))
        return {
          ok: false,
          code: "rule_conflict",
          error: `同一作用域内规则 ID 已存在：${normalized.id}`,
        };
      try {
        await persist([...rules, normalized]);
      } catch (error) {
        return {
          ok: false,
          code: (error as { code?: string }).code ?? "storage_unavailable",
          error: (error as Error).message,
        };
      }
      rules = [...rules, normalized];
      if (normalized.action.type === "hide") ensureStyle();
      const initialExecution = await execute(normalized, eventFor("dom_ready"));
      return { ok: true, rule: clone(normalized), initialExecution };
    }
    if (command.expectedRevision !== undefined && command.expectedRevision !== target?.revision)
      return { ok: false, code: "revision_conflict", error: "规则已被其他页面更新，请重新读取" };
    const targetIdentity = target === undefined ? undefined : ruleIdentity(target);
    const index = rules.findIndex(
      (rule) => targetIdentity !== undefined && ruleIdentity(rule) === targetIdentity,
    );
    if (index < 0 || target === undefined)
      return { ok: false, code: "rule_not_found", error: "规则不存在" };
    let replacement = target;
    if (command.action === "update") {
      try {
        const incoming =
          command.rule && typeof command.rule === "object"
            ? (command.rule as Record<string, unknown>)
            : {};
        replacement = normalizeRule(
          {
            ...target,
            ...incoming,
            id: target.id,
            revision: target.revision + 1,
            createdAt: target.createdAt,
            scope: incoming.scope ?? target.scope,
            triggers: incoming.triggers ?? target.triggers,
            match: incoming.match ?? target.match,
            action: incoming.action ?? target.action,
            options: incoming.options ?? target.options,
          },
          document,
          now,
          randomString,
          { preserveCreatedAt: target.createdAt },
        );
      } catch (error) {
        return {
          ok: false,
          code: (error as { code?: string }).code ?? "invalid_rule",
          error: (error as Error).message,
        };
      }
      if (rules.some((rule, itemIndex) => itemIndex !== index && idConflicts(rule, replacement)))
        return {
          ok: false,
          code: "rule_conflict",
          error: `同一作用域内规则 ID 已存在：${replacement.id}`,
        };
    } else if (command.action === "enable" || command.action === "disable")
      replacement = {
        ...target,
        enabled: command.action === "enable",
        revision: target.revision + 1,
        updatedAt: timestampNow(),
      };
    const next =
      command.action === "delete"
        ? rules.filter((_rule, itemIndex) => itemIndex !== index)
        : rules.map((_rule, itemIndex) => (itemIndex === index ? replacement : _rule));
    const blockObserver = ["update", "disable", "delete"].includes(command.action);
    if (blockObserver) {
      blockedRuleIds.add(targetIdentity as string);
      clearRuleObserverQueue(targetIdentity as string);
    }
    try {
      await persist(next, command.action === "delete" ? [target.id] : []);
    } catch (error) {
      if (blockObserver) blockedRuleIds.delete(targetIdentity as string);
      return {
        ok: false,
        code: (error as { code?: string }).code ?? "storage_unavailable",
        error: (error as Error).message,
      };
    }
    rules = next;
    if (blockObserver) blockedRuleIds.delete(targetIdentity as string);
    return {
      ok: true,
      action: command.action,
      rule: command.action === "delete" ? { id: target.id } : clone(replacement),
    };
  };
  const start = async () => {
    if (ready) return { ok: true as const, count: rules.length };
    try {
      const source = await storage.load();
      if (!Array.isArray(source))
        throw Object.assign(new Error("页面自动化存储格式无效"), { code: "storage_unavailable" });
      const loaded: PageAutomationRule[] = [];
      for (const raw of source) {
        try {
          const rule = normalizeRule(raw, document, now, randomString, { preserveMetadata: true });
          if (loaded.some((candidate) => idConflicts(candidate, rule)))
            throw Object.assign(new Error("规则 ID 重复"), { code: "storage_unavailable" });
          loaded.push(rule);
        } catch (error) {
          if ((error as { code?: string }).code === "storage_unavailable") throw error;
          logger("invalid_rule_skipped", error);
        }
      }
      if (loaded.length > MAX_RULES || bytes(loaded) > MAX_RULE_BYTES)
        throw Object.assign(new Error("页面自动化规则超过存储限制"), {
          code: "storage_unavailable",
        });
      rules = loaded;
      ready = true;
      if (rules.some((rule) => rule.action.type === "hide")) ensureStyle();
      installObserver();
      if (observeLifecycle) {
        const onShow = (event: Event) => {
          installObserver();
          void handleLifecycle(
            eventFor("pageshow", { persisted: "persisted" in event && event.persisted === true }),
          );
        };
        const onHide = (event: Event) => {
          if ("persisted" in event && event.persisted === true) {
            clearObserverQueue();
            observer?.disconnect();
            observer = undefined;
          } else {
            disposed = true;
            clearObserverQueue();
            observer?.disconnect();
            observer = undefined;
          }
        };
        window.addEventListener("pageshow", onShow);
        window.addEventListener("pagehide", onHide);
        listeners.push(() => window.removeEventListener("pageshow", onShow));
        listeners.push(() => window.removeEventListener("pagehide", onHide));
      }
      return { ok: true as const, count: rules.length };
    } catch (error) {
      logger("storage_unavailable", error);
      return {
        ok: false as const,
        code: (error as { code?: string }).code ?? "storage_unavailable",
        error: (error as Error).message,
      };
    }
  };
  const reload = async () => {
    if (disposed) return { ok: false as const, code: "disposed", error: "页面自动化已释放" };
    try {
      const source = await storage.load();
      if (!Array.isArray(source)) throw new Error("页面自动化存储格式无效");
      const loaded: PageAutomationRule[] = [];
      for (const raw of source) {
        try {
          const rule = normalizeRule(raw, document, now, randomString, { preserveMetadata: true });
          if (!loaded.some((candidate) => idConflicts(candidate, rule))) loaded.push(rule);
        } catch (error) {
          logger("invalid_rule_skipped", error);
        }
      }
      clearObserverQueue();
      rules = loaded;
      blockedRuleIds.clear();
      executedOnce.clear();
      if (rules.some((rule) => rule.action.type === "hide")) ensureStyle();
      return { ok: true as const, count: rules.length };
    } catch (error) {
      return {
        ok: false as const,
        code: "storage_unavailable",
        error: String(error instanceof Error ? error.message : error),
      };
    }
  };
  return {
    start,
    reload,
    manage,
    handleLifecycle,
    list: () => clone(rules),
    identity: () => ({ documentId, navigationId }),
    dispose(reason = "shutdown") {
      disposed = true;
      clearObserverQueue();
      observer?.disconnect();
      observer = undefined;
      while (listeners.length) listeners.pop()?.();
      logger("disposed", { reason });
    },
  };
}
