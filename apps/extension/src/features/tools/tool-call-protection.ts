import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  domainError,
  type SettingsSnapshot,
  type ToolCall,
  ToolCallSchema,
} from "@duoflow/contracts";

import { extensionRevision } from "../agent/extension-source-protection";
import { sanitizeReflectionData } from "../agent/reflection-log";
import { projectExtensionCallArguments } from "./extension-call-protection";
import type { SessionStorageArea } from "./grants";

const STORAGE_PREFIX = "duoflow.tool-call-arguments.";
const SENSITIVE_ARGUMENT_KEY =
  /(?:authorization|cookie|password|passwd|secret|token|credential|api[_-]?key|private[_-]?key|approval(?:[_-]?id)?|commandhash)/iu;
const NON_SECRET_TOKEN_METRIC_KEY =
  /^(?:(?:max|min|input|output|prompt|completion|total|cached|cache|read|write|reasoning|context|budget|reserve)[_-]?)*tokens$|^token[_-]?(?:count|limit|budget|reserve|threshold|window)s?$/iu;

function isSensitiveArgumentKey(key: string, value: unknown): boolean {
  if (!SENSITIVE_ARGUMENT_KEY.test(key)) return false;
  if (typeof value === "number" && NON_SECRET_TOKEN_METRIC_KEY.test(key)) return false;
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function redactNestedArgument(value: unknown, key = "", depth = 0): unknown {
  if (depth > 12) return "[结构过深]";
  if (isSensitiveArgumentKey(key, value)) return "[已脱敏]";
  if (/^headers?$/iu.test(key)) return "[请求头已隐藏]";
  if (Array.isArray(value)) return value.map((item) => redactNestedArgument(item, "", depth + 1));
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([childKey, child]) => [
        childKey,
        redactNestedArgument(child, childKey, depth + 1),
      ]),
    );
  }
  return value;
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

function storageKey(toolCallId: ToolCall["id"]): string {
  return `${STORAGE_PREFIX}${toolCallId}`;
}

function protectedHeaders(call: Pick<ToolCall, "name" | "arguments">): unknown {
  if (call.name !== "download_file" && call.name !== "llm_process") return undefined;
  const arguments_ = call.arguments;
  if (call.name === "llm_process") {
    return Object.hasOwn(arguments_, "headers") ? arguments_.headers : undefined;
  }
  const headers = arguments_.headers;
  if (headers === null || typeof headers !== "object" || Array.isArray(headers)) return undefined;
  const filtered = Object.fromEntries(
    Object.entries(headers).filter(
      ([name, value]) =>
        name.trim() && (call.name === "llm_process" || (value != null && String(value).trim())),
    ),
  );
  return Object.keys(filtered).length === 0 ? undefined : filtered;
}

function redactArguments(
  call: Pick<ToolCall, "name" | "arguments">,
  settings?: SettingsSnapshot,
): Record<string, unknown> {
  if (call.name === "record_reflection") {
    try {
      return sanitizeReflectionData(call.arguments, settings) as Record<string, unknown>;
    } catch {
      return { omitted: "反思参数无法完整脱敏" };
    }
  }
  const extension = projectExtensionCallArguments(call.name, call.arguments);
  if (extension) return extension;
  const recorded = { ...call.arguments };
  if (Object.hasOwn(recorded, "headers")) {
    const rawHeaders = recorded.headers;
    const headers = protectedHeaders(call);
    delete recorded.headers;
    const names =
      headers !== undefined &&
      headers !== null &&
      typeof headers === "object" &&
      !Array.isArray(headers)
        ? Object.keys(headers as Record<string, unknown>)
        : isRecord(rawHeaders)
          ? Object.keys(rawHeaders)
          : [];
    if (names.length > 0) recorded.headerNames = names;
  }
  return redactNestedArgument(recorded) as Record<string, unknown>;
}

export function createSessionToolCallProtection(
  storage: SessionStorageArea,
  getSettings?: () => SettingsSnapshot | undefined,
) {
  return {
    async protect(call: ToolCall): Promise<ToolCall> {
      if (call.name === "record_reflection")
        return ToolCallSchema.parse({ ...call, arguments: redactArguments(call, getSettings?.()) });
      const visible = projectExtensionCallArguments(call.name, call.arguments);
      if (visible) {
        if (call.arguments.protectedArguments !== true)
          await storage.set({
            [storageKey(call.id)]: {
              kind: "extension",
              name: call.name,
              runId: call.runId,
              arguments: call.arguments,
              visible,
            },
          });
        return ToolCallSchema.parse({ ...call, arguments: visible });
      }
      const redacted = redactArguments(call);
      if (sameJsonValue(redacted, call.arguments)) return call;
      const headers = protectedHeaders(call);
      if (headers !== undefined) {
        const rawWithoutHeaders = { ...call.arguments };
        delete rawWithoutHeaders.headers;
        delete rawWithoutHeaders.headerNames;
        const visibleWithoutHeaders = { ...redacted };
        delete visibleWithoutHeaders.headerNames;
        if (sameJsonValue(rawWithoutHeaders, visibleWithoutHeaders)) {
          await storage.set({ [storageKey(call.id)]: headers });
          return ToolCallSchema.parse({ ...call, arguments: redacted });
        }
      }
      const protectedVisible = { ...redacted, protectedArguments: true };
      await storage.set({
        [storageKey(call.id)]: {
          kind: "tool-arguments",
          name: call.name,
          runId: call.runId,
          arguments: call.arguments,
          visible: protectedVisible,
        },
      });
      return ToolCallSchema.parse({ ...call, arguments: protectedVisible });
    },

    async restore(call: ToolCall): Promise<ToolCall> {
      if (
        call.arguments.protectedArguments === true &&
        projectExtensionCallArguments(call.name, call.arguments)
      ) {
        const stored = (await storage.get(storageKey(call.id)))[storageKey(call.id)];
        if (
          !stored ||
          typeof stored !== "object" ||
          !("kind" in stored) ||
          stored.kind !== "extension" ||
          !("name" in stored) ||
          stored.name !== call.name ||
          !("runId" in stored) ||
          stored.runId !== call.runId ||
          !("visible" in stored) ||
          (await extensionRevision(stored.visible)) !== (await extensionRevision(call.arguments)) ||
          !("arguments" in stored)
        )
          throw domainError(
            "INVALID_CONFIGURATION",
            "受保护扩展参数已过期或被修改，请重新发起调用",
          );
        return ToolCallSchema.parse({ ...call, arguments: stored.arguments });
      }
      if (call.arguments.protectedArguments === true) {
        const key = storageKey(call.id);
        const stored = (await storage.get(key))[key];
        if (
          !isRecord(stored) ||
          stored.kind !== "tool-arguments" ||
          stored.name !== call.name ||
          stored.runId !== call.runId ||
          !isRecord(stored.visible) ||
          !isRecord(stored.arguments) ||
          (await extensionRevision(stored.visible)) !== (await extensionRevision(call.arguments))
        ) {
          throw domainError(
            "INVALID_CONFIGURATION",
            "受保护的工具参数已过期或被修改，请重新发起调用",
          );
        }
        return ToolCallSchema.parse({ ...call, arguments: stored.arguments });
      }
      if (
        (call.name !== "download_file" && call.name !== "llm_process") ||
        !Array.isArray(call.arguments.headerNames) ||
        call.arguments.headers !== undefined
      ) {
        return call;
      }
      const key = storageKey(call.id);
      const stored = (await storage.get(key))[key];
      if (call.name === "llm_process") {
        if (stored === undefined) {
          throw domainError("INVALID_CONFIGURATION", "受保护的 LLM headers 已过期，请重新发起调用");
        }
        const { headerNames: _, ...arguments_ } = call.arguments;
        return ToolCallSchema.parse({ ...call, arguments: { ...arguments_, headers: stored } });
      }
      if (stored === null || typeof stored !== "object" || Array.isArray(stored)) {
        throw domainError("INVALID_CONFIGURATION", "受保护的下载请求参数已过期，请重新发起下载");
      }
      const { headerNames: _, ...arguments_ } = call.arguments;
      return ToolCallSchema.parse({ ...call, arguments: { ...arguments_, headers: stored } });
    },

    sanitizeMessage(message: CanonicalMessage): CanonicalMessage {
      if (message.toolCalls === undefined && message.unexecutedToolCalls === undefined)
        return message;
      return CanonicalMessageSchema.parse({
        ...message,
        ...(message.unexecutedToolCalls === undefined
          ? {}
          : {
              unexecutedToolCalls: message.unexecutedToolCalls.map((call) => ({
                ...call,
                arguments:
                  typeof call.arguments === "object" &&
                  call.arguments !== null &&
                  !Array.isArray(call.arguments)
                    ? redactArguments(
                        {
                          name: call.name,
                          arguments: call.arguments as Record<string, unknown>,
                        },
                        getSettings?.(),
                      )
                    : call.arguments,
              })),
            }),
        ...(message.toolCalls === undefined
          ? {}
          : {
              toolCalls: message.toolCalls.map((call) => ({
                ...call,
                arguments: redactArguments(call, getSettings?.()),
              })),
            }),
      });
    },

    clear(toolCallId: ToolCall["id"]): Promise<void> {
      return storage.remove(storageKey(toolCallId));
    },
  };
}
