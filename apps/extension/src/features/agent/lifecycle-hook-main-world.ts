import { onPortDisconnect } from "../../platform/messaging/port-disconnect";
import { LIFECYCLE_HOOK_STORAGE_WATCH_PORT } from "./lifecycle-hook-runtime";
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
  type?: "lifecycle" | "callable";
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
  resourceText?: string,
  args?: Record<string, unknown>,
): string {
  const eventJson = JSON.stringify(event);
  const hookJson = JSON.stringify(hook);
  const documentIdJson = JSON.stringify(documentId);
  const executionIdJson = JSON.stringify(executionId);
  const registryKeyJson = JSON.stringify(LIFECYCLE_HOOK_EXECUTION_REGISTRY);
  const bridgeJson = JSON.stringify(bridge ?? null);
  const resourceTextJson = JSON.stringify(resourceText ?? null);
  const storageWatchPortNameJson = JSON.stringify(LIFECYCLE_HOOK_STORAGE_WATCH_PORT);
  return `(() => {
    const onPortDisconnect = ${onPortDisconnect.toString()};
    const event = ${eventJson};
    const callableArgs = ${JSON.stringify(args ?? {})};
    const bundledHtml2canvasResource = ${resourceTextJson};
    const getResourceText = (name) => {
      if (name !== "html2canvasPro") throw new Error("Unsupported GM_getResourceText resource: " + name);
      if (typeof bundledHtml2canvasResource !== "string") throw new Error("GM_getResourceText resource is unavailable: " + name);
      return bundledHtml2canvasResource;
    };
    const GM_getResourceText = getResourceText;
    const hook = (${source}\n);
    const hookMeta = Object.freeze(${hookJson});
    const executionId = ${executionIdJson};
    const registryKey = ${registryKeyJson};
    const bridge = ${bridgeJson};
    const storageWatchPortName = ${storageWatchPortNameJson};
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
    const bridgeCall = async (operation, input, options = {}) => {
      if (!bridge) throw new Error("Hook runtime capability is unavailable in MAIN world");
      if (signal.aborted && options.allowAborted !== true) throw signal.reason || new Error("生命周期 Hook 已中止");
      const request = {
        type: "web-assist.lifecycle-hook.call",
        token: bridge.token,
        operation,
        input,
      };
      let reply;
      try {
        reply = await chrome.runtime.sendMessage(request);
      } catch (error) {
        if (options.retry !== true) throw error;
        if (signal.aborted) throw signal.reason || error;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          }, 80);
          const onAbort = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
            reject(signal.reason || new Error("生命周期 Hook 已中止"));
          };
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        });
        if (signal.aborted) throw signal.reason || error;
        reply = await chrome.runtime.sendMessage(request);
      }
      if (!reply || reply.ok !== true) {
        const error = new Error(reply && reply.error && reply.error.message || "Lifecycle Hook runtime failed");
        error.code = reply && reply.error && reply.error.code || "INTERNAL";
        throw error;
      }
      if (signal.aborted && options.allowAborted !== true) throw signal.reason || new Error("生命周期 Hook 已中止");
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
    const storageWatchers = new Map();
    let nextStorageWatcherId = 1;
    const storageWatch = (key, listener, options = {}) => {
      if (!bridge) throw new Error("Hook runtime.gm.storage.watch 不可用");
      if (typeof key !== "string" || !key.trim() || key.length > 256) {
        throw new TypeError("storage.watch 需要 1..256 字符的 key");
      }
      if (typeof listener !== "function") throw new TypeError("storage.watch listener 必须是函数");
      const intervalMs = Math.min(5_000, Math.max(100, Number(options.intervalMs) || 250));
      const id = nextStorageWatcherId++;
      const watcher = {
        stopped: false,
        busy: false,
        timer: null,
        reconnectTimer: null,
        snapshot: undefined,
        eventRevision: 0,
        port: null,
        portMessage: null,
        portDisconnect: null,
      };
      const stateMatches = (left, right) => left && right &&
        left.exists === right.exists &&
        (!left.exists || JSON.stringify(left.value) === JSON.stringify(right.value));
      const publish = (next, sourceToken) => {
        const previous = watcher.snapshot;
        watcher.snapshot = next;
        watcher.eventRevision += 1;
        if (!previous || stateMatches(previous, next)) return;
        try {
          listener(
            key,
            previous.exists ? previous.value : undefined,
            next.exists ? next.value : undefined,
            sourceToken !== bridge.token,
          );
        } catch {}
      };
      const disconnectPort = (port) => {
        if (watcher.port !== port) return;
        watcher.port = null;
        if (watcher.portMessage) port.onMessage.removeListener(watcher.portMessage);
        if (watcher.portDisconnect) port.onDisconnect.removeListener(watcher.portDisconnect);
        watcher.portMessage = null;
        watcher.portDisconnect = null;
        try { port.disconnect(); } catch {}
      };
      const scheduleReconnect = () => {
        if (watcher.stopped || signal.aborted || watcher.reconnectTimer !== null) return;
        watcher.reconnectTimer = setTimeout(() => {
          watcher.reconnectTimer = null;
          connectPort();
        }, 250);
      };
      const scheduleFallback = () => {
        if (watcher.stopped || signal.aborted || watcher.port || watcher.timer !== null) return;
        watcher.timer = setTimeout(() => {
          watcher.timer = null;
          void tick();
        }, intervalMs);
      };
      const receivePortMessage = (message) => {
        if (!message || message.watcherId !== String(id)) return;
        if (message.type === "snapshot" && typeof message.exists === "boolean") {
          publish(
            {
              exists: message.exists,
              ...(message.exists ? { value: message.value } : {}),
            },
            message.sourceToken,
          );
          return;
        }
        if (message.type === "change" && typeof message.newExists === "boolean") {
          publish(
            {
              exists: message.newExists,
              ...(message.newExists ? { value: message.newValue } : {}),
            },
            message.sourceToken,
          );
          return;
        }
        if (message.type === "error") stop();
      };
      const connectPort = () => {
        if (watcher.stopped || signal.aborted || watcher.port) return;
        if (typeof chrome === "undefined" || typeof chrome.runtime?.connect !== "function") {
          scheduleFallback();
          return;
        }
        let port;
        try {
          port = chrome.runtime.connect({ name: storageWatchPortName });
        } catch {
          scheduleFallback();
          scheduleReconnect();
          return;
        }
        watcher.port = port;
        watcher.portMessage = receivePortMessage;
        watcher.portDisconnect = onPortDisconnect(port, () => {
          if (watcher.port !== port) return;
          if (watcher.portMessage) port.onMessage.removeListener(watcher.portMessage);
          if (watcher.portDisconnect) port.onDisconnect.removeListener(watcher.portDisconnect);
          watcher.port = null;
          watcher.portMessage = null;
          watcher.portDisconnect = null;
          scheduleFallback();
          scheduleReconnect();
        });
        port.onMessage.addListener(watcher.portMessage);
        try {
          port.postMessage({ type: "watch", token: bridge.token, watcherId: String(id), key });
        } catch {
          watcher.portDisconnect();
        }
      };
      const stop = () => {
        if (watcher.stopped) return false;
        watcher.stopped = true;
        if (watcher.timer !== null) clearTimeout(watcher.timer);
        if (watcher.reconnectTimer !== null) clearTimeout(watcher.reconnectTimer);
        if (watcher.port) disconnectPort(watcher.port);
        signal.removeEventListener("abort", stop);
        storageWatchers.delete(id);
        return true;
      };
      const tick = async () => {
        if (watcher.stopped || signal.aborted) return stop();
        if (watcher.port) return;
        if (watcher.busy) return scheduleFallback();
        watcher.busy = true;
        const eventRevision = watcher.eventRevision;
        try {
          const next = await bridgeCall("storage.snapshot", { key });
          if (watcher.stopped || signal.aborted) return stop();
          if (!watcher.port && eventRevision === watcher.eventRevision) {
            publish({ exists: next.exists, ...(next.exists ? { value: next.value } : {}) }, next.sourceToken);
          }
        } catch (error) {
          if (signal.aborted || error && error.code === "PERMISSION_DENIED") return stop();
        } finally {
          watcher.busy = false;
        }
        scheduleFallback();
      };
      storageWatchers.set(id, stop);
      signal.addEventListener("abort", stop, { once: true });
      connectPort();
      if (!watcher.port) void tick();
      return id;
    };
    const storageUnwatch = (id) => storageWatchers.get(Number(id))?.() === true;
    const storageApi = bridge ? Object.freeze({
      get: (key, fallback) => bridgeCall("storage.get", { key, ...(fallback === undefined ? {} : { fallback }) }),
      set: (key, value) => bridgeCall("storage.set", { key, value }),
      delete: (key) => bridgeCall("storage.delete", { key }),
      list: () => bridgeCall("storage.list", {}),
      watch: storageWatch,
      unwatch: storageUnwatch,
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
    const state = bridge ? Object.freeze({
      save: (name, value) => bridgeCall("state.save", { name: String(name), value }),
      get: (name) => bridgeCall("state.get", { name: String(name) }),
      load: (name) => bridgeCall("state.load", name == null ? {} : { name: String(name) }),
      keys: () => bridgeCall("state.keys", {}),
      clear: (name) => bridgeCall("state.clear", name == null ? {} : { name: String(name) }),
    }) : undefined;
    const fileTool = async (action, args = {}) => {
      const input = { action, ...args };
      if (new TextEncoder().encode(JSON.stringify(input)).byteLength > 16 * 1024) {
        throw new Error("Hook FileSystem 工具审批窗口最多接受 16 KiB 元数据");
      }
      return toolValue("file_system", input);
    };
    const fileReader = (value) => {
      let stream;
      let contentType;
      if (value instanceof Response) {
        stream = value.body || new ReadableStream({ start(controller) { controller.close(); } });
        contentType = value.headers.get("content-type") || undefined;
      } else if (value instanceof Blob) {
        stream = value.stream();
        contentType = value.type || undefined;
      } else if (value && typeof value.getReader === "function") {
        stream = value;
      } else if (value && typeof value[Symbol.asyncIterator] === "function") {
        const iterator = value[Symbol.asyncIterator]();
        stream = new ReadableStream({
          async pull(controller) {
            try {
              const next = await iterator.next();
              if (next.done) {
                controller.close();
                return;
              }
              const chunk = next.value;
              if (chunk instanceof Uint8Array) controller.enqueue(chunk);
              else if (chunk instanceof ArrayBuffer) controller.enqueue(new Uint8Array(chunk));
              else if (ArrayBuffer.isView(chunk)) {
                controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
              } else {
                throw new TypeError("runtime.files stream chunks must be byte arrays");
              }
            } catch (error) {
              controller.error(error);
            }
          },
          async cancel(reason) {
            await iterator.return?.(reason);
          },
        });
      } else {
        let bytes;
        if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
        else if (ArrayBuffer.isView(value)) bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        else if (typeof value === "string") { bytes = new TextEncoder().encode(value); contentType = "text/plain"; }
        else throw new TypeError("runtime.files expects a Response, Blob, string, or byte buffer");
        let offset = 0;
        stream = new ReadableStream({
          pull(controller) {
            if (offset >= bytes.byteLength) {
              controller.close();
              return;
            }
            controller.enqueue(bytes.slice(offset, Math.min(bytes.byteLength, offset + 256 * 1024)));
            offset += 256 * 1024;
          },
        });
      }
      return { reader: stream.getReader(), contentType };
    };
    const files = bridge ? Object.freeze({
      save: async (source, options = {}) => {
        if (typeof options.path !== "string" || !options.path || options.path.length > 1_024) {
          throw new TypeError("files.save 需要 1..1024 字符的 path");
        }
        const mode = options.mode === undefined ? "create" : options.mode;
        if (mode !== "create" && mode !== "replace") {
          throw new TypeError("files.save mode 只支持 create / replace");
        }
        if (
          mode === "replace" &&
          (typeof options.expectedRevision !== "string" ||
            !options.expectedRevision.trim() ||
            options.expectedRevision.length > 1_024)
        ) {
          throw new TypeError("files.save mode=replace 需要有效 expectedRevision");
        }
        const operationId = options.operationId === undefined ? crypto.randomUUID() : options.operationId;
        if (typeof operationId !== "string" || !operationId.trim() || operationId.length > 256) {
          throw new TypeError("files.save operationId 必须为 1..256 字符");
        }
        const validation = options.validate && typeof options.validate === "object" ? options.validate : {};
        if (validation.httpOk === true && source instanceof Response && !source.ok) throw new Error("files.save source returned HTTP " + source.status);
        const rawContentLength = source instanceof Response ? source.headers.get("content-length") : null;
        const declaredLength = rawContentLength && /^(?:0|[1-9][0-9]*)$/.test(rawContentLength.trim())
          ? Number(rawContentLength)
          : undefined;
        if (declaredLength !== undefined && !Number.isSafeInteger(declaredLength)) throw new Error("Content-Length 无效");
        if (validation.contentLength === true && declaredLength === undefined) throw new Error("无法校验 Content-Length：响应未提供有效长度");
        const requestedLength = options.expectedBytes === undefined ? declaredLength : Number(options.expectedBytes);
        if (requestedLength !== undefined && (!Number.isSafeInteger(requestedLength) || requestedLength < 0 || requestedLength > 30 * 1024 * 1024)) {
          throw new Error("expectedBytes 无效或超过 30 MiB");
        }
        if (declaredLength !== undefined && options.expectedBytes !== undefined && declaredLength !== requestedLength) {
          throw new Error("Content-Length 与 expectedBytes 不一致");
        }
        const format = String(validation.format || "").toLowerCase();
        if (format && format !== "json" && format !== "jsonl") throw new Error("validate.format 只支持 json/jsonl");
        const sourceContentType = source instanceof Response
          ? source.headers.get("content-type") || undefined
          : source instanceof Blob
            ? source.type || undefined
            : typeof source === "string"
              ? "text/plain"
              : undefined;
        const finalContentType = String(options.contentType || sourceContentType || "application/octet-stream");
        const hasForbiddenContentTypeCharacter = Array.from(finalContentType).some((character) => {
          const code = character.charCodeAt(0);
          return code === 0 || code === 10 || code === 13;
        });
        if (finalContentType.length > 256 || hasForbiddenContentTypeCharacter) {
          throw new Error("contentType 无效或超过 256 字符");
        }
        if (format) {
          const mime = finalContentType.split(";", 1)[0].trim().toLowerCase();
          const structuredTextMime =
            mime === "application/json" ||
            mime === "application/x-ndjson" ||
            mime === "application/ndjson" ||
            ((mime.startsWith("application/") || mime.startsWith("text/")) &&
              mime.endsWith("+json"));
          const mimeSubtype = mime.slice(mime.indexOf("/") + 1);
          const unsafeStructuredMime = ["xml", "javascript", "ecmascript", "jscript"].some(
            (type) => mimeSubtype.includes(type),
          );
          const textMime = mime.startsWith("text/") && !unsafeStructuredMime;
          if (unsafeStructuredMime || (!textMime && !structuredTextMime)) {
            throw new Error("JSON/JSONL 校验需要兼容的文本 Content-Type");
          }
        }
        const expectedHash = validation.sha256 ?? validation.contentHash ?? options.expectedContentHash;
        if (expectedHash !== undefined && expectedHash !== null && (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/iu.test(expectedHash))) {
          throw new Error("expectedContentHash 必须是 SHA-256 十六进制摘要");
        }
        let streamId;
        let bytesTotal = 0;
        let sequence = 0;
        let formatText = "";
        let jsonlRemainder = "";
        const decoder = format ? new TextDecoder("utf-8", { fatal: true }) : undefined;
        let reader;
        let cancelReaderOnAbort;
        const validateText = (text) => {
          if (!text || !format) return;
          if (format === "json") { formatText += text; return; }
          const lines = (jsonlRemainder + text).split("\\n");
          jsonlRemainder = lines.pop() || "";
          for (const line of lines) {
            const value = line.endsWith("\\r") ? line.slice(0, -1) : line;
            if (!value.trim()) continue;
            try { JSON.parse(value); }
            catch { throw new Error("JSONL 文件包含无效行"); }
          }
        };
        try {
          if (signal.aborted) throw signal.reason || new Error("生命周期 Hook 已中止");
          reader = fileReader(source).reader;
          cancelReaderOnAbort = () => {
            void reader.cancel(signal.reason).catch(() => undefined);
          };
          signal.addEventListener("abort", cancelReaderOnAbort, { once: true });
          const requestedStreamId = crypto.randomUUID();
          const stage = await bridgeCall(
            "files.stage.begin",
            { streamId: requestedStreamId },
            { allowAborted: true, retry: true },
          );
          streamId = stage && stage.streamId;
          if (streamId !== requestedStreamId) throw new Error("FileSystem stream stage 未建立");
          if (signal.aborted) throw signal.reason || new Error("生命周期 Hook 已中止");
          while (true) {
            if (signal.aborted) throw signal.reason || new Error("生命周期 Hook 已中止");
            const part = await reader.read();
            if (part.done) break;
            const chunk = part.value;
            const bytes = chunk instanceof Uint8Array
              ? chunk
              : chunk instanceof ArrayBuffer
                ? new Uint8Array(chunk)
                : ArrayBuffer.isView(chunk)
                  ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
                  : (() => { throw new TypeError("runtime.files stream chunks must be byte arrays"); })();
            if (!bytes.byteLength) continue;
            if (bytesTotal + bytes.byteLength > 30 * 1024 * 1024) throw new Error("FileSystem 单文件上限为 30 MiB");
            bytesTotal += bytes.byteLength;
            if (decoder) validateText(decoder.decode(bytes, { stream: true }));
            for (let offset = 0; offset < bytes.byteLength; offset += 256 * 1024) {
              const chunk = bytes.subarray(offset, Math.min(bytes.byteLength, offset + 256 * 1024));
              await bridgeCall("files.stage.chunk", {
                streamId,
                sequence,
                contentBase64: encode(chunk),
              }, { retry: true });
              sequence += 1;
            }
          }
          if (decoder) {
            const tail = decoder.decode();
            validateText(tail);
            if (format === "json") JSON.parse(formatText);
            if (format === "jsonl" && jsonlRemainder.trim()) {
              const value = jsonlRemainder.endsWith("\\r") ? jsonlRemainder.slice(0, -1) : jsonlRemainder;
              JSON.parse(value);
            }
          }
          if (declaredLength !== undefined && declaredLength !== bytesTotal) throw new Error("Content-Length 与实际字节数不一致");
          if (options.expectedBytes !== undefined && Number(options.expectedBytes) !== bytesTotal) throw new Error("正文长度与 expectedBytes 不一致");
          const staged = await bridgeCall("files.stage.finish", { streamId }, { retry: true });
          if (!staged || staged.streamId !== streamId || staged.byteLength !== bytesTotal || typeof staged.sha256 !== "string") {
            throw new Error("FileSystem stream 暂存回执无效");
          }
          if (expectedHash && staged.sha256 !== expectedHash.toLowerCase()) throw new Error("正文 SHA-256 与声明值不一致");
          return await fileTool("write", {
            path: String(options.path),
            contentStreamId: streamId,
            contentStreamByteLength: bytesTotal,
            contentStreamSha256: staged.sha256,
            contentType: finalContentType,
            mode,
            operationId,
            ...(options.expectedRevision === undefined ? {} : { expectedRevision: options.expectedRevision }),
          });
        } catch (error) {
          await reader?.cancel(error).catch(() => undefined);
          if (typeof streamId === "string") {
            await bridgeCall("files.stage.abort", { streamId }, { allowAborted: true }).catch(() => undefined);
          }
          throw error;
        } finally {
          if (cancelReaderOnAbort) signal.removeEventListener("abort", cancelReaderOnAbort);
        }
      },
      writeStream: async (options = {}) => {
        const source = options.response ?? options.stream ?? options.body;
        return files.save(source, options);
      },
      stat: (target) => fileTool("stat", typeof target === "string" ? { path: target } : target),
      read: (target) => fileTool("read", typeof target === "string" ? { path: target } : target),
      readBytes: async (target = {}) => {
        if (!target || typeof target !== "object" || Array.isArray(target) || Object.keys(target).some((key) => key !== "fileRef" && key !== "path") || Boolean(target.fileRef) === Boolean(target.path)) throw new Error("readBytes只接受fileRef或会话path二选一");
        const info = await files.stat(target); const file = info.file;
        if (!file || !file.fileRef || !Number.isSafeInteger(file.bytes) || file.bytes > 30 * 1024 * 1024) throw new Error("文件原件无效或超过30MiB");
        const bytes = new Uint8Array(file.bytes); let offset = 0;
        try {
          do {
            const part = await bridgeCall("files.readBytes", { fileRef: file.fileRef, offset, limit: 262144, release: false });
            if (part.offset !== offset || part.bytes !== bytes.byteLength || part.file?.revision !== file.revision || part.nextOffset < offset || (part.nextOffset === offset && !part.complete)) throw new Error("原件分块版本或长度变化");
            const binary = atob(part.base64); const chunk = Uint8Array.from(binary, (char) => char.charCodeAt(0));
            if (part.nextOffset !== offset + chunk.length) throw new Error("原件分块长度不匹配");
            bytes.set(chunk, offset); offset = part.nextOffset; if (part.complete) break;
          } while (offset < bytes.byteLength);
          if (offset !== bytes.byteLength) throw new Error("文件原件不完整");
          const actualHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
          if (actualHash !== file.contentHash) throw new Error("文件原件SHA-256不一致");
          return { ok: true, bytes, file, contentType: file.contentType, complete: true };
        } finally { await bridgeCall("files.readBytes", { fileRef: file.fileRef, offset: 0, limit: 1, release: true }, { allowAborted: true }).catch(() => undefined); }
      },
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
      kind: hookMeta.type === "callable" ? "web-assist-callable-script" : "web-assist-lifecycle-hook",
      capabilities: bridge
        ? ["page", "lifecycle", "log", "sleep", "fetch", "gm", "notify", "storage", "tools", "files", "state", "progress", "wait", ...(typeof bundledHtml2canvasResource === "string" ? ["resources"] : [])]
        : ["page", "lifecycle", "log", "sleep", "fetch", "notify", "wait", ...(typeof bundledHtml2canvasResource === "string" ? ["resources"] : [])],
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
        addValueChangeListener: storageApi ? storageApi.watch : unavailable("gm.addValueChangeListener"),
        removeValueChangeListener: storageApi ? storageApi.unwatch : unavailable("gm.removeValueChangeListener"),
        openInTab: bridge ? gmOpenInTab : unavailable("gm.openInTab"),
        download: bridge ? gmDownload : unavailable("gm.download"),
        setClipboard: bridge ? gmSetClipboard : unavailable("gm.setClipboard"),
        cookie: bridge ? gmCookie : undefined,
        xmlHttpRequest: bridge ? xmlHttpRequest : unavailable("gm.xmlHttpRequest"),
        getResourceText,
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
      if (!controller.signal.aborted) controller.abort(new DOMException("Hook execution settled", "AbortError"));
      if (registry.get(executionId) === controller) registry.delete(executionId);
      if (registry.size === 0 && root[registryKey] === registry) delete root[registryKey];
    };
    const hookContext = {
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
      };
    return Promise.race([
      Promise.resolve().then(() => {
        if (event.type === "run_now" && event.url && window.location.href !== event.url) throw new Error("Script target URL changed before invocation");
        return hookMeta.type === "callable" ? hook(callableArgs, hookContext) : hook(hookContext);
      }),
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
