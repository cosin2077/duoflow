import { domainError, isImageToolObservation, RunIdSchema } from "@web-assist/contracts";
import { z } from "zod";
import { awaitSignal } from "../../platform/async/await-signal";
import type { UserScriptExecutor } from "../enhanced-control/user-scripts";
import type { ToolExecutionContext, ToolExecutionResult } from "../tools/registry";
import { assertManagementWrite } from "./extension-management-tools";
import { extensionRevision } from "./extension-source-protection";
import {
  lifecycleHookCancelMainWorldCode,
  lifecycleHookMainWorldCode,
} from "./lifecycle-hook-main-world";
import type { LifecycleHookRuntimeBroker } from "./lifecycle-hook-runtime";
import type { LifecycleHook } from "./lifecycle-hooks";
import type { PrivilegedCustomToolFetchGrantIssuer } from "./privileged-custom-tool-fetch";

const receiptSchema = z
  .object({
    __webAssistLifecycleHookExecution: z.literal(1),
    ok: z.boolean(),
    value: z.unknown().optional(),
    error: z.object({ message: z.string().optional() }).passthrough().optional(),
  })
  .passthrough();
interface CallableScriptExecutorOptions {
  executor: Pick<UserScriptExecutor, "execute">;
  runtime: Pick<LifecycleHookRuntimeBroker, "issue">;
  fetchBroker: PrivilegedCustomToolFetchGrantIssuer;
  blockedTools: ReadonlySet<string>;
  validateTarget(
    context: ToolExecutionContext,
  ): Promise<
    NonNullable<ToolExecutionContext["target"]> & { documentId: string; chromeDocumentId: string }
  >;
  readCurrent(
    hook: LifecycleHook,
    args: Record<string, unknown>,
    context: ToolExecutionContext,
  ): Promise<LifecycleHook>;
  readResources(source: string): Promise<string | undefined>;
  cancel?(input: {
    code: string;
    world: "MAIN" | "USER_SCRIPT";
    worldId?: string;
    tabId: number;
    documentId: string;
  }): Promise<unknown>;
}

export function createCallableScriptExecutor(options: CallableScriptExecutorOptions) {
  return async (
    hook: LifecycleHook,
    args: Record<string, unknown>,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> => {
    context.signal?.throwIfAborted();
    const world = hook.executionWorld;
    const worldId = world === "USER_SCRIPT" ? `wa-callable-${crypto.randomUUID()}` : undefined;
    const controller = new AbortController();
    const signal = context.signal
      ? AbortSignal.any([context.signal, controller.signal])
      : controller.signal;
    const timer = setTimeout(
      () => controller.abort(new DOMException("可调用函数执行超时", "TimeoutError")),
      hook.options.timeoutMs,
    );
    let runtimeGrant: ReturnType<LifecycleHookRuntimeBroker["issue"]> | undefined;
    let fetchGrant: ReturnType<PrivilegedCustomToolFetchGrantIssuer["issue"]> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const boundedContext = { ...context, signal };
      const target = await awaitSignal(options.validateTarget(boundedContext), signal);
      signal.throwIfAborted();
      const runId = RunIdSchema.parse(context.parentRunId);
      const executionId = `callable_${crypto.randomUUID()}`;
      const resourceText = await awaitSignal(options.readResources(hook.source), signal);
      signal.throwIfAborted();
      const capabilityTarget = {
        tabId: target.tabId,
        frameId: target.frameId,
        documentId: target.chromeDocumentId,
        origin: new URL(context.site).origin,
      };
      if (world === "USER_SCRIPT") {
        runtimeGrant = options.runtime.issue({
          hookId: hook.id,
          hookName: hook.name,
          revision: hook.revision,
          target: capabilityTarget,
          ...(context.parentRunId === undefined ? {} : { parentRunId: context.parentRunId }),
          ...(context.toolCallId === undefined ? {} : { parentToolCallId: context.toolCallId }),
          ...(context.conversationId === undefined
            ? {}
            : { stateConversationId: context.conversationId }),
          allowedToolNames: hook.allowedToolNames.filter((name) => !options.blockedTools.has(name)),
        });
        await awaitSignal(runtimeGrant.ready, signal);
        signal.throwIfAborted();
        fetchGrant = options.fetchBroker.issue({
          runId,
          target: { ...capabilityTarget, chromeDocumentId: target.chromeDocumentId },
          connectOrigins: hook.connectOrigins,
          ...(context.conversationId === undefined
            ? {}
            : { conversationId: context.conversationId }),
          signal,
        });
      }
      const current = await awaitSignal(options.readCurrent(hook, args, boundedContext), signal);
      if ((await extensionRevision(current)) !== (await extensionRevision(hook)))
        throw domainError("STALE_TARGET", "函数在准备执行期间发生变化，请重新审批");
      await awaitSignal(options.validateTarget(boundedContext), signal);
      signal.throwIfAborted();
      const code = lifecycleHookMainWorldCode(
        hook.source,
        { type: "run_now", url: context.site },
        target.documentId,
        executionId,
        {
          id: hook.id,
          name: hook.name,
          type: hook.type ?? "lifecycle",
          revision: hook.revision,
          scope: hook.scope,
          triggers: [],
          timeoutMs: hook.options.timeoutMs,
          allowedToolNames: hook.allowedToolNames.filter((name) => !options.blockedTools.has(name)),
        },
        runtimeGrant && fetchGrant
          ? { token: runtimeGrant.token, fetchToken: fetchGrant.token }
          : undefined,
        resourceText,
        args,
      );
      const abort = new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          runtimeGrant?.revoke();
          fetchGrant?.revoke();
          void options
            .cancel?.({
              code: lifecycleHookCancelMainWorldCode(executionId),
              world,
              ...(worldId === undefined ? {} : { worldId }),
              tabId: target.tabId,
              documentId: target.chromeDocumentId,
            })
            .catch(() => undefined);
          reject(signal.reason ?? new DOMException("可调用函数已中止", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      const execution = options.executor.execute(
        { code, world, ...(worldId === undefined ? {} : { worldId, messaging: true }) },
        {
          runId,
          site: context.site,
          target,
          approvalGranted: context.approvalGranted === true,
          signal,
          beforeInject: async () => {
            await awaitSignal(assertManagementWrite(boundedContext), signal);
            await awaitSignal(options.validateTarget(boundedContext), signal);
            const latest = await awaitSignal(
              options.readCurrent(hook, args, boundedContext),
              signal,
            );
            if ((await extensionRevision(latest)) !== (await extensionRevision(hook)))
              throw domainError("STALE_TARGET", "函数在注入前发生变化，请重新审批");
            await awaitSignal(options.validateTarget(boundedContext), signal);
            await awaitSignal(assertManagementWrite(boundedContext), signal);
            signal.throwIfAborted();
          },
        },
      );
      void execution.catch(() => undefined);
      const response = await Promise.race([execution, abort]);
      const receipt = receiptSchema.parse(JSON.parse(response.observation));
      signal.throwIfAborted();
      if (!receipt.ok) throw domainError("INTERNAL", "可调用函数执行失败");
      const value = z
        .json()
        .parse(hook.type !== "callable" && receipt.value === undefined ? null : receipt.value);
      const observation = JSON.stringify({
        ok: true,
        id: hook.id,
        revision: hook.revision,
        result: value,
      });
      if (
        new TextEncoder().encode(observation).byteLength > 200_000 &&
        !isImageToolObservation(observation)
      )
        throw domainError("QUOTA_EXCEEDED", "可调用函数返回值超过200000字节");
      return {
        observation,
        assetConnectOrigins: [new URL(context.site).origin, ...hook.connectOrigins],
      };
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener("abort", onAbort);
      runtimeGrant?.revoke();
      fetchGrant?.revoke();
    }
  };
}
