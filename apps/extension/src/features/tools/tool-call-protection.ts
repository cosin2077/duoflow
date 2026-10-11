import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  domainError,
  type SettingsSnapshot,
  type ToolCall,
  ToolCallSchema,
} from "@web-assist/contracts";

import { extensionRevision } from "../agent/extension-source-protection";
import { sanitizeReflectionData } from "../agent/reflection-log";
import { projectExtensionCallArguments } from "./extension-call-protection";
import type { SessionStorageArea } from "./grants";

const STORAGE_PREFIX = "web-assist.tool-call-arguments.";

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
  const headers = protectedHeaders(call);
  if (headers === undefined) return call.arguments;
  const { headers: _, ...visible } = call.arguments;
  const headerNames =
    headers !== null && typeof headers === "object" && !Array.isArray(headers)
      ? Object.keys(headers as Record<string, unknown>)
      : [];
  return { ...visible, headerNames };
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
      const headers = protectedHeaders(call);
      if (headers === undefined) return call;
      await storage.set({ [storageKey(call.id)]: headers });
      return ToolCallSchema.parse({ ...call, arguments: redactArguments(call) });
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
