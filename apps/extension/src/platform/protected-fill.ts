import type { PageTarget } from "@web-assist/contracts";
import { z } from "zod";
import { resolveUserPasswordTarget } from "../content/password-target";

export const PROTECTED_FIELD_FILL_MESSAGE = "wa.protected-field.fill" as const;
export const PROTECTED_FILLED_ATTRIBUTE = "data-wa-protected-filled" as const;

/**
 * Forward-compatible opaque handle for Local Secret Vault entries.
 * Models and transcripts only ever see this metadata; plaintext values stay inside trusted storage
 * and are delivered directly to the target document via `fillProtectedFieldsInTab`.
 */
export const ProtectedSecretReferenceSchema = z
  .object({
    secretRef: z.string().min(1).max(128),
    label: z.string().min(1).max(160),
    allowedOrigins: z.array(z.string().min(1).max(256)).min(1).max(32),
  })
  .strict();

export type ProtectedSecretReference = z.infer<typeof ProtectedSecretReferenceSchema>;

export interface ProtectedFieldFillTarget {
  fieldId: string;
  selector: string;
}

export interface ProtectedFieldFillEntry extends ProtectedFieldFillTarget {
  value: string;
}

export const ProtectedFieldFillRequestSchema = z
  .object({
    type: z.literal(PROTECTED_FIELD_FILL_MESSAGE),
    expectedUrl: z.string().url().max(4_096),
    fields: z
      .array(
        z
          .object({
            fieldId: z.string().min(1).max(128),
            selector: z.string().min(1).max(2_048),
            value: z.string().max(4_096),
          })
          .strict(),
      )
      .min(1)
      .max(8),
  })
  .strict();

export type ProtectedFieldFillRequest = z.infer<typeof ProtectedFieldFillRequestSchema>;

export const ProtectedFieldFillResponseSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      filled: z.array(z.string().min(1).max(128)).max(8),
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      error: z.string().min(1).max(500),
    })
    .strict(),
]);

export type ProtectedFieldFillResponse = z.infer<typeof ProtectedFieldFillResponseSchema>;

/**
 * Runs inside the target page's ISOLATED content script (or directly in-page).
 * Validates document URL + unique visible password input targets, fills them via the native
 * HTMLInputElement value setter, marks each filled control for redaction, and returns only field IDs.
 */
export function executeProtectedFieldFill(
  doc: Document,
  expectedUrl: string,
  fields: readonly ProtectedFieldFillEntry[],
): ProtectedFieldFillResponse {
  const currentHref = doc.defaultView?.location?.href;
  if (!currentHref || currentHref !== expectedUrl) {
    return { ok: false, error: "密码目标页面已变化，请重新提问" };
  }
  const resolved = new Map<string, { target: HTMLInputElement; value: string; selector: string }>();
  try {
    for (const field of fields) {
      const target = resolveUserPasswordTarget(doc, field.selector);
      if ([...resolved.values()].some((existing) => existing.target === target)) {
        return { ok: false, error: "多个密码字段不能填写同一目标" };
      }
      resolved.set(field.fieldId, { target, value: field.value, selector: field.selector });
    }
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!setter) {
      return { ok: false, error: "密码填写不可用" };
    }
    const filled: string[] = [];
    for (const [fieldId, item] of resolved) {
      if (resolveUserPasswordTarget(doc, item.selector) !== item.target) {
        return { ok: false, error: "密码目标在填写前发生变化" };
      }
      setter.call(item.target, item.value);
      item.target.setAttribute(PROTECTED_FILLED_ATTRIBUTE, "true");
      item.target.dispatchEvent(new Event("input", { bubbles: true }));
      item.target.dispatchEvent(new Event("change", { bubbles: true }));
      if (
        resolveUserPasswordTarget(doc, item.selector) !== item.target ||
        item.target.value !== item.value
      ) {
        return { ok: false, error: "密码目标在填写期间发生变化" };
      }
      filled.push(fieldId);
    }
    for (const [, item] of resolved) {
      if (
        resolveUserPasswordTarget(doc, item.selector) !== item.target ||
        item.target.value !== item.value
      ) {
        return { ok: false, error: "密码目标在最终确认前发生变化" };
      }
    }
    return { ok: true, filled };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "密码填写失败，请重试",
    };
  } finally {
    resolved.clear();
  }
}

/**
 * Direct Side Panel -> target page ISOLATED content script protected fill.
 * Bypasses Service Worker persistence, conversation storage, and LLM context completely.
 */
export async function fillProtectedFieldsInTab(
  target: PageTarget,
  fields: readonly ProtectedFieldFillEntry[],
): Promise<string[]> {
  if (!target.url || !target.documentId) {
    throw new Error("密码目标页面已变化，请重新提问");
  }
  if (typeof chrome === "undefined" || !chrome.tabs?.sendMessage) {
    throw new Error("当前环境无法直接向目标网页写入受保护字段");
  }
  const payload: ProtectedFieldFillRequest = {
    type: PROTECTED_FIELD_FILL_MESSAGE,
    expectedUrl: target.url,
    fields: fields.map((field) => ({
      fieldId: field.fieldId,
      selector: field.selector,
      value: field.value,
    })),
  };
  const sendOptions: chrome.tabs.MessageSendOptions = {
    frameId: target.frameId ?? 0,
    ...(target.chromeDocumentId ? { documentId: target.chromeDocumentId } : {}),
  };
  let rawResponse: unknown;
  try {
    rawResponse = await chrome.tabs.sendMessage(target.tabId, payload, sendOptions);
  } catch {
    throw new Error("无法连接目标网页完成密码填写，请确认页面未关闭或刷新");
  } finally {
    for (const item of payload.fields) item.value = "";
  }
  const parsed = ProtectedFieldFillResponseSchema.safeParse(rawResponse);
  if (!parsed.success) {
    throw new Error("目标网页未确认密码填写结果，请重试");
  }
  if (!parsed.data.ok) {
    throw new Error(parsed.data.error);
  }
  return parsed.data.filled;
}
