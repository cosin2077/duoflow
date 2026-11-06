export interface SandboxVerificationIssue {
  type:
    | "js-error"
    | "unhandledrejection"
    | "console-error"
    | "resource-error"
    | "verification-unavailable";
  severity: "error" | "warning";
  message: string;
}

export interface SandboxVerificationResult {
  errors: SandboxVerificationIssue[];
  timedOut: boolean;
  preview?:
    | {
        id: string;
        rect: { x: number; y: number; width: number; height: number };
        contentWidth: number;
        contentHeight: number;
        contentTruncated: boolean;
      }
    | undefined;
}

const MAX_VISUAL_SCREENSHOT_DIMENSION = 16_384;

const activePreviews = new WeakMap<
  Document,
  Map<
    string,
    {
      iframe: HTMLIFrameElement;
      timer: number;
      channel: string;
      contentWidth: number;
      contentHeight: number;
      contentTruncated: boolean;
      cleanup?: () => void;
    }
  >
>();

function previewMap(document: Document) {
  const existing = activePreviews.get(document);
  if (existing) return existing;
  const created = new Map<
    string,
    {
      iframe: HTMLIFrameElement;
      timer: number;
      channel: string;
      contentWidth: number;
      contentHeight: number;
      contentTruncated: boolean;
      cleanup?: () => void;
    }
  >();
  activePreviews.set(document, created);
  return created;
}

export function closeSandboxVerification(document: Document, id: string): boolean {
  const previews = activePreviews.get(document);
  const preview = previews?.get(id);
  if (!preview) return false;
  document.defaultView?.clearTimeout(preview.timer);
  preview.cleanup?.();
  try {
    preview.iframe.hidePopover?.();
  } catch {
    // Removing the iframe below remains the final cleanup if the host closed its popover.
  }
  preview.iframe.remove();
  previews?.delete(id);
  return true;
}

export function closeAllSandboxVerifications(document: Document): void {
  for (const id of activePreviews.get(document)?.keys() ?? [])
    closeSandboxVerification(document, id);
}

export function scrollSandboxVerification(
  document: Document,
  id: string,
  left: number,
  top: number,
  signal?: AbortSignal,
): Promise<{ left: number; top: number }> {
  const preview = activePreviews.get(document)?.get(id);
  const view = document.defaultView;
  if (!preview || !view) return Promise.reject(new DOMException("验证预览已关闭", "AbortError"));
  const frameWindow = preview.iframe.contentWindow;
  if (!frameWindow) return Promise.reject(new DOMException("验证预览已关闭", "AbortError"));
  signal?.throwIfAborted();
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      view.clearTimeout(timer);
      view.removeEventListener("message", onMessage);
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (error?: unknown, position?: { left: number; top: number }) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error !== undefined) reject(error);
      else if (position === undefined) reject(new Error("隔离页面未返回滚动位置"));
      else resolve(position);
    };
    const onMessage = (event: MessageEvent) => {
      if (
        event.source === frameWindow &&
        typeof event.data === "object" &&
        event.data !== null &&
        event.data.channel === preview.channel &&
        event.data.type === "capture-scroll-ready" &&
        event.data.id === requestId &&
        Number.isFinite(event.data.left) &&
        Number.isFinite(event.data.top)
      ) {
        finish(undefined, { left: event.data.left, top: event.data.top });
      }
    };
    const onAbort = () => finish(signal?.reason ?? new DOMException("截图已取消", "AbortError"));
    const timer = view.setTimeout(
      () => finish(new DOMException("隔离页面滚动超时", "TimeoutError")),
      2_000,
    );
    view.addEventListener("message", onMessage);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }
    try {
      frameWindow.postMessage(
        { channel: preview.channel, type: "capture-scroll", id: requestId, left, top },
        "*",
      );
    } catch (error) {
      finish(error);
    }
  });
}

function bridgeSource(channel: string): string {
  return `(function(){
const channel=${JSON.stringify(channel)};
const post=(type,message)=>parent.postMessage({channel,type,message:String(message||"").slice(0,500)},"*");
addEventListener("error",event=>{if(event.target&&event.target!==window){const target=event.target;post("resource-error","Resource failed: "+(target.src||target.href||target.tagName||"unknown"));return;}post("js-error",event.message||"Unknown runtime error")},true);
addEventListener("unhandledrejection",event=>post("unhandledrejection",event.reason?.message||event.reason||"Unhandled rejection"));
const original=console.error.bind(console);
console.error=(...args)=>{post("console-error",args.map(value=>value?.message||String(value)).join(" "));original(...args)};
const measure=()=>{const root=document.documentElement,body=document.body;if(!root)return;const width=Math.ceil(Math.max(root.scrollWidth,root.clientWidth,body?.scrollWidth||0,body?.clientWidth||0));const height=Math.ceil(Math.max(root.scrollHeight,root.clientHeight,body?.scrollHeight||0,body?.clientHeight||0));post("content-size",JSON.stringify({width,height}))};
const scheduleMeasure=()=>requestAnimationFrame(()=>requestAnimationFrame(measure));
const observe=()=>{const root=document.documentElement;if(!root)return;try{new MutationObserver(scheduleMeasure).observe(root,{childList:true,subtree:true,attributes:true,characterData:true})}catch{}scheduleMeasure()};
addEventListener("message",event=>{const request=event.data;if(event.source!==parent||request?.channel!==channel||request.type!=="capture-scroll"||typeof request.id!=="string")return;const left=Number(request.left),top=Number(request.top);if(!Number.isFinite(left)||!Number.isFinite(top))return;const root=document.documentElement,body=document.body;root?.style.setProperty("scroll-behavior","auto","important");root?.style.setProperty("scroll-snap-type","none","important");body?.style.setProperty("scroll-behavior","auto","important");body?.style.setProperty("scroll-snap-type","none","important");scrollTo({left:Math.max(0,left),top:Math.max(0,top),behavior:"instant"});requestAnimationFrame(()=>requestAnimationFrame(()=>parent.postMessage({channel,type:"capture-scroll-ready",id:request.id,left:scrollX,top:scrollY},"*")))});
if(document.readyState==="loading")addEventListener("DOMContentLoaded",observe,{once:true});else observe();
addEventListener("load",scheduleMeasure,{once:true});
try{window.alert=window.confirm=window.prompt=()=>undefined}catch{}
post("ready","");
})();`;
}

export function buildSandboxVerificationDocument(
  kind: "html" | "javascript",
  source: string,
  channel: string,
): string {
  const csp = [
    "default-src 'none'",
    "base-uri 'none'",
    "connect-src 'none'",
    "form-action 'none'",
    "img-src data: blob:",
    "style-src 'unsafe-inline'",
    "script-src 'unsafe-inline'",
  ].join("; ");
  const instrumentation = `<meta http-equiv="Content-Security-Policy" content="${csp}"><script>${bridgeSource(channel)}</script>`;
  if (kind === "javascript") {
    const script = source.replace(/<\/script/giu, "<\\/script");
    return `<!doctype html><html><head>${instrumentation}</head><body><script>${script}</script></body></html>`;
  }
  const parsed = new DOMParser().parseFromString(source, "text/html");
  const policy = parsed.createElement("meta");
  policy.setAttribute("http-equiv", "Content-Security-Policy");
  policy.setAttribute("content", csp);
  const bridge = parsed.createElement("script");
  bridge.textContent = bridgeSource(channel);
  parsed.head.prepend(bridge);
  parsed.head.prepend(policy);
  return `<!doctype html>${parsed.documentElement.outerHTML}`;
}

export function verifyInSandbox(
  document: Document,
  input: {
    kind: "html" | "javascript";
    source: string;
    timeout: number;
    visual?: boolean;
    width?: number;
    height?: number;
    signal?: AbortSignal;
  },
): Promise<SandboxVerificationResult> {
  return new Promise((resolve, reject) => {
    if (input.signal?.aborted) {
      reject(input.signal.reason ?? new DOMException("验证已取消", "AbortError"));
      return;
    }
    const view = document.defaultView;
    if (!view) {
      resolve({
        errors: [
          { type: "js-error", severity: "error", message: "Document window is unavailable" },
        ],
        timedOut: false,
      });
      return;
    }
    const channel = crypto.randomUUID();
    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-scripts");
    if (!input.visual) iframe.setAttribute("aria-hidden", "true");
    if (input.visual) iframe.setAttribute("popover", "manual");
    const requestedWidth = input.width ?? 480;
    const width = input.visual
      ? Math.min(requestedWidth, Math.max(1, view.innerWidth - 24))
      : requestedWidth;
    const requestedHeight = input.height ?? 640;
    const height = input.visual
      ? Math.min(requestedHeight, Math.max(1, view.innerHeight - 36))
      : requestedHeight;
    let contentWidth = width;
    let contentHeight = height;
    let contentTruncated = false;
    iframe.style.cssText = input.visual
      ? `position:fixed;left:12px;top:18px;width:${width}px;height:${height}px;margin:0;padding:0;border:0;outline:1px solid #ccc;background:#fff;z-index:2147483647`
      : `position:fixed;left:-10000px;top:0;width:${width}px;height:${height}px;border:0;visibility:hidden`;
    const errors: SandboxVerificationIssue[] = [];
    let finished = false;
    let bridgeReady = false;
    let settleTimer: number | undefined;
    let collectionTimer: number | undefined;
    let timeoutTimer: number | undefined;
    let collectionStartedAt: number | undefined;
    const onLoad = () => {
      if (finished || input.kind !== "html") return;
      if (settleTimer !== undefined) view.clearTimeout(settleTimer);
      settleTimer = view.setTimeout(() => finish(false), 800);
    };
    const finish = (timedOut: boolean, failure?: unknown) => {
      if (finished) return;
      finished = true;
      if (timeoutTimer !== undefined) view.clearTimeout(timeoutTimer);
      if (settleTimer !== undefined) view.clearTimeout(settleTimer);
      if (collectionTimer !== undefined) view.clearTimeout(collectionTimer);
      view.removeEventListener("message", onMessage);
      iframe.removeEventListener("load", onLoad);
      input.signal?.removeEventListener("abort", onAbort);
      if (failure !== undefined) {
        iframe.remove();
        reject(failure);
        return;
      }
      if (!bridgeReady) {
        errors.push({
          type: "verification-unavailable",
          severity: "error",
          message: "验证iframe的错误监听桥未启动（可能被CSP拦截），无法判定代码运行成功",
        });
      }
      let preview: SandboxVerificationResult["preview"];
      if (input.visual && bridgeReady) {
        const id = `verification-${crypto.randomUUID()}`;
        const bounds = iframe.getBoundingClientRect();
        const timer = view.setTimeout(() => closeSandboxVerification(document, id), 30_000);
        const cancelPreview = () => closeSandboxVerification(document, id);
        previewMap(document).set(id, {
          iframe,
          timer,
          channel,
          contentWidth,
          contentHeight,
          contentTruncated,
          cleanup: () => input.signal?.removeEventListener("abort", cancelPreview),
        });
        input.signal?.addEventListener("abort", cancelPreview, { once: true });
        if (input.signal?.aborted) cancelPreview();
        preview = {
          id,
          rect: {
            x: bounds.left,
            y: bounds.top,
            width: bounds.width,
            height: bounds.height,
          },
          contentWidth,
          contentHeight,
          contentTruncated,
        };
      } else {
        iframe.remove();
      }
      resolve({ errors, timedOut, ...(preview === undefined ? {} : { preview }) });
    };
    const onAbort = () =>
      finish(false, input.signal?.reason ?? new DOMException("验证已取消", "AbortError"));
    const collectNextJavaScriptErrors = () => {
      collectionTimer = view.setTimeout(() => {
        collectionTimer = undefined;
        if (
          errors.length > 0 ||
          collectionStartedAt === undefined ||
          Date.now() - collectionStartedAt >= input.timeout
        ) {
          finish(false);
          return;
        }
        collectNextJavaScriptErrors();
      }, 400);
    };
    const onMessage = (event: MessageEvent) => {
      if (
        event.source !== iframe.contentWindow ||
        typeof event.data !== "object" ||
        event.data === null ||
        event.data.channel !== channel ||
        ![
          "ready",
          "content-size",
          "js-error",
          "unhandledrejection",
          "console-error",
          "resource-error",
        ].includes(event.data.type)
      ) {
        return;
      }
      if (event.data.type === "content-size") {
        if (!input.visual) return;
        try {
          const size: unknown = JSON.parse(String(event.data.message));
          if (
            typeof size !== "object" ||
            size === null ||
            !("width" in size) ||
            !("height" in size)
          )
            return;
          const reportedWidth = size.width;
          const reportedHeight = size.height;
          if (
            typeof reportedWidth !== "number" ||
            typeof reportedHeight !== "number" ||
            !Number.isFinite(reportedWidth) ||
            !Number.isFinite(reportedHeight)
          )
            return;
          contentWidth = Math.max(
            width,
            Math.min(MAX_VISUAL_SCREENSHOT_DIMENSION, Math.ceil(reportedWidth)),
          );
          contentHeight = Math.max(
            height,
            Math.min(MAX_VISUAL_SCREENSHOT_DIMENSION, Math.ceil(reportedHeight)),
          );
          contentTruncated ||=
            reportedWidth > MAX_VISUAL_SCREENSHOT_DIMENSION ||
            reportedHeight > MAX_VISUAL_SCREENSHOT_DIMENSION;
        } catch {
          // Malformed resize reports do not affect verification correctness.
        }
        return;
      }
      if (event.data.type === "ready") {
        bridgeReady = true;
        return;
      }
      const type = event.data.type as SandboxVerificationIssue["type"];
      errors.push({
        type,
        severity:
          type === "js-error" ||
          type === "unhandledrejection" ||
          type === "resource-error" ||
          (type === "console-error" && input.kind === "javascript")
            ? "error"
            : "warning",
        message: String(event.data.message || "Unknown sandbox error").slice(0, 500),
      });
    };
    view.addEventListener("message", onMessage);
    input.signal?.addEventListener("abort", onAbort, { once: true });
    if (input.signal?.aborted) {
      onAbort();
      return;
    }
    if (input.kind === "html") {
      iframe.addEventListener("load", onLoad);
      timeoutTimer = view.setTimeout(() => finish(true), input.timeout);
    }
    try {
      iframe.srcdoc = buildSandboxVerificationDocument(input.kind, input.source, channel);
      (document.body ?? document.documentElement).append(iframe);
      if (input.visual) iframe.showPopover?.();
    } catch (error) {
      finish(false, error ?? new Error("无法创建验证沙箱"));
      return;
    }
    if (input.kind === "javascript") {
      collectionStartedAt = Date.now();
      collectNextJavaScriptErrors();
    }
  });
}
