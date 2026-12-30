import {
  type DomainError,
  DomainErrorSchema,
  domainError,
  normalizeToolArgumentsToSchema,
  type PageTarget,
  type RunMode,
  type ToolApprovalContext,
  type ToolCall,
  type ToolCapability,
  type ToolDefinition,
  toolDefinitionDigest,
  validateToolArguments,
} from "@duoflow/contracts";
import { RpcClientError } from "../../platform/messaging/client";
import { isExtensionManagementTool } from "../agent/extension-management-tools";
import { toolValidationFailure } from "../agent/tool-validation";
import type { GrantService } from "./grants";
import type {
  AssetConnectOrigins,
  RegisteredTool,
  ToolExecutionContext,
  ToolExecutionResult,
  ToolFileReadBudgetState,
  ToolRegistry,
} from "./registry";

interface PreparedToolExecution {
  registered: RegisteredTool;
  normalizedCall: ToolCall;
  approvalGranted: boolean;
  approvalRequired: boolean;
  approvalContext?: ToolApprovalContext;
  /** 本次执行真正采信的授权 id；一次性授权在执行开始时消费。 */
  approvedGrantId?: ToolCall["approvalGrantId"];
}

const TOOL_PREFLIGHT_TIMEOUT_MS = 60_000;
const OPEN_TAB_WAIT_TIMEOUT_GRACE_MS = 5_000;

function isSubagentAllowedLocalWrite(call: ToolCall, capability: ToolCapability): boolean {
  return (
    (call.name === "file_system" || call.name === "get_page_text") &&
    (capability.scope === "local" || capability.scope === "page") &&
    capability.effect !== "external-write"
  );
}

function executionContext(context: DispatchContext): DispatchContext {
  if (context.surface === "translation") {
    return { ...context, mode: "read_only", fullAccessEnabled: false };
  }
  if (context.surface === "subagent" || context.source === "subagent") {
    return { ...context, mode: "read_only", fullAccessEnabled: false };
  }
  return context;
}

/**
 * Every executor receives an origin policy. `<all_urls>` is an explicit full
 * grant ("all"), not an omission: an omitted policy now means "undeclared" and fails closed,
 * so silence must never be able to stand for a grant.
 */
function assetConnectOriginsFor(definition: ToolDefinition, site: string): AssetConnectOrigins {
  if (definition.capability.permissions.includes("<all_urls>")) return "all";
  return [
    site,
    ...definition.capability.permissions.filter((permission) => /^https?:\/\//u.test(permission)),
  ].flatMap((candidate) => {
    try {
      const url = new URL(candidate);
      return url.protocol === "http:" || url.protocol === "https:" ? [url.origin] : [];
    } catch {
      return [];
    }
  });
}

export interface DispatchContext {
  mode: RunMode;
  site: string;
  /** Frozen origin owning the conversation's FileSystem workspace across cross-site navigation. */
  workspaceOrigin?: string;
  /** Full access is scoped to a frozen user initiated main run. */
  fullAccessEnabled?: boolean;
  surface?: "agent" | "subagent" | "translation" | "page-ui";
  conversationId?: string;
  sessionId?: string;
  researchMode?: boolean;
  taskCycleId?: string;
  fileReadBudgetState?: ToolFileReadBudgetState;
  target?: PageTarget;
  signal?: AbortSignal;
  verifyLease?: () => Promise<boolean>;
  verifyWriteLease?: () => Promise<boolean>;
  approvalContext?: ToolApprovalContext;
  source?: "user" | "subagent" | "server-remote" | "page-ui" | "runtime" | "system";
  /** Approved, host-owned FileSystem data from a lifecycle hook. */
  lifecycleFileWrite?: NonNullable<ToolExecutionContext["lifecycleFileWrite"]>;
  subagentFileRefs?: readonly string[];
  subagentResourceRefs?: readonly string[];
}

export type DispatchResult =
  | {
      ok: true;
      observation: string;
      outputTrust: ToolDefinition["runtime"]["outputTrust"];
      awaitingUser?: boolean;
      durationMs?: number;
      artifactIds?: string[];
      modelArtifactIds?: string[];
    }
  | {
      ok: false;
      error: ReturnType<typeof domainError>;
      durationMs?: number;
      observation?: string;
      artifactIds?: string[];
      modelArtifactIds?: string[];
    };

const MODEL_PROCESSING_DEFAULT_TIMEOUT_SEC = 180;
const MODEL_PROCESSING_MAX_TIMEOUT_SEC = 600;
const MODEL_PROCESSING_CLEANUP_GRACE_MS = 2_000;
const RESEARCH_READ_TOOLS = new Set([
  "page_snapshot",
  "get_element_text",
  "get_page_text",
  "resolve_text",
  "get_page_html",
  "web_search",
  "web_extract",
  "fetch_url",
  "spawn_sub_agent",
  "read_result",
  "llm_process",
  "manage_memory",
  "file_system",
  "verify_research",
  "wait",
]);
const RESEARCH_FILE_READ_ACTIONS = new Set([
  "info",
  "workspaces",
  "list",
  "stat",
  "read",
  "search",
  "verify_research",
]);
const RESEARCH_OUTPUT_PATH_TOOLS = new Set(["file_system", "llm_process", "get_page_text"]);

function researchOutputPathAllowed(
  arguments_: ToolCall["arguments"],
  taskCycleId: string | undefined,
): boolean {
  if (!taskCycleId || taskCycleId.includes("/") || taskCycleId.includes("\\")) return false;
  const output = arguments_.output;
  const raw =
    arguments_.path ??
    (output && typeof output === "object" && !Array.isArray(output)
      ? (output as { path?: unknown }).path
      : undefined);
  if (typeof raw !== "string") return false;
  const path = raw.replace(/^\/+/, "");
  const segments = path.split("/");
  if (
    !path ||
    path.includes("\\") ||
    segments.some((segment) => !segment || segment === "." || segment === "..")
  )
    return false;
  return path.startsWith(`research/${taskCycleId}/`);
}

function isResearchToolAllowed(
  call: ToolCall,
  capability: ToolCapability,
  context: DispatchContext,
): boolean {
  const name = call.name;
  const action = String(call.arguments.action ?? "").toLowerCase();
  if (
    [
      "update_agent_status",
      "record_reflection",
      "scroll",
      "wait_for",
      "navigate",
      "go_back",
    ].includes(name)
  )
    return true;
  if (name === "file_system" && !RESEARCH_FILE_READ_ACTIONS.has(action)) {
    return researchOutputPathAllowed(call.arguments, context.taskCycleId);
  }
  if (["llm_process", "get_page_text"].includes(name) && call.arguments.output !== undefined) {
    return researchOutputPathAllowed(call.arguments, context.taskCycleId);
  }
  if (capability.effect === "read" && RESEARCH_READ_TOOLS.has(name)) return true;
  return (
    RESEARCH_OUTPUT_PATH_TOOLS.has(name) &&
    researchOutputPathAllowed(call.arguments, context.taskCycleId)
  );
}

const TOOL_FILE_READ_BUDGET_PER_ROUND = 8_000;

export function createToolFileReadBudgetState(): ToolFileReadBudgetState {
  return { remaining: TOOL_FILE_READ_BUDGET_PER_ROUND, consumed: 0 };
}

export function resolveToolTimeoutMs(definition: ToolDefinition, call: ToolCall): number {
  if (call.name === "open_tab" && call.arguments.wait !== false) {
    // The background task reports its pending receipt at its own 5-minute deadline.
    // Leave time for that receipt to win before the outer dispatcher aborts the call.
    return definition.runtime.timeoutMs + OPEN_TAB_WAIT_TIMEOUT_GRACE_MS;
  }
  if (call.name === "spawn_sub_agent") {
    const args = call.arguments;
    const raw =
      args && typeof args === "object" && !Array.isArray(args)
        ? (args as { timeout_sec?: unknown }).timeout_sec
        : undefined;
    const timeoutSec =
      typeof raw === "number" && Number.isFinite(raw) && raw > 0
        ? Math.min(3_600, Math.max(30, raw))
        : 1_800;
    return Math.ceil(timeoutSec * 1_000) + MODEL_PROCESSING_CLEANUP_GRACE_MS;
  }
  if (call.name !== "llm_process") return definition.runtime.timeoutMs;
  const args = call.arguments;
  const raw =
    args && typeof args === "object" && !Array.isArray(args)
      ? (args as { timeoutSec?: unknown }).timeoutSec
      : undefined;
  const timeoutSec =
    typeof raw === "number" && Number.isFinite(raw) && raw > 0
      ? Math.min(MODEL_PROCESSING_MAX_TIMEOUT_SEC, raw)
      : MODEL_PROCESSING_DEFAULT_TIMEOUT_SEC;
  return Math.ceil(timeoutSec * 1_000) + MODEL_PROCESSING_CLEANUP_GRACE_MS;
}

function isInternalAgentStatusCapability(
  toolName: string | undefined,
  capability: ToolCapability,
): boolean {
  return (
    (toolName === "update_agent_status" || toolName === "record_reflection") &&
    capability.scope === "local" &&
    capability.effect === "reversible-write" &&
    capability.risk === "low" &&
    capability.executor === "background" &&
    capability.replay === "reconcile" &&
    capability.permissions.length === 0
  );
}

export function requiresGrant(
  capability: ToolCapability,
  mode: RunMode,
  toolName?: string,
): boolean {
  if (mode === "guarded" && isInternalAgentStatusCapability(toolName, capability)) {
    return false;
  }
  if (capability.effect === "read") {
    return mode !== "autonomous" && (capability.risk === "high" || capability.risk === "critical");
  }
  if (mode !== "guarded") return false;
  if (capability.risk === "high" || capability.risk === "critical") return true;
  if (capability.executor === "user-script" || capability.executor === "companion") {
    return true;
  }
  if (capability.scope === "local") return true;
  return capability.effect === "external-write";
}

function isFullAccessContext(context: DispatchContext): boolean {
  return (
    context.fullAccessEnabled === true &&
    context.mode !== "read_only" &&
    (context.surface ?? "agent") === "agent" &&
    (context.source === "user" || context.source === "server-remote")
  );
}

function isUserAutonomous(context: DispatchContext): boolean {
  return (
    context.mode === "autonomous" &&
    (context.surface ?? "agent") === "agent" &&
    (context.source === "user" || context.source === "server-remote")
  );
}

function requiresExplicitConfirmation(call: ToolCall, context: DispatchContext): boolean {
  const action =
    call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)
      ? String((call.arguments as { action?: unknown }).action ?? "").toLowerCase()
      : "";
  if (
    call.name === "manage_lifecycle_hooks" &&
    !["list", "test"].includes(action) &&
    context.fullAccessEnabled !== true
  )
    return true;
  if (isUserAutonomous(context)) return false;
  if (
    isExtensionManagementTool(call.name) &&
    !["list", "get", "search", "verify", "validate", "test"].includes(action)
  )
    return true;
  if (call.name === "manage_agent_config" && (action === "set" || action === "rollback"))
    return true;
  if (
    call.name === "manage_page_automations" &&
    ["create", "update", "delete", "enable", "disable"].includes(action)
  ) {
    return true;
  }
  if (call.name === "manage_agent_library" && ["rename", "delete"].includes(action)) return true;
  return false;
}

function isReadOnlyInternalAgentStatus(call: ToolCall, capability: ToolCapability): boolean {
  return isInternalAgentStatusCapability(call.name, capability);
}

export class ToolDispatcher {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly grants: GrantService,
    private readonly resolveTool?: (
      name: string,
      context: DispatchContext,
    ) => Promise<RegisteredTool | undefined>,
    private readonly isToolAvailable?: (
      definition: ToolDefinition,
      context: DispatchContext,
    ) => boolean | Promise<boolean>,
    private readonly normalizeResult?: (
      result: ToolExecutionResult,
      context: ToolExecutionContext,
    ) => Promise<ToolExecutionResult>,
    private readonly onPageToolTimeout?: (
      tabId: number,
    ) => Promise<{ dismissed?: boolean; type?: string; message?: string } | undefined>,
  ) {}

  async requiresApproval(call: ToolCall, context: DispatchContext): Promise<boolean> {
    const prepared = await this.prepare(call, context, false);
    return prepared.ok && prepared.value.approvalRequired;
  }

  async approvalRequirement(
    call: ToolCall,
    context: DispatchContext,
  ): Promise<boolean | { context: ToolApprovalContext }> {
    const prepared = await this.prepare(call, context, false);
    if (!prepared.ok || !prepared.value.approvalRequired) return false;
    return prepared.value.approvalContext ? { context: prepared.value.approvalContext } : true;
  }

  async preflight(call: ToolCall, context: DispatchContext): Promise<DispatchResult | undefined> {
    const result = await this.prepare(call, context, false);
    return result.ok ? undefined : result.error;
  }

  async classifyCapability(
    call: ToolCall,
    context: DispatchContext,
  ): Promise<ToolCapability | undefined> {
    const effectiveContext = executionContext(context);
    const registered =
      this.registry.get(call.name) ?? (await this.resolveTool?.(call.name, effectiveContext));
    if (!registered) return undefined;
    const toolNormalized = registered.normalizeArguments
      ? registered.normalizeArguments(call.arguments)
      : call.arguments;
    const normalizedArguments = normalizeToolArgumentsToSchema(
      toolNormalized,
      registered.definition.parameters,
    );
    const normalizedCall =
      normalizedArguments === call.arguments ? call : { ...call, arguments: normalizedArguments };
    return registered.classifyCapability?.(normalizedCall) ?? registered.definition.capability;
  }

  async prepare(
    call: ToolCall,
    context: DispatchContext,
    checkApproval = true,
  ): Promise<{ ok: true; value: PreparedToolExecution } | { ok: false; error: DispatchResult }> {
    const timeout = new AbortController();
    const timeoutReason = new DOMException("Tool preparation timed out", "TimeoutError");
    const timer = setTimeout(() => timeout.abort(timeoutReason), TOOL_PREFLIGHT_TIMEOUT_MS);
    const signal = context.signal
      ? AbortSignal.any([context.signal, timeout.signal])
      : timeout.signal;
    let onAbort: (() => void) | undefined;
    try {
      signal.throwIfAborted();
      const preparation = this.prepareInner(
        call,
        { ...executionContext(context), signal },
        checkApproval,
      );
      void preparation.catch(() => undefined);
      const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      return await Promise.race([preparation, aborted]);
    } catch (error) {
      const failure = signal.aborted
        ? signal.reason === timeoutReason
          ? domainError("TOOL_TIMEOUT", "工具预检超时，未派发执行", true)
          : domainError("ABORTED", "工具预检已取消，未派发执行", true)
        : toolValidationFailure(error);
      return { ok: false, error: { ok: false, error: failure } };
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  private async prepareInner(
    call: ToolCall,
    context: DispatchContext,
    checkApproval: boolean,
  ): Promise<{ ok: true; value: PreparedToolExecution } | { ok: false; error: DispatchResult }> {
    context.signal?.throwIfAborted();
    const registered =
      this.registry.get(call.name) ?? (await this.resolveTool?.(call.name, context));
    context.signal?.throwIfAborted();
    if (
      !registered ||
      (await toolDefinitionDigest(registered.definition)) !== call.definitionDigest ||
      JSON.stringify(registered.definition.capability) !== JSON.stringify(call.capability)
    ) {
      return {
        ok: false,
        error: {
          ok: false,
          error: domainError(
            "STALE_TOOL_DEFINITION",
            "The tool definition changed after this call was planned",
          ),
        },
      };
    }

    // Child Agents share the Agent catalog but are always read-only; page UI
    // uses its own catalog permission and never inherits a main-run identity.
    const surface = context.surface === "page-ui" ? "page-ui" : "agent";
    if (!registered.definition.runtime.surfaces.includes(surface)) {
      return {
        ok: false,
        error: { ok: false, error: domainError("PERMISSION_DENIED", "当前界面不允许使用此工具") },
      };
    }

    if (this.isToolAvailable && !(await this.isToolAvailable(registered.definition, context))) {
      return {
        ok: false,
        error: {
          ok: false,
          error: domainError("PERMISSION_DENIED", "This tool permission is disabled"),
        },
      };
    }
    context.signal?.throwIfAborted();

    if (
      isExtensionManagementTool(call.name) &&
      ((context.surface ?? "agent") !== "agent" ||
        ["page-ui", "subagent", "translation", "runtime"].includes(String(context.source)))
    ) {
      return {
        ok: false,
        error: {
          ok: false,
          error: domainError("PERMISSION_DENIED", "扩展管理仅允许主 Agent 使用"),
        },
      };
    }
    const toolNormalized = registered.normalizeArguments
      ? registered.normalizeArguments(call.arguments)
      : call.arguments;
    const normalizedArguments = normalizeToolArgumentsToSchema(
      toolNormalized,
      registered.definition.parameters,
    );
    const normalizedCall =
      normalizedArguments === call.arguments ? call : { ...call, arguments: normalizedArguments };
    const capability = registered.classifyCapability?.(normalizedCall) ?? call.capability;

    if (
      context.researchMode === true &&
      !isResearchToolAllowed(normalizedCall, capability, context)
    ) {
      return {
        ok: false,
        error: {
          ok: false,
          error: domainError(
            "PERMISSION_DENIED",
            "深度研究模式只允许只读调查，输出只能写入当前研究任务目录",
          ),
        },
      };
    }

    if (
      call.name === "record_reflection" &&
      ((context.surface ?? "agent") !== "agent" ||
        !["user", "server-remote"].includes(context.source ?? ""))
    ) {
      return {
        ok: false,
        error: {
          ok: false,
          error: domainError("PERMISSION_DENIED", "反思记录仅允许主 Agent 使用"),
        },
      };
    }

    if (
      context.mode === "read_only" &&
      capability.effect !== "read" &&
      !isReadOnlyInternalAgentStatus(normalizedCall, capability) &&
      !(
        (context.surface === "subagent" || context.source === "subagent") &&
        isSubagentAllowedLocalWrite(normalizedCall, capability)
      )
    ) {
      return {
        ok: false,
        error: {
          ok: false,
          error: domainError("PERMISSION_DENIED", "Read-only mode blocks mutating tools"),
        },
      };
    }

    try {
      context.signal?.throwIfAborted();
      validateToolArguments(normalizedCall.arguments, registered.definition.parameters);
      await registered.validateInput?.(normalizedCall, {
        ...context,
        readOnly: context.mode === "read_only",
        parentRunId: call.runId,
      });
      context.signal?.throwIfAborted();
    } catch (error) {
      const failure = context.signal?.aborted
        ? domainError("ABORTED", "工具预检已取消", true)
        : toolValidationFailure(error);
      return {
        ok: false,
        error: {
          ok: false,
          error: failure,
          observation: JSON.stringify({
            ok: false,
            code: failure.details?.validationCode ?? failure.code,
            error: failure.message,
          }),
        },
      };
    }

    const fullAccess =
      isFullAccessContext(context) && !requiresExplicitConfirmation(normalizedCall, context);
    let approvedGrantId: ToolCall["approvalGrantId"];
    let approvalGranted =
      context.mode === "autonomous" &&
      (capability.effect !== "read" ||
        capability.risk === "high" ||
        capability.risk === "critical");
    const preAuthorized = registered.isPreAuthorized?.(normalizedCall, context) === true;
    if ((fullAccess || preAuthorized) && capability.effect !== "read") approvalGranted = true;
    const approvalRequired =
      !preAuthorized &&
      ((!fullAccess && requiresGrant(capability, context.mode, call.name)) ||
        requiresExplicitConfirmation(normalizedCall, context) ||
        registered.requiresApproval?.(normalizedCall, context) === true);
    if (checkApproval && approvalRequired) {
      if (
        registered.prepareApproval &&
        (call.approvalContext ?? context.approvalContext) === undefined
      )
        return {
          ok: false,
          error: {
            ok: false,
            error: domainError("APPROVAL_REQUIRED", "需要先准备目标并审批变更摘要"),
          },
        };
      if (
        !call.approvalGrantId ||
        !(await this.grants.verify(call.approvalGrantId, call, context.site))
      ) {
        return {
          ok: false,
          error: {
            ok: false,
            error: domainError("APPROVAL_REQUIRED", "This tool call requires user approval"),
          },
        };
      }
      context.signal?.throwIfAborted();
      approvalGranted = true;
      approvedGrantId = call.approvalGrantId;
    } else if (
      checkApproval &&
      !approvalGranted &&
      call.approvalGrantId &&
      (await this.grants.verify(call.approvalGrantId, call, context.site))
    ) {
      // Approval demanded by an outer policy (e.g. page-commit clicks) is honoured here too.
      context.signal?.throwIfAborted();
      approvalGranted = true;
      approvedGrantId = call.approvalGrantId;
    }
    const approvalContext =
      !checkApproval && approvalRequired && registered.prepareApproval
        ? await registered.prepareApproval(normalizedCall, {
            ...context,
            readOnly: context.mode === "read_only",
            parentRunId: call.runId,
          })
        : undefined;
    context.signal?.throwIfAborted();
    return {
      ok: true,
      value: {
        registered,
        normalizedCall,
        approvalGranted,
        approvalRequired,
        ...(approvedGrantId === undefined ? {} : { approvedGrantId }),
        ...(approvalContext === undefined ? {} : { approvalContext }),
      },
    };
  }

  async dispatch(call: ToolCall, context: DispatchContext): Promise<DispatchResult> {
    context = executionContext(context);
    const prepared = await this.prepare(call, context);
    if (!prepared.ok) return prepared.error;
    const { registered, normalizedCall, approvalGranted, approvedGrantId } = prepared.value;
    // 一次性授权在真正开始执行时消费；verify 只是判定，会被多处按谓词重复调用。
    if (approvedGrantId !== undefined && !(await this.grants.consume(approvedGrantId))) {
      return {
        ok: false,
        error: domainError(
          "APPROVAL_REQUIRED",
          "此一次性授权已使用或无法安全消费，请重新确认后再试",
        ),
      };
    }
    const timeout = new AbortController();
    const timer = setTimeout(
      () => timeout.abort(new DOMException("Tool execution timed out", "TimeoutError")),
      resolveToolTimeoutMs(registered.definition, call),
    );
    const signal =
      context.signal === undefined
        ? timeout.signal
        : AbortSignal.any([context.signal, timeout.signal]);
    let onAbort: (() => void) | undefined;
    let toolReturned = false;
    let abortConfirmation: Promise<DomainError | undefined> | undefined;

    try {
      if (signal.aborted) throw signal.reason;
      const assetConnectOrigins = assetConnectOriginsFor(registered.definition, context.site);
      const toolContext: ToolExecutionContext = {
        assetConnectOrigins,
        approvalGranted,
        ...((call.approvalContext ?? context.approvalContext) === undefined
          ? {}
          : { approvalContext: call.approvalContext ?? context.approvalContext }),
        site: context.site,
        ...(context.workspaceOrigin === undefined
          ? {}
          : { workspaceOrigin: context.workspaceOrigin }),
        readOnly: context.mode === "read_only",
        ...(context.surface === undefined ? {} : { surface: context.surface }),
        ...(context.conversationId === undefined ? {} : { conversationId: context.conversationId }),
        ...(context.sessionId === undefined ? {} : { sessionId: context.sessionId }),
        parentRunId: call.runId,
        toolCallId: call.idempotencyKey,
        ...(context.researchMode === undefined ? {} : { researchMode: context.researchMode }),
        ...(context.taskCycleId === undefined ? {} : { taskCycleId: context.taskCycleId }),
        ...(context.fileReadBudgetState === undefined
          ? {}
          : { fileReadBudgetState: context.fileReadBudgetState }),
        toolName: call.name,
        ...(typeof normalizedCall.arguments.action === "string"
          ? { toolAction: normalizedCall.arguments.action }
          : {}),
        ...(context.target === undefined ? {} : { target: context.target }),
        signal,
        registerAbortConfirmation: (confirmation) => {
          abortConfirmation = confirmation;
        },
        ...(context.verifyLease === undefined ? {} : { verifyLease: context.verifyLease }),
        ...(context.verifyWriteLease === undefined
          ? {}
          : { verifyWriteLease: context.verifyWriteLease }),
        ...(context.source === undefined ? {} : { source: context.source }),
        ...(context.source !== "runtime" ||
        call.name !== "file_system" ||
        context.lifecycleFileWrite === undefined
          ? {}
          : { lifecycleFileWrite: context.lifecycleFileWrite }),
        ...(context.subagentFileRefs === undefined
          ? {}
          : { subagentFileRefs: context.subagentFileRefs }),
        ...(context.subagentResourceRefs === undefined
          ? {}
          : { subagentResourceRefs: context.subagentResourceRefs }),
      };
      const execution = registered.execute(normalizedCall, toolContext).then((result) => {
        toolReturned = true;
        return this.normalizeResult ? this.normalizeResult(result, toolContext) : result;
      });
      void execution.catch(() => undefined);
      const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          const abortReason = signal.reason ?? new DOMException("Aborted", "AbortError");
          queueMicrotask(() => {
            const confirmation = abortConfirmation;
            if (confirmation === undefined) {
              reject(abortReason);
              return;
            }
            void confirmation.then(
              (failure) => reject(failure ?? abortReason),
              () =>
                reject(
                  domainError(
                    "UNCERTAIN_SIDE_EFFECT",
                    "工具取消未确认，操作结果可能未知；请检查页面状态后再继续，不要自动重试",
                    false,
                  ),
                ),
            );
          });
        };
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      const result = await Promise.race([execution, aborted]);
      if (signal.aborted) throw signal.reason;
      try {
        const receipt: unknown = JSON.parse(result.observation);
        if (
          receipt &&
          typeof receipt === "object" &&
          !Array.isArray(receipt) &&
          "ok" in receipt &&
          receipt.ok === false
        ) {
          const detail = receipt as { error?: unknown; code?: unknown };
          const message =
            typeof detail.error === "string"
              ? detail.error
              : detail.error &&
                  typeof detail.error === "object" &&
                  "message" in detail.error &&
                  typeof detail.error.message === "string"
                ? detail.error.message
                : "工具返回明确失败回执";
          return { ...result, ok: false, error: domainError("INTERNAL", message.slice(0, 8192)) };
        }
      } catch {
        /* Non-JSON observations remain ordinary tool receipts. */
      }
      return { ok: true, ...result, outputTrust: registered.definition.runtime.outputTrust };
    } catch (error) {
      const typed = DomainErrorSchema.safeParse(error);
      if (typed.success && typed.data.code === "UNCERTAIN_SIDE_EFFECT") {
        return { ok: false, error: typed.data };
      }
      if (timeout.signal.aborted) {
        const dialogRecovery =
          !toolReturned && context.target?.tabId !== undefined && this.onPageToolTimeout
            ? await this.onPageToolTimeout(context.target.tabId).catch(() => undefined)
            : undefined;
        const timeoutMessage = toolReturned
          ? "工具已返回结果，但结果交付超时；请检查原结果，勿自动重放原操作"
          : dialogRecovery?.dismissed
            ? `The tool execution timed out because a native browser dialog (${dialogRecovery.type ?? "beforeunload/confirm/alert"}) was blocking the page; the dialog has now been dismissed—take a fresh page_snapshot or retry.`
            : call.name === "page_snapshot"
              ? "The tool execution timed out (page DOM may be heavy or busy; retry page_snapshot with viewportOnly=true or a narrower selector, or use take_screenshot)"
              : "The tool execution timed out";
        return {
          ok: false,
          error: domainError("TOOL_TIMEOUT", timeoutMessage, true),
          ...(toolReturned
            ? {
                observation: JSON.stringify({
                  ok: false,
                  code: "tool_result_delivery_interrupted",
                  toolReturned: true,
                  retryRecommended: false,
                }),
              }
            : dialogRecovery?.dismissed
              ? {
                  observation: JSON.stringify({
                    ok: false,
                    code: "native_dialog_dismissed",
                    dialogType: dialogRecovery.type ?? "unknown",
                    ...(dialogRecovery.message ? { dialogMessage: dialogRecovery.message } : {}),
                  }),
                }
              : {}),
        };
      }
      if (
        context.signal?.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return {
          ok: false,
          error: domainError("ABORTED", "The tool execution was aborted", true),
          ...(toolReturned
            ? {
                observation: JSON.stringify({
                  ok: false,
                  code: "tool_result_delivery_interrupted",
                  toolReturned: true,
                  retryRecommended: false,
                }),
              }
            : {}),
        };
      }
      if (toolReturned) {
        return {
          ok: false,
          error: domainError(
            "UNCERTAIN_SIDE_EFFECT",
            "工具已返回结果，但结果处理失败；请核对原操作，不要自动重放",
            false,
          ),
          observation: JSON.stringify({
            ok: false,
            code: "tool_result_delivery_interrupted",
            toolReturned: true,
            retryRecommended: false,
          }),
        };
      }
      if (error instanceof RpcClientError) {
        const transportUnresponsive =
          error.code === "INTERNAL" || error.code === "TOOL_TIMEOUT" || !error.message.trim();
        return {
          ok: false,
          error: domainError(
            error.code,
            error.code === "STALE_TARGET"
              ? /遮挡|covered by|聚焦|视口|目标已变化/u.test(error.message)
                ? error.message
                : "页面文档已更新，请重新读取"
              : transportUnresponsive
                ? "页面暂时没有响应（可能正在加载或跳转），稍后可重试"
                : error.message,
            error.retryable,
          ),
        };
      }
      if (typed.success) return { ok: false, error: typed.data };
      if (error instanceof Error && error.name === "ToolValidationError")
        return { ok: false, error: toolValidationFailure(error) };
      if (
        error instanceof Error &&
        error.name === "ZodError" &&
        Array.isArray((error as unknown as { issues?: unknown }).issues)
      ) {
        const issues = (
          error as unknown as { issues: Array<{ path?: unknown[]; message?: string }> }
        ).issues
          .slice(0, 6)
          .map((issue) => {
            const path =
              Array.isArray(issue.path) && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
            return `${path}${issue.message ?? "参数格式不正确"}`;
          });
        return {
          ok: false,
          error: domainError("INVALID_MESSAGE", `工具参数校验失败：${issues.join("；")}`, false),
        };
      }
      return { ok: false, error: domainError("INTERNAL", formatUnhandledToolError(error), true) };
    } finally {
      clearTimeout(timer);
      if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
    }
  }
}

const UNHANDLED_TOOL_ERROR_MAX_CHARS = 240;

function formatUnhandledToolError(error: unknown): string {
  if (!(error instanceof Error)) return "The tool execution failed";
  const rawMessage = error.message.replace(/\s+/gu, " ").trim();
  if (!rawMessage) return "The tool execution failed";
  const sanitized = rawMessage
    .replace(/\b(Bearer|Basic)\s+[^\s'"]+/giu, "$1 [redacted]")
    .replace(
      /([?&](?:token|key|api_?key|secret|auth|password|passwd|sig|signature|access_token|refresh_token)=)[^&\s'"]+/giu,
      "$1[redacted]",
    );
  const label =
    error.name && error.name !== "Error" && !sanitized.startsWith(`${error.name}:`)
      ? `${error.name}: ${sanitized}`
      : sanitized;
  const bounded =
    label.length > UNHANDLED_TOOL_ERROR_MAX_CHARS
      ? `${label.slice(0, UNHANDLED_TOOL_ERROR_MAX_CHARS)}…`
      : label;
  return `The tool execution failed: ${bounded}`;
}
