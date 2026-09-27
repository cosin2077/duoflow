import type { LifecycleHookEvent } from "./lifecycle-hooks";

export const LIFECYCLE_HOOK_EXECUTION_REGISTRY = "__webAssistLifecycleHookExecutions";

export interface LifecycleHookMainWorldDescriptor {
  id: string;
  name: string;
  revision: number;
  scope: unknown;
  triggers: string[];
  timeoutMs: number;
}

export interface LifecycleHookRuntimeBridge {
  token: string;
  fetchToken: string;
}

export interface LifecycleHookExecutionEvent {
  type: LifecycleHookEvent["type"];
  url?: string | undefined;
  navigationId?: number | undefined;
  persisted?: boolean | undefined;
  addedRoots?:
    | Array<{ tagName: string; id?: string | undefined; className?: string | undefined }>
    | undefined;
}

/**
 * Generate the small MAIN-world adapter used by chrome.userScripts.execute.
 *
 * The adapter always resolves to a structured envelope. A rejected user hook
 * therefore cannot be mistaken for a successful RPC whose result is null.
 * The controller is registered on the page global so a later cancel injection
 * can abort the actual MAIN-world execution.
 */
export function lifecycleHookMainWorldCode(
  source: string,
  event: LifecycleHookExecutionEvent,
  documentId: string,
  executionId: string,
  hook: LifecycleHookMainWorldDescriptor,
  bridge?: LifecycleHookRuntimeBridge,
): string {
  const eventJson = JSON.stringify(event);
  const hookJson = JSON.stringify(hook);
  const documentIdJson = JSON.stringify(documentId);
  const executionIdJson = JSON.stringify(executionId);
  const registryKeyJson = JSON.stringify(LIFECYCLE_HOOK_EXECUTION_REGISTRY);
  const bridgeJson = JSON.stringify(bridge ?? null);
  return `(() => {
    const event = ${eventJson};
    const hook = (${source});
    const hookMeta = Object.freeze(${hookJson});
    const executionId = ${executionIdJson};
    const registryKey = ${registryKeyJson};
    const bridge = ${bridgeJson};
    const root = globalThis;
    const registry = root[registryKey] instanceof Map ? root[registryKey] : new Map();
    root[registryKey] = registry;
    const controller = new AbortController();
    const signal = controller.signal;
    registry.set(executionId, controller);
    let timeoutTimer;
    const timeout = new Promise((_, reject) => {
      timeoutTimer = setTimeout(() => {
        const error = new Error("生命周期 Hook 执行超时");
        controller.abort(error);
        reject(error);
      }, ${hook.timeoutMs});
    });
    const hookLogs = [];
    const log = (...args) => {
      let message;
      try { message = args.map((value) => String(value)).join(" ").slice(0, 1000); }
      catch { message = "[unserializable hook log]"; }
      if (hookLogs.length < 20) hookLogs.push(message);
      console.info("[web-assist] lifecycle hook", ...args);
    };
    const bridgeCall = async (operation, input) => {
      if (!bridge) throw new Error("Hook runtime capability is unavailable in MAIN world");
      if (signal.aborted) throw signal.reason || new Error("生命周期 Hook 已中止");
      const reply = await chrome.runtime.sendMessage({
        type: "web-assist.lifecycle-hook.call",
        token: bridge.token,
        operation,
        input,
      });
      if (!reply || reply.ok !== true) {
        const error = new Error(reply && reply.error && reply.error.message || "Lifecycle Hook runtime failed");
        error.code = reply && reply.error && reply.error.code || "INTERNAL";
        throw error;
      }
      if (signal.aborted) throw signal.reason || new Error("生命周期 Hook 已中止");
      return reply.value;
    };
    const encode = (bytes) => {
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      }
      return btoa(binary);
    };
    const decode = (value) => {
      const binary = atob(value);
      return Uint8Array.from(binary, (character) => character.charCodeAt(0));
    };
    const gmFetch = bridge ? async (input, init = {}) => {
      const request = input instanceof Request ? input : undefined;
      const url = request ? request.url : input instanceof URL ? input.href : String(input);
      const method = String(init.method || request && request.method || "GET").toUpperCase();
      const headers = [...new Headers(init.headers || (request && request.headers)).entries()];
      let body;
      const inputBody = init.body !== undefined && init.body !== null
        ? init.body
        : request && method !== "GET" && method !== "HEAD"
          ? await request.clone().arrayBuffer()
          : undefined;
      if (inputBody !== undefined && inputBody !== null) {
        if (typeof inputBody === "string") body = { encoding: "utf8", data: inputBody };
        else if (inputBody instanceof URLSearchParams) body = { encoding: "utf8", data: inputBody.toString() };
        else if (inputBody instanceof ArrayBuffer) body = { encoding: "base64", data: encode(new Uint8Array(inputBody)) };
        else if (ArrayBuffer.isView(inputBody)) body = { encoding: "base64", data: encode(new Uint8Array(inputBody.buffer, inputBody.byteOffset, inputBody.byteLength)) };
        else throw new TypeError("gmFetch body must be text, URLSearchParams, ArrayBuffer, or TypedArray");
      }
      const reply = await chrome.runtime.sendMessage({
        type: "web-assist.custom-tool.fetch",
        token: bridge.fetchToken,
        request: {
          url,
          method,
          headers,
          ...(body === undefined ? {} : { body }),
          ...(init.maxBytes === undefined ? {} : { maxBytes: init.maxBytes }),
          ...(init.timeoutMs === undefined ? {} : { timeoutMs: init.timeoutMs }),
        },
      });
      if (!reply || reply.ok !== true) {
        const error = new Error(reply && reply.error && reply.error.message || "gmFetch failed");
        error.code = reply && reply.error && reply.error.code || "INTERNAL";
        throw error;
      }
      const bytes = decode(reply.response.body.data);
      const responseBody = [204, 205, 304].includes(reply.response.status) ? null : bytes;
      return new Response(responseBody, {
        status: reply.response.status,
        statusText: reply.response.statusText,
        headers: reply.response.headers,
      });
    } : undefined;
    const storageApi = bridge ? Object.freeze({
      get: (key, fallback) => bridgeCall("storage.get", { key, ...(fallback === undefined ? {} : { fallback }) }),
      set: (key, value) => bridgeCall("storage.set", { key, value }),
      delete: (key) => bridgeCall("storage.delete", { key }),
      list: () => bridgeCall("storage.list", {}),
    }) : undefined;
    const sleep = (milliseconds) => new Promise((resolve, reject) => {
      const delay = Math.max(0, Number(milliseconds) || 0);
      if (signal.aborted) { reject(signal.reason || new Error("生命周期 Hook 已中止")); return; }
      const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, delay);
      const onAbort = () => { clearTimeout(timer); signal.removeEventListener("abort", onAbort); reject(signal.reason || new Error("生命周期 Hook 已中止")); };
      signal.addEventListener("abort", onAbort, { once: true });
    });
    const notify = async (details = {}) => {
      const text = String(details && (details.text ?? details.message) || "").trim();
      if (!text) return { ok: false, error: "缺少 text" };
      if (bridge) {
        return bridgeCall("notify", {
          title: String(details && details.title || "Web Assist").trim() || "Web Assist",
          text,
        });
      }
      const rawKind = details && details.kind;
      const kind = rawKind === "success" || rawKind === "error" ? rawKind : "info";
      const title = String(details && details.title || "Web Assist").trim() || "Web Assist";
      const detail = {
        type: "web-assist.shell.notify",
        message: text,
        kind,
        title,
        ...(details && details.timeout == null ? {} : { timeout: details.timeout }),
      };
      window.dispatchEvent(new CustomEvent("web-assist:shell-command", { detail }));
      return { ok: true, title, text, kind, ...(details && details.timeout == null ? {} : { timeout: details.timeout }) };
    };
    const unavailable = (name) => () => { throw new Error("Hook runtime." + name + " 在 MAIN world 执行器中不可用"); };
    const lifecycle = Object.freeze({
      event,
      trigger: event.type,
      documentId: ${documentIdJson},
      navigationId: event.navigationId || 0,
      signal,
      isAborted: () => signal.aborted,
      isCurrent: () => !signal.aborted,
    });
    const pageFetch = window.fetch && window.fetch.bind(window);
    const runtime = Object.freeze({
      version: 1,
      kind: "web-assist-lifecycle-hook",
      capabilities: bridge
        ? ["page", "lifecycle", "log", "sleep", "fetch", "gm", "notify", "storage"]
        : ["page", "lifecycle", "log", "sleep", "fetch", "notify"],
      hook: hookMeta,
      page: Object.freeze({ document, window, pageWindow: window, location: window.location }),
      lifecycle,
      event,
      signal,
      log,
      sleep,
      fetch: Object.freeze({ page: pageFetch, gm: gmFetch || pageFetch }),
      gm: Object.freeze({
        notification: notify,
        fetch: gmFetch || pageFetch,
        storage: storageApi,
        getValue: storageApi ? storageApi.get : unavailable("gm.getValue"),
        setValue: storageApi ? storageApi.set : unavailable("gm.setValue"),
        deleteValue: storageApi ? storageApi.delete : unavailable("gm.deleteValue"),
        listValues: storageApi ? storageApi.list : unavailable("gm.listValues"),
        openInTab: unavailable("gm.openInTab"),
        download: unavailable("gm.download"),
        setClipboard: unavailable("gm.setClipboard"),
      }),
      notify,
      storage: storageApi,
      tools: Object.freeze({}),
      callTool: unavailable("callTool"),
    });
    const finish = () => {
      clearTimeout(timeoutTimer);
      if (registry.get(executionId) === controller) registry.delete(executionId);
      if (registry.size === 0 && root[registryKey] === registry) delete root[registryKey];
    };
    return Promise.race([
      Promise.resolve().then(() => hook({
        document,
        window,
        pageWindow: window,
        location: window.location,
        url: event.url || window.location.href,
        origin: window.location.origin,
        hook: hookMeta,
        lifecycle,
        event,
        signal,
        abortSignal: signal,
        log: runtime.log,
        sleep,
        fetch: pageFetch,
        pageFetch,
        gmFetch: gmFetch || pageFetch,
        notify,
        systemNotify: notify,
        gm: runtime.gm,
        runtime,
        tools: runtime.tools,
        callTool: runtime.callTool,
      })),
      timeout,
    ]).then((value) => ({
      __webAssistLifecycleHookExecution: 1,
      executionId,
      ok: true,
      value,
      logs: hookLogs,
    })).catch((error) => ({
      __webAssistLifecycleHookExecution: 1,
      executionId,
      ok: false,
      error: {
        name: String(error && error.name || "Error"),
        message: String(error && error.message || error).slice(0, 1000),
      },
      logs: hookLogs,
    })).finally(finish);
  })()`;
}

export function lifecycleHookCancelMainWorldCode(executionId: string): string {
  const executionIdJson = JSON.stringify(executionId);
  const registryKeyJson = JSON.stringify(LIFECYCLE_HOOK_EXECUTION_REGISTRY);
  return `(() => {
    const registry = globalThis[${registryKeyJson}];
    const controller = registry instanceof Map ? registry.get(${executionIdJson}) : undefined;
    if (!controller) return { cancelled: false };
    controller.abort(new Error("生命周期 Hook 已中止"));
    return { cancelled: true };
  })()`;
}
