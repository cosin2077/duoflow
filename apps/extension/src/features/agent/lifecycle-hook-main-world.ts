import type { LifecycleHookEvent } from "./lifecycle-hooks";

export const LIFECYCLE_HOOK_EXECUTION_REGISTRY = "__webAssistLifecycleHookExecutions";

export interface LifecycleHookMainWorldDescriptor {
  id: string;
  name: string;
  revision: number;
  scope: unknown;
  triggers: string[];
  timeoutMs: number;
  allowedToolNames?: string[];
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
      const requestId = crypto.randomUUID();
      const requestSignal = init.signal && signal
        ? AbortSignal.any([signal, init.signal])
        : init.signal || signal;
      if (requestSignal && requestSignal.aborted) throw requestSignal.reason || new Error("请求已中止");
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
      const abortRequest = () => {
        void chrome.runtime.sendMessage({
          type: "web-assist.custom-tool.fetch.cancel",
          token: bridge.fetchToken,
          requestId,
        }).catch(() => undefined);
      };
      requestSignal && requestSignal.addEventListener("abort", abortRequest, { once: true });
      if (requestSignal && requestSignal.aborted) abortRequest();
      let reply;
      try {
        reply = await chrome.runtime.sendMessage({
          type: "web-assist.custom-tool.fetch",
          token: bridge.fetchToken,
          requestId,
          request: {
            url,
            method,
            headers,
            ...(body === undefined ? {} : { body }),
            ...(init.maxBytes === undefined ? {} : { maxBytes: init.maxBytes }),
            ...(init.timeoutMs === undefined ? {} : { timeoutMs: init.timeoutMs }),
          },
        });
      } finally {
        requestSignal && requestSignal.removeEventListener("abort", abortRequest);
      }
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
    const callTool = (name, args = {}) => bridgeCall("tools.call", { name, args });
    const toolValue = async (name, args = {}) => {
      const result = await callTool(name, args);
      if (result && result.ok === false) {
        const error = new Error(result.error && result.error.message || "Lifecycle Hook tool failed");
        error.code = result.error && result.error.code || "INTERNAL";
        throw error;
      }
      if (result && typeof result.observation === "string") {
        try { return JSON.parse(result.observation); }
        catch { return result.observation; }
      }
      return result;
    };
    const gmCookie = Object.freeze({
      list: async (details = {}) => {
        const filter = { ...details };
        if (filter.url && !filter.domain) {
          try { filter.domain = new URL(String(filter.url)).hostname; }
          catch { throw new TypeError("Cookie URL 无效"); }
        }
        delete filter.url;
        const result = await toolValue("manage_cookies", { ...filter, action: "list", reveal: true });
        if (result && result.truncated) throw new Error("Cookie 数量超过扩展单次返回上限；请添加 domain/name 过滤条件");
        return Array.isArray(result && result.cookies) ? result.cookies : [];
      },
      set: (details = {}) => {
        const { expirationDate, ...rest } = details;
        return toolValue("manage_cookies", {
          ...rest,
          ...(expirationDate === undefined ? {} : { expires: expirationDate }),
          action: "set",
        });
      },
      delete: (details = {}) => toolValue("manage_cookies", { ...details, action: "delete" }),
    });
    const gmOpenInTab = async (value, options = {}) => {
      const input = value && typeof value === "object" ? value : { ...options, url: String(value || "") };
      const result = await toolValue("browser_tab_open", {
        ...(input.url === undefined ? {} : { url: String(input.url) }),
        ...(input.active === undefined ? {} : { active: input.active === true }),
        ...(input.window_id === undefined ? {} : { window_id: input.window_id }),
      });
      const tab = result && typeof result === "object" ? result.tab : undefined;
      const tabId = Number(tab && tab.id);
      return {
        ...(tab && typeof tab === "object" ? tab : {}),
        ...(Number.isInteger(tabId) ? {
          close: () => toolValue("browser_tabs_close", { tab_ids: [tabId] }),
          focus: () => toolValue("browser_tab_update", { action: "activate", tab_id: tabId }),
        } : {}),
      };
    };
    const gmDownload = (value, name) => {
      const input = value && typeof value === "object" ? value : { url: String(value || ""), filename: name };
      return toolValue("download_file", {
        url: String(input.url || ""),
        ...(input.name === undefined && input.filename === undefined ? {} : { filename: String(input.filename || input.name) }),
        ...(input.saveAs === undefined ? {} : { saveAs: input.saveAs === true }),
        ...(input.conflictAction === undefined ? {} : { conflictAction: input.conflictAction }),
        ...(input.headers === undefined ? {} : { headers: input.headers }),
      });
    };
    const gmSetClipboard = (text, info = {}) => {
      const format = typeof info === "string" ? info : String(info && info.type || "text");
      if (format !== "text") throw new Error("Chrome 扩展剪贴板桥目前只支持 text 格式");
      return toolValue("copy_text", { text: String(text ?? "") });
    };
    const xmlHttpRequest = (details = {}) => {
      const controller = new AbortController();
      const url = String(details.url || "");
      const method = String(details.method || "GET").toUpperCase();
      const timeoutMs = Math.max(0, Number(details.timeout) || 0);
      const timer = timeoutMs ? setTimeout(() => controller.abort(new Error("GM_xmlhttpRequest timed out")), timeoutMs) : undefined;
      const request = gmFetch
        ? gmFetch(url, { method, headers: details.headers, body: details.data, signal: controller.signal })
        : Promise.reject(new Error("Hook runtime.gm.xmlHttpRequest 需要已授权的 gmFetch"));
      const promise = request.then(async (response) => {
        let responseValue;
        if (details.responseType === "json") responseValue = await response.json();
        else if (details.responseType === "blob") responseValue = await response.blob();
        else if (details.responseType === "arraybuffer") responseValue = await response.arrayBuffer();
        else responseValue = await response.text();
        const responseHeaders = [...response.headers.entries()].map(([key, value]) => key + ": " + value).join("\\r\\n");
        const result = {
          status: response.status,
          statusText: response.statusText,
          response: responseValue,
          responseText: typeof responseValue === "string" ? responseValue : "",
          responseHeaders,
          finalUrl: response.url || url,
          readyState: 4,
        };
        details.onload?.(result);
        return result;
      }).catch((error) => {
        const result = { error: String(error && error.message || error), status: 0, readyState: 4 };
        if (controller.signal.aborted) details.onabort?.(result);
        else details.onerror?.(result);
        throw error;
      }).finally(() => { if (timer !== undefined) clearTimeout(timer); });
      promise.abort = () => controller.abort(new Error("GM_xmlhttpRequest aborted"));
      return promise;
    };
    const runtimeStatePrefix = "__runtime_state__:";
    const state = storageApi ? Object.freeze({
      save: (name, value) => storageApi.set(runtimeStatePrefix + String(name), value),
      get: (name) => storageApi.get(runtimeStatePrefix + String(name)),
      load: async (name) => {
        const key = runtimeStatePrefix + String(name);
        const value = await storageApi.get(key);
        return { value, found: value !== undefined };
      },
      keys: async () => (await storageApi.list()).filter((key) => key.startsWith(runtimeStatePrefix)).map((key) => key.slice(runtimeStatePrefix.length)),
      clear: async (name) => {
        const keys = name == null
          ? (await storageApi.list()).filter((key) => key.startsWith(runtimeStatePrefix))
          : [runtimeStatePrefix + String(name)];
        await Promise.all(keys.map((key) => storageApi.delete(key)));
        return { deleted: keys.length };
      },
    }) : undefined;
    const fileTool = async (action, args = {}) => {
      const input = { action, ...args };
      const binaryWrite = action === "write" && typeof input.contentBase64 === "string";
      const maxArgumentBytes = binaryWrite ? 42 * 1024 * 1024 : 16 * 1024;
      if (new TextEncoder().encode(JSON.stringify(input)).byteLength > maxArgumentBytes) {
        throw new Error(binaryWrite
          ? "Hook FileSystem 二进制参数超过 42 MiB 上限"
          : "Hook FileSystem 工具审批窗口最多接受 16 KiB 参数");
      }
      return toolValue("file_system", input);
    };
    const fileBytes = async (value) => {
      if (value instanceof Response) {
        return { bytes: new Uint8Array(await value.arrayBuffer()), contentType: value.headers.get("content-type") || undefined };
      }
      if (value instanceof Blob) return { bytes: new Uint8Array(await value.arrayBuffer()), contentType: value.type || undefined };
      if (value instanceof ArrayBuffer) return { bytes: new Uint8Array(value), contentType: undefined };
      if (ArrayBuffer.isView(value)) return { bytes: new Uint8Array(value.buffer, value.byteOffset, value.byteLength), contentType: undefined };
      if (typeof value === "string") return { bytes: new TextEncoder().encode(value), contentType: "text/plain" };
      throw new TypeError("runtime.files expects a Response, Blob, string, or byte buffer");
    };
    const files = bridge ? Object.freeze({
      save: async (source, options = {}) => {
        if (!options.path) throw new TypeError("files.save 需要 path");
        const { bytes, contentType } = await fileBytes(source);
        const validation = options.validate && typeof options.validate === "object" ? options.validate : {};
        if (validation.httpOk === true && source instanceof Response && !source.ok) throw new Error("files.save source returned HTTP " + source.status);
        const maxBytes = 30 * 1024 * 1024;
        if (bytes.byteLength > maxBytes) throw new Error("FileSystem 单文件上限为 30 MiB");
        const rawContentLength = source instanceof Response ? source.headers.get("content-length") : null;
        const declaredLength = rawContentLength && /^(?:0|[1-9][0-9]*)$/.test(rawContentLength.trim())
          ? Number(rawContentLength)
          : undefined;
        if (declaredLength !== undefined && (!Number.isSafeInteger(declaredLength) || declaredLength !== bytes.byteLength)) {
          throw new Error("Content-Length 与实际字节数不一致");
        }
        if (validation.contentLength === true && declaredLength === undefined) {
          throw new Error("无法校验 Content-Length：响应未提供有效长度");
        }
        if (options.expectedBytes !== undefined) {
          const expectedBytes = Number(options.expectedBytes);
          if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0 || expectedBytes !== bytes.byteLength) {
            throw new Error("正文长度与 expectedBytes 不一致");
          }
        }
        const format = String(validation.format || "").toLowerCase();
        if (format && format !== "json" && format !== "jsonl") throw new Error("validate.format 只支持 json/jsonl");
        if (format) {
          const mime = String(options.contentType || contentType || "").split(";", 1)[0].trim().toLowerCase();
          const jsonMime = mime === "application/json" || mime === "application/xml" ||
            (mime.startsWith("application/") && (mime.endsWith("+json") || mime.endsWith("+xml")));
          if (!mime.startsWith("text/") && !jsonMime) {
            throw new Error("JSON 校验需要 UTF-8 文本 Content-Type");
          }
          const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          if (format === "json") JSON.parse(text);
          else {
            for (const [index, line] of text.split("\\n").entries()) {
              const value = line.endsWith("\\r") ? line.slice(0, -1) : line;
              if (!value.trim()) continue;
              try { JSON.parse(value); }
              catch { throw new Error("JSONL 正文第 " + (index + 1) + " 行无效"); }
            }
          }
        }
        const expectedHash = validation.sha256 ?? validation.contentHash ?? options.expectedContentHash;
        if (expectedHash !== undefined && expectedHash !== null) {
          if (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/iu.test(expectedHash)) {
            throw new Error("expectedContentHash 必须是 SHA-256 十六进制摘要");
          }
          const digest = await crypto.subtle.digest("SHA-256", bytes);
          const actualHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
          if (actualHash !== expectedHash.toLowerCase()) throw new Error("正文 SHA-256 与声明值不一致");
        }
        return fileTool("write", {
          path: String(options.path),
          contentBase64: encode(bytes),
          contentType: String(options.contentType || contentType || "application/octet-stream"),
          mode: options.mode === "replace" ? "replace" : "create",
          operationId: String(options.operationId || crypto.randomUUID()),
          ...(options.expectedRevision === undefined ? {} : { expectedRevision: options.expectedRevision }),
        });
      },
      writeStream: async (options = {}) => {
        const source = options.response ?? options.body;
        return files.save(source, options);
      },
      stat: (path) => fileTool("stat", { path: String(path) }),
      read: (target) => fileTool("read", typeof target === "string" ? { path: target } : target),
    }) : undefined;
    const waitFor = async (condition, options = {}) => {
      const timeoutMs = Math.min(120_000, Math.max(1, Number(options.timeoutMs) || 30_000));
      const intervalMs = Math.min(2_000, Math.max(10, Number(options.intervalMs) || 100));
      const deadline = Date.now() + timeoutMs;
      while (Date.now() <= deadline) {
        if (signal.aborted) throw signal.reason || new Error("生命周期 Hook 已中止");
        let value = false;
        if (typeof condition === "function") value = condition();
        else if (condition && typeof condition === "object") {
          if (condition.selector) value = document.querySelector(String(condition.selector));
          else if (condition.text) value = (document.body?.innerText || "").includes(String(condition.text));
        } else if (typeof condition === "string") {
          try { value = document.querySelector(condition); } catch { value = false; }
          if (!value) value = (document.body?.innerText || "").includes(condition);
        }
        if (value) {
          const element = typeof Element !== "undefined" && value instanceof Element ? value : undefined;
          return { ok: true, matched: true, value: element ? { tagName: element.tagName.toLowerCase(), id: element.id || undefined, text: (element.textContent || "").trim().slice(0, 500) } : value === true ? true : String(value) };
        }
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, intervalMs);
          const onAbort = () => { clearTimeout(timer); signal.removeEventListener("abort", onAbort); reject(signal.reason || new Error("生命周期 Hook 已中止")); };
          signal.addEventListener("abort", onAbort, { once: true });
        });
      }
      return { ok: false, matched: false, code: "wait_timeout", timeoutMs };
    };
    const progress = Object.freeze({ report: (details = {}) => {
      const payload = details && typeof details === "object" ? { ...details } : { message: String(details) };
      log("[progress]", payload.phase || "tool", payload.message || payload.detail || payload.label || "执行中");
      return { ok: true, ...payload };
    } });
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
        ? ["page", "lifecycle", "log", "sleep", "fetch", "gm", "notify", "storage", "tools", "files", "state", "progress", "wait"]
        : ["page", "lifecycle", "log", "sleep", "fetch", "notify", "wait"],
      hook: hookMeta,
      page: Object.freeze({ document, window, pageWindow: window, location: window.location, waitFor }),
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
        openInTab: bridge ? gmOpenInTab : unavailable("gm.openInTab"),
        download: bridge ? gmDownload : unavailable("gm.download"),
        setClipboard: bridge ? gmSetClipboard : unavailable("gm.setClipboard"),
        cookie: bridge ? gmCookie : undefined,
        xmlHttpRequest: bridge ? xmlHttpRequest : unavailable("gm.xmlHttpRequest"),
      }),
      notify,
      storage: storageApi,
      files,
      state,
      progress,
      waitFor,
      tools: Object.freeze(bridge
        ? Object.fromEntries([
            ...(hookMeta.allowedToolNames ?? []).map((name) => [name, (args = {}) => callTool(name, args)]),
            ["callTool", callTool],
          ])
        : {}),
      callTool: bridge ? callTool : unavailable("callTool"),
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
        files: runtime.files,
        state: runtime.state,
        progress: runtime.progress,
        waitFor: runtime.waitFor,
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
