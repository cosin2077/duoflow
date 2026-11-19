import { PRODUCT_NAME } from "@web-assist/brand";
import { domainError, type ToolCapability } from "@web-assist/contracts";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

export interface NativeBrowserToolDependencies {
  cookies: {
    getAll(details: BrowserCookieFilter): Promise<BrowserCookie[]>;
    set(details: BrowserCookieSetDetails): Promise<BrowserCookie | undefined>;
    remove(details: { url: string; name: string }): Promise<unknown>;
  };
  notifications: {
    getPermissionLevel?(): Promise<"granted" | "denied">;
    create(notificationId: string, options: BrowserNotificationCreateOptions): Promise<string>;
    clear(notificationId: string): Promise<boolean>;
  };
  clipboard: {
    writeText(text: string, signal?: AbortSignal): Promise<void>;
  };
  runtime: { getURL(path: string): string };
}

export interface BrowserNotificationCreateOptions {
  type: "basic";
  iconUrl: string;
  title: string;
  message: string;
  priority?: number;
}

export interface BrowserCookie {
  name?: unknown;
  value?: unknown;
  domain?: unknown;
  path?: unknown;
  session?: unknown;
  expirationDate?: unknown;
  httpOnly?: unknown;
  secure?: unknown;
}

export interface BrowserCookieFilter {
  domain?: string;
  name?: string;
}

export interface BrowserCookieSetDetails extends BrowserCookieFilter {
  url: string;
  name: string;
  value: string;
  path?: string;
  expirationDate?: number;
  httpOnly?: boolean;
  secure?: boolean;
}

const browserRead: ToolCapability = {
  scope: "browser",
  effect: "read",
  risk: "low",
  executor: "background",
  replay: "safe",
  permissions: ["cookies"],
};

const browserWrite = {
  scope: "browser",
  effect: "reversible-write",
  risk: "medium",
  executor: "background",
  replay: "reconcile",
  permissions: [] as string[],
  runtime: { outputTrust: "trusted-status", timeoutMs: 30_000, surfaces: ["agent"] },
} as const;

const cookieMutation = {
  scope: "browser",
  effect: "external-write",
  risk: "high",
  executor: "background",
  replay: "never",
  permissions: ["cookies"],
  runtime: { outputTrust: "trusted-status", timeoutMs: 30_000, surfaces: ["agent"] },
} as const;

const manageCookies = defineTool(
  "manage_cookies",
  "浏览器级 Cookie 管理；list 默认打码，reveal、set 和 delete 需要用户审批",
  objectParameters({
    action: { type: "string", enum: ["list", "set", "delete"] },
    domain: { type: "string" },
    name: { type: "string" },
    value: { type: "string" },
    url: { type: "string" },
    path: { type: "string" },
    expires: { type: "number" },
    httpOnly: { type: "boolean" },
    secure: { type: "boolean" },
    reveal: { type: "boolean" },
  }),
  cookieMutation,
);

function classifyCookieCapability(call: { arguments: Record<string, unknown> }): ToolCapability {
  const action = String(call.arguments.action ?? "list").toLowerCase();
  if (action === "list" && call.arguments.reveal !== true) return browserRead;
  return {
    ...manageCookies.capability,
    ...(action === "list" ? { effect: "read" as const } : {}),
  };
}

async function assertCookieWrite(context: ToolExecutionContext): Promise<void> {
  context.signal?.throwIfAborted();
  if (context.readOnly) throw domainError("PERMISSION_DENIED", "只读模式不能修改Cookie");
  const verify = context.verifyWriteLease ?? context.verifyLease;
  if (verify && !(await verify())) throw domainError("PERMISSION_DENIED", "Cookie修改租约已失效");
  context.signal?.throwIfAborted();
}

export function registerNativeBrowserTools(
  registry: ToolRegistry,
  dependencies: NativeBrowserToolDependencies,
): ToolRegistry {
  return registry
    .register(
      manageCookies,
      async (call, context) => {
        const args = call.arguments;
        const action = String(args.action ?? "list").toLowerCase();
        const sensitive = (action === "list" && args.reveal === true) || action !== "list";
        if (sensitive && context.approvalGranted !== true) {
          throw domainError("APPROVAL_REQUIRED", "Cookie 操作需要用户审批");
        }
        try {
          if (action === "list") {
            const details: BrowserCookieFilter = {};
            const domain = String(args.domain ?? "").trim();
            const name = String(args.name ?? "").trim();
            if (domain) details.domain = domain;
            if (name) details.name = name;
            const cookies = await dependencies.cookies.getAll(details);
            const reveal = args.reveal === true;
            const rows = cookies.slice(0, 100).map((cookie) => {
              const value = String(cookie.value ?? "");
              return {
                name: String(cookie.name ?? ""),
                value: reveal ? value : `••••（${value.length} 字符）`,
                domain: String(cookie.domain ?? ""),
                path: String(cookie.path ?? "/"),
                expires: cookie.session === true ? "（会话）" : Number(cookie.expirationDate ?? 0),
                httpOnly: cookie.httpOnly === true,
                secure: cookie.secure === true,
              };
            });
            return {
              observation: JSON.stringify({
                ok: true,
                action,
                count: cookies.length,
                truncated: cookies.length > 100,
                reveal,
                cookies: rows,
              }),
            };
          }
          if (action === "set") {
            const name = String(args.name ?? "").trim();
            if (!name || args.value === undefined || args.value === null) {
              return {
                observation: JSON.stringify({ ok: false, error: "set 需要 name 与 value" }),
              };
            }
            const url = normalizeHttpUrl(String(args.url ?? context.site));
            const details: BrowserCookieSetDetails = {
              url,
              name,
              value: String(args.value),
            };
            const domain = String(args.domain ?? "").trim();
            const path = String(args.path ?? "").trim();
            if (domain) details.domain = domain;
            if (path) details.path = path;
            if (typeof args.expires === "number" && Number.isFinite(args.expires)) {
              details.expirationDate = args.expires;
            }
            if (typeof args.httpOnly === "boolean") details.httpOnly = args.httpOnly;
            if (typeof args.secure === "boolean") details.secure = args.secure;
            await assertCookieWrite(context);
            const stored = await dependencies.cookies.set(details);
            if (!stored)
              return {
                observation: JSON.stringify({
                  ok: false,
                  code: "cookie_set_unconfirmed",
                  completionUnknown: true,
                  retryRecommended: false,
                  error: "浏览器未返回Cookie设置回执，请先核实状态，勿自动重放",
                }),
              };
            return { observation: JSON.stringify({ ok: true, action, set: name }) };
          }
          if (action === "delete") {
            const name = String(args.name ?? "").trim();
            if (!name) {
              return { observation: JSON.stringify({ ok: false, error: "delete 需要 name" }) };
            }
            const url = cookieRemovalUrl(args, context.site);
            await assertCookieWrite(context);
            await dependencies.cookies.remove({ url, name });
            return { observation: JSON.stringify({ ok: true, action, deleted: name }) };
          }
          return {
            observation: JSON.stringify({
              ok: false,
              error: `未知 action: ${action}（支持 list/set/delete）`,
            }),
          };
        } catch (error) {
          if (context.signal?.aborted) throw context.signal.reason;
          return {
            observation: JSON.stringify({
              ok: false,
              error: `Cookie 操作失败: ${error instanceof Error ? error.message : String(error)}`,
            }),
          };
        }
      },
      classifyCookieCapability,
      (call) => {
        const action = String(call.arguments.action ?? "list").toLowerCase();
        return (action === "list" && call.arguments.reveal === true) || action !== "list";
      },
      (call, context) => {
        const args = call.arguments;
        const action = String(args.action ?? "list").toLowerCase();
        if (action !== "list" && !String(args.name ?? "").trim())
          throw domainError("INVALID_MESSAGE", `${action}需要name`);
        if (action === "set" && args.value == null)
          throw domainError("INVALID_MESSAGE", "set需要value");
        if (action === "set") normalizeHttpUrl(String(args.url ?? context.site));
        if (action === "delete") cookieRemovalUrl(args, context.site);
      },
    )
    .register(
      defineTool(
        "notify_user",
        "发送系统级桌面通知，用于长任务完成或等待用户决策",
        objectParameters(
          {
            title: { type: "string", maxLength: 128 },
            text: { type: "string", minLength: 1, maxLength: 2000 },
          },
          ["text"],
        ),
        { ...browserWrite, permissions: ["notifications"] },
      ),
      async (call, context) => {
        const signal = context.signal;
        signal?.throwIfAborted();
        const title = String(call.arguments.title ?? "").trim() || PRODUCT_NAME;
        const text = String(call.arguments.text ?? "").trim();
        if (!text) return { observation: JSON.stringify({ ok: false, error: "缺少 text" }) };
        if (title.length > 128 || text.length > 2000) {
          return { observation: JSON.stringify({ ok: false, error: "通知内容过长" }) };
        }
        const notificationId = `web-assist.tool:${call.runId}:${call.id}`;
        try {
          const permission = await dependencies.notifications.getPermissionLevel?.();
          signal?.throwIfAborted();
          if (permission === "denied") {
            return {
              observation: JSON.stringify({
                ok: false,
                code: "notification_permission_denied",
                error: "系统通知权限已拒绝，请由用户在浏览器设置中开启",
              }),
            };
          }
          signal?.throwIfAborted();
          const clearOnAbort = () => {
            void dependencies.notifications.clear(notificationId).catch(() => false);
          };
          signal?.addEventListener("abort", clearOnAbort, { once: true });
          try {
            await dependencies.notifications.create(notificationId, {
              type: "basic",
              iconUrl: dependencies.runtime.getURL("icons/icon-128.png"),
              title,
              message: text,
              priority: 1,
            });
            if (signal?.aborted) {
              await dependencies.notifications.clear(notificationId).catch(() => false);
              signal.throwIfAborted();
            }
          } finally {
            signal?.removeEventListener("abort", clearOnAbort);
          }
          return {
            observation: JSON.stringify({
              ok: true,
              status: "submitted",
              notificationId,
              title,
              text,
              deliveryConfirmed: false,
              warning: "通知已提交，但系统未提供实际显示回执",
            }),
          };
        } catch (error) {
          if (signal?.aborted || (error instanceof Error && error.name === "AbortError"))
            throw error;
          return {
            observation: JSON.stringify({
              ok: false,
              error: `通知失败: ${error instanceof Error ? error.message : String(error)}`,
            }),
          };
        }
      },
    )
    .register(
      defineTool(
        "copy_text",
        "把文本写入系统剪贴板，不依赖当前页面焦点或站点剪贴板策略",
        objectParameters({ text: { type: "string", minLength: 1 } }, ["text"]),
        { ...browserWrite, permissions: ["offscreen", "clipboardWrite"] },
      ),
      async (call, context) => {
        const text = String(call.arguments.text ?? "");
        if (!text) return { observation: JSON.stringify({ ok: false, error: "缺少 text" }) };
        try {
          await dependencies.clipboard.writeText(text, context.signal);
          return { observation: JSON.stringify({ ok: true, length: text.length }) };
        } catch (error) {
          if (context.signal?.aborted) throw context.signal.reason;
          return {
            observation: JSON.stringify({
              ok: false,
              error: `复制失败: ${error instanceof Error ? error.message : String(error)}`,
            }),
          };
        }
      },
    );
}

function normalizeHttpUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Cookie URL 仅支持 http/https");
  }
  if (url.username || url.password) throw new Error("Cookie URL 不允许包含凭据");
  return url.href;
}

function cookieRemovalUrl(args: Record<string, unknown>, site: string): string {
  const explicit = String(args.url ?? "").trim();
  if (explicit) return normalizeHttpUrl(explicit);
  const domain = String(args.domain ?? "")
    .trim()
    .replace(/^\./, "");
  const url = new URL(domain ? `https://${domain}/` : normalizeHttpUrl(site));
  const path = String(args.path ?? "").trim();
  if (path) url.pathname = path.startsWith("/") ? path : `/${path}`;
  return url.href;
}
