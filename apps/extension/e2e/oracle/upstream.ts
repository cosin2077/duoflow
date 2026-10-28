import { createHash } from "node:crypto";
import { readUpstreamFile } from "../../../../scripts/upstream-snapshot.mjs";

// Committed input; concurrent sibling edits cannot change a browser comparison.
const expectedBaseline = {
  clientSha256: "da60515d176048ce2b1056a8282c175ce43dc7a8927b01473862aea21103e311",
  serverVersion: "0.23.0",
  serverSha256: "ec71c0c71738b53138378356c08d4717f030be508047465bad15f71e977fed25",
  uiSha256: "7bf62b5d575fafc3e5c25bceae7b1d642277e728bc1176097d744d22363f58df",
} as const;

export const supportedGmApis = new Set([
  "GM_addValueChangeListener",
  "GM_cookie",
  "GM_deleteValue",
  "GM_download",
  "GM_getTab",
  "GM_getResourceText",
  "GM_getValue",
  "GM_info",
  "GM_listValues",
  "GM_notification",
  "GM_openInTab",
  "GM_removeValueChangeListener",
  "GM_saveTab",
  "GM_setClipboard",
  "GM_setValue",
  "GM_xmlhttpRequest",
]);

export interface UpstreamOracleSource {
  source: string;
  sha256: string;
  version: string;
  grantedGmApis: string[];
  serverVersion: string;
  serverSha256: string;
  uiSha256: string | null;
}

export interface UpstreamOracleSeed {
  storage?: Record<string, unknown>;
  tab?: Record<string, unknown>;
  cookies?: OracleCookie[];
}

interface OracleCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: number;
  session?: boolean;
  httpOnly?: boolean;
  secure?: boolean;
}

export async function readUpstreamOracle(
  clientBaseline:
    | "0.75.8"
    | "0.76.8"
    | "0.78.16"
    | "0.79.3"
    | "0.79.6"
    | "0.79.7"
    | "0.79.8"
    | "0.79.12"
    | "0.81.0"
    | "0.83.0" = "0.83.0",
): Promise<UpstreamOracleSource> {
  // Default comparisons use the committed current baseline; historical inputs stay explicit.
  const candidate = clientBaseline === "0.76.8";
  const commit = candidate
    ? "79969d2fc28219dc318e0c0534d44f97e6715eab"
    : clientBaseline === "0.75.8"
      ? "56050177388676c92bfb71bd12fb8155b4956a2a"
      : clientBaseline === "0.78.16"
        ? "73c23e348706d361752fb4f78662b243a9530e74"
        : clientBaseline === "0.79.3"
          ? "931c7bc3d259474161da02b97503a79f9ba6960f"
          : clientBaseline === "0.79.6"
            ? "090e9cf41a5eb9161594d59307f532f6e4698b70"
            : clientBaseline === "0.79.7"
              ? "23b5c02f01b372733a52d4b370ba5464fa9e816a"
              : clientBaseline === "0.79.8"
                ? "b2924db8270dac5a65c7d0682252dd2d67e40ee2"
                : clientBaseline === "0.79.12"
                  ? "b84e93b4f13487733ecf39aa9f45e820ac655ad0"
                  : clientBaseline === "0.81.0"
                    ? "515c4a42649967f8593019dbb00a8869ed46a34e"
                    : undefined;
  const expectedClientHash = candidate
    ? "3e6eac1a201e9966cda5044e683b3dab5a8f5dc56081341c85a148f5bc43a0c2"
    : clientBaseline === "0.75.8"
      ? "c20748c4f82f3f4f6193780a4ae7e6e10e7666b4058ca1ba9d4ff09b8b858b3b"
      : clientBaseline === "0.78.16"
        ? "dcc2e13d86ff93786d1c8f9ae86618b964a70af0ee826558ccfa5f836d114285"
        : clientBaseline === "0.79.3"
          ? "7ea0da7119bea1056768c0a11af19c1b02bc2c52d4c53f6fe95eb2c999cf30b8"
          : clientBaseline === "0.79.6"
            ? "1671c64725cce42febc986007067c0d8d8615ebba645207dee35ce5080053f52"
            : clientBaseline === "0.79.7"
              ? "c16d9f3ca59db4f30b9d4bfef519e254ed811662ec05252812c24bebb7adeb56"
              : clientBaseline === "0.79.8"
                ? "2e598fbbdde381769364e3fb2b3742ccf8a0a9f23c7c445a99ee5dbf6fb60fa6"
                : clientBaseline === "0.79.12"
                  ? "7e46a9cf88290d9781726e586079419838e1c7cd2f1391296f9f96610675c3b2"
                  : clientBaseline === "0.81.0"
                    ? "f9069751513616ae2a2e1b7b3c0f6e2f2ca4a1a97a6783afeea35fa06d1534ce"
                    : expectedBaseline.clientSha256;
  const [source, uiSource] = await Promise.all([
    readUpstreamFile(undefined, undefined, commit).then((buffer) => buffer.toString("utf8")),
    clientBaseline === "0.83.0"
      ? null
      : readUpstreamFile("userscript/assets/tampermonkey.web-assist-ui.png", undefined, commit),
  ]);
  const version = source.match(/^\s*\/\/\s*@version\s+([^\s]+)\s*$/mu)?.[1];
  if (!version) throw new Error("Upstream userscript version is missing");
  const grantedGmApis = [...source.matchAll(/^\s*\/\/\s*@grant\s+(GM_[A-Za-z0-9_]+)\s*$/gmu)]
    .map((match) => match[1])
    .filter((name): name is string => name !== undefined)
    .sort();
  const unsupported = grantedGmApis.filter((name) => !supportedGmApis.has(name));
  if (unsupported.length > 0) {
    throw new Error(`Unsupported upstream GM APIs: ${unsupported.join(", ")}`);
  }
  const sha256 = createHash("sha256").update(source).digest("hex");
  const uiSha256 = uiSource === null ? null : createHash("sha256").update(uiSource).digest("hex");
  const mismatches = [
    sha256 !== expectedClientHash ? `Client ${sha256}` : undefined,
    uiSha256 === (clientBaseline === "0.83.0" ? null : expectedBaseline.uiSha256)
      ? undefined
      : `UI ${uiSha256}`,
  ].filter((value): value is string => value !== undefined);
  if (mismatches.length > 0) {
    throw new Error(`Upstream Oracle baseline drifted: ${mismatches.join(", ")}`);
  }
  return {
    source,
    sha256,
    version,
    grantedGmApis,
    serverVersion: [
      "0.78.16",
      "0.79.3",
      "0.79.6",
      "0.79.7",
      "0.79.8",
      "0.79.12",
      "0.81.0",
      "0.83.0",
    ].includes(clientBaseline)
      ? expectedBaseline.serverVersion
      : "0.22.0",
    serverSha256:
      clientBaseline === "0.83.0"
        ? expectedBaseline.serverSha256
        : ["0.78.16", "0.79.3", "0.79.6", "0.79.7", "0.79.8", "0.79.12", "0.81.0"].includes(
              clientBaseline,
            )
          ? "7bcbda7d5019d5c0df33c11223d427262f611b284e2de8cdaba343ec23893954"
          : "e1389265d64d24291e1fabb43ded6126fb183dff633ab213d4b811021ed4ffe7",
    uiSha256,
  };
}

function installGmOracleShim(seed: UpstreamOracleSeed = {}): void {
  const oracleWindow = window as typeof window & {
    __waOracle?: {
      clipboard: string[];
      cookies: OracleCookie[];
      downloads: Array<{ name: string; url: string }>;
      notifications: Array<{ text: string; title?: string }>;
      operations: Array<{ key?: string; name: string; value?: unknown }>;
      openedTabs: Array<{ options: unknown; url: string }>;
      requests: Array<{
        body?: string;
        headers: Record<string, string>;
        method: string;
        outcome?: "aborted" | "error" | "loaded" | "timeout";
        status?: number;
        url: string;
      }>;
      storage: Record<string, unknown>;
      tab: Record<string, unknown>;
      unsupportedCalls: string[];
    };
    unsafeWindow?: Window;
    GM_info?: { downloadMode: string; scriptHandler: string; version: string };
    GM_getValue?: (key: string, fallback?: unknown) => unknown;
    GM_getResourceText?: (name: string) => string;
    GM_setValue?: (key: string, value: unknown) => void;
    GM_deleteValue?: (key: string) => void;
    GM_listValues?: () => string[];
    GM_addValueChangeListener?: (
      key: string,
      listener: (key: string, oldValue: unknown, newValue: unknown, remote: boolean) => void,
    ) => number;
    GM_removeValueChangeListener?: (id: number) => void;
    GM_getTab?: (callback: (tab: Record<string, unknown>) => void) => void;
    GM_saveTab?: (tab: Record<string, unknown>, callback?: () => void) => void;
    GM_openInTab?: (url: string, options?: unknown) => { close(): void };
    GM_download?: (options: {
      name?: string;
      onerror?: (error: unknown) => void;
      url: string;
    }) => void;
    GM_cookie?: {
      list(
        details: { domain?: string; name?: string },
        callback: (cookies: OracleCookie[], error?: unknown) => void,
      ): void;
      set(details: OracleCookie & { url?: string }, callback: (error?: unknown) => void): void;
      delete(
        details: { domain?: string; name: string; url?: string },
        callback: (error?: unknown) => void,
      ): void;
    };
    GM_notification?: (details: { text: string; title?: string }) => void;
    GM_setClipboard?: (text: string, type?: string) => void;
    GM_xmlhttpRequest?: (options: {
      data?: BodyInit;
      headers?: Record<string, string>;
      method?: string;
      onabort?: () => void;
      onerror?: (error: unknown) => void;
      onload?: (response: unknown) => void;
      onloadstart?: (response: unknown) => void;
      onreadystatechange?: (response: unknown) => void;
      anonymous?: boolean;
      onprogress?: (response: unknown) => void;
      ontimeout?: () => void;
      responseType?: string;
      timeout?: number;
      url: string;
    }) => { abort(): void };
  };
  const state = {
    clipboard: [] as string[],
    cookies: structuredClone(seed.cookies ?? []) as OracleCookie[],
    downloads: [] as Array<{ name: string; url: string }>,
    notifications: [] as Array<{ text: string; title?: string }>,
    operations: [] as Array<{ key?: string; name: string; value?: unknown }>,
    openedTabs: [] as Array<{ options: unknown; url: string }>,
    requests: [] as Array<{
      body?: string;
      headers: Record<string, string>;
      method: string;
      outcome?: "aborted" | "error" | "loaded" | "timeout";
      status?: number;
      url: string;
    }>,
    storage: {} as Record<string, unknown>,
    tab: {} as Record<string, unknown>,
    unsupportedCalls: [] as string[],
  };
  oracleWindow.__waOracle = state;
  oracleWindow.unsafeWindow = window;
  oracleWindow.GM_info = {
    downloadMode: "browser",
    scriptHandler: "Web Assist Oracle fixture",
    version: "0",
  };
  const values = new Map<string, unknown>(Object.entries(structuredClone(seed.storage ?? {})));
  const tab: Record<string, unknown> = structuredClone(seed.tab ?? {});
  const html2canvasResourceFixture = [
    "(function(root,factory){",
    "if(typeof module==='object'&&module.exports)module.exports=factory();",
    "else if(typeof define==='function'&&define.amd)define([],factory);",
    "else root.html2canvas=factory();",
    "})(typeof globalThis==='object'?globalThis:self,function(){",
    "return function html2canvasFixture(element){",
    "var canvas=document.createElement('canvas');",
    "canvas.width=Number(element&&element.scrollWidth||0);",
    "canvas.height=Number(element&&element.scrollHeight||0);",
    "return Promise.resolve(canvas);",
    "};",
    "});",
    "/* deterministic html2canvas-pro fixture padding: ",
    "x".repeat(1200),
    " */",
  ].join("\n");
  const resourceFixtures = new Map([["html2canvasPro", html2canvasResourceFixture]]);
  const listeners = new Map<
    number,
    {
      key: string;
      listener: (key: string, oldValue: unknown, newValue: unknown, remote: boolean) => void;
    }
  >();
  let listenerId = 0;
  const clone = <Value>(value: Value): Value =>
    value === undefined ? value : structuredClone(value);
  const refreshSnapshots = () => {
    state.storage = Object.fromEntries(
      [...values.entries()].map(([key, value]) => [key, clone(value)]),
    );
    state.tab = clone(tab);
    state.cookies = clone(state.cookies);
  };
  refreshSnapshots();

  oracleWindow.GM_getValue = (key, fallback) => {
    const value = clone(values.has(key) ? values.get(key) : fallback);
    state.operations.push({ name: "GM_getValue", key, value: clone(value) });
    return value;
  };
  oracleWindow.GM_getResourceText = (name) => {
    const value = resourceFixtures.get(name);
    if (value === undefined) {
      const message = `Unsupported GM_getResourceText resource: ${name}`;
      state.unsupportedCalls.push(`GM_getResourceText:${name}`);
      state.operations.push({ name: "GM_getResourceText", key: name, value: { error: message } });
      throw new Error(message);
    }
    state.operations.push({
      name: "GM_getResourceText",
      key: name,
      value: { length: value.length },
    });
    return value;
  };
  oracleWindow.GM_setValue = (key, value) => {
    const oldValue = clone(values.get(key));
    const nextValue = clone(value);
    values.set(key, nextValue);
    state.operations.push({ name: "GM_setValue", key, value: clone(nextValue) });
    refreshSnapshots();
    for (const entry of listeners.values()) {
      if (entry.key === key) entry.listener(key, oldValue, clone(nextValue), false);
    }
  };
  oracleWindow.GM_deleteValue = (key) => {
    const oldValue = clone(values.get(key));
    values.delete(key);
    state.operations.push({ name: "GM_deleteValue", key });
    refreshSnapshots();
    for (const entry of listeners.values()) {
      if (entry.key === key) entry.listener(key, oldValue, undefined, false);
    }
  };
  oracleWindow.GM_listValues = () => {
    const keys = [...values.keys()];
    state.operations.push({ name: "GM_listValues", value: keys });
    return keys;
  };
  oracleWindow.GM_addValueChangeListener = (key, listener) => {
    const id = ++listenerId;
    listeners.set(id, { key, listener });
    state.operations.push({ name: "GM_addValueChangeListener", key, value: id });
    return id;
  };
  oracleWindow.GM_removeValueChangeListener = (id) => {
    listeners.delete(id);
    state.operations.push({ name: "GM_removeValueChangeListener", value: id });
  };
  oracleWindow.GM_getTab = (callback) => {
    state.operations.push({ name: "GM_getTab", value: clone(tab) });
    callback(clone(tab));
  };
  oracleWindow.GM_saveTab = (next, callback) => {
    for (const key of Object.keys(tab)) delete tab[key];
    Object.assign(tab, clone(next));
    state.operations.push({ name: "GM_saveTab", value: clone(tab) });
    refreshSnapshots();
    callback?.();
  };
  oracleWindow.GM_openInTab = (url, options) => {
    state.openedTabs.push({ url, options: clone(options) });
    state.operations.push({ name: "GM_openInTab", value: { url, options: clone(options) } });
    return { close() {} };
  };
  oracleWindow.GM_download = (options) => {
    try {
      state.downloads.push({ name: options.name ?? "download", url: options.url });
      state.operations.push({
        name: "GM_download",
        value: { name: options.name ?? "download", url: options.url },
      });
    } catch (error) {
      options.onerror?.(error);
    }
  };
  oracleWindow.GM_cookie = {
    list(details, callback) {
      const cookies = state.cookies.filter(
        (cookie) =>
          (!details.domain || cookie.domain === details.domain) &&
          (!details.name || cookie.name === details.name),
      );
      state.operations.push({ name: "GM_cookie.list", value: clone(details) });
      callback(clone(cookies));
    },
    set(details, callback) {
      const domain = details.domain ?? new URL(details.url ?? location.href).hostname;
      const path = details.path ?? "/";
      const next = { ...clone(details), domain, path };
      delete next.url;
      const index = state.cookies.findIndex(
        (cookie) => cookie.name === next.name && cookie.domain === domain && cookie.path === path,
      );
      if (index === -1) state.cookies.push(next);
      else state.cookies[index] = next;
      state.operations.push({ name: "GM_cookie.set", value: clone(next) });
      refreshSnapshots();
      callback();
    },
    delete(details, callback) {
      const domain = details.domain ?? (details.url ? new URL(details.url).hostname : undefined);
      state.cookies = state.cookies.filter(
        (cookie) =>
          cookie.name !== details.name || (domain !== undefined && cookie.domain !== domain),
      );
      state.operations.push({ name: "GM_cookie.delete", value: clone(details) });
      refreshSnapshots();
      callback();
    },
  };
  oracleWindow.GM_notification = (details) => {
    state.notifications.push(clone(details));
    state.operations.push({ name: "GM_notification", value: clone(details) });
  };
  oracleWindow.GM_setClipboard = (text, type) => {
    state.clipboard.push(text);
    state.operations.push({ name: "GM_setClipboard", value: { text, type } });
  };
  oracleWindow.GM_xmlhttpRequest = (options) => {
    const controller = new AbortController();
    let completed = false;
    let streamStarted = false;
    const method = options.method ?? "GET";
    const request = {
      ...(options.data === undefined ? {} : { body: String(options.data) }),
      headers: clone(options.headers ?? {}),
      method,
      url: options.url,
    } as (typeof state.requests)[number];
    state.requests.push(request);
    state.operations.push({ name: "GM_xmlhttpRequest", value: clone(request) });
    let timeout: number | undefined;
    const finish = (outcome: "loaded" | "aborted" | "error" | "timeout") => {
      if (completed) return false;
      completed = true;
      request.outcome = outcome;
      if (timeout !== undefined) window.clearTimeout(timeout);
      return true;
    };
    if (options.timeout)
      timeout = window.setTimeout(() => {
        if (!finish("timeout")) return;
        controller.abort();
        options.ontimeout?.();
      }, options.timeout);
    void fetch(options.url, {
      method,
      ...(options.headers === undefined ? {} : { headers: options.headers }),
      ...(options.data === undefined ? {} : { body: options.data }),
      signal: controller.signal,
      ...(options.anonymous ? { credentials: "omit" as const } : {}),
    })
      .then(async (response) => {
        if (completed) {
          await response.body?.cancel().catch(() => undefined);
          return;
        }
        if (options.responseType === "stream") {
          streamStarted = true;
          const reader = response.body?.getReader();
          let loadNotified = false;
          const body = new ReadableStream<Uint8Array>({
            async pull(output) {
              try {
                const part = reader
                  ? await reader.read()
                  : ({ done: true, value: undefined } as const);
                if (part.done) {
                  const newlyFinished = finish("loaded");
                  try {
                    output.close();
                  } catch {
                    /* A simultaneous consumer cancel may have already closed it. */
                  }
                  reader?.releaseLock();
                  if (newlyFinished && !loadNotified) {
                    loadNotified = true;
                    options.onload?.({ ...result, readyState: 4 });
                  }
                } else output.enqueue(part.value);
              } catch (error) {
                if (timeout !== undefined) window.clearTimeout(timeout);
                reader?.releaseLock();
                output.error(error);
                if (finish("error")) options.onerror?.(error);
              }
            },
            async cancel() {
              const newlyAborted = finish("aborted");
              controller.abort();
              await reader?.cancel().catch(() => undefined);
              reader?.releaseLock();
              if (newlyAborted) options.onabort?.();
            },
          });
          const result = {
            finalUrl: response.url,
            readyState: 2,
            response: body,
            responseText: "",
            responseHeaders: [...response.headers.entries()]
              .map(([name, value]) => `${name}: ${value}`)
              .join("\r\n"),
            status: response.status,
            statusText: response.statusText,
          };
          request.status = response.status;
          options.onloadstart?.(result);
          if (!completed) options.onreadystatechange?.(result);
          // Error bodies must be made readable without waiting for a successful
          // consumer: the userscript waits for onload before draining HTTP errors.
          if (!response.ok && !completed) {
            loadNotified = true;
            options.onload?.({ ...result, readyState: 4 });
          }
          return;
        }
        const body = await response.arrayBuffer();
        const responseText = new TextDecoder().decode(body);
        const result = {
          finalUrl: response.url,
          readyState: 4,
          response:
            options.responseType === "arraybuffer"
              ? body
              : options.responseType === "blob"
                ? new Blob([body], {
                    type: response.headers.get("content-type") ?? "application/octet-stream",
                  })
                : responseText,
          responseHeaders: [...response.headers.entries()]
            .map(([name, value]) => `${name}: ${value}`)
            .join("\r\n"),
          responseText,
          status: response.status,
          statusText: response.statusText,
        };
        request.status = response.status;
        if (!finish("loaded")) return;
        options.onprogress?.(result);
        options.onload?.(result);
      })
      .catch((error: unknown) => {
        if (finish("error")) options.onerror?.(error);
      })
      .finally(() => {
        if ((!streamStarted || completed) && timeout !== undefined) window.clearTimeout(timeout);
      });
    return {
      abort() {
        if (!finish("aborted")) return;
        controller.abort();
        options.onabort?.();
      },
    };
  };
}

export function buildUpstreamInitScript(source: string, seed: UpstreamOracleSeed = {}): string {
  return `if (window.top === window) {\nvar __name = (target, value) => target;\n;(${installGmOracleShim.toString()})(${JSON.stringify(seed)});\n${source}\n}`;
}
