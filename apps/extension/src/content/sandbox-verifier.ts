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
    | { id: string; rect: { x: number; y: number; width: number; height: number } }
    | undefined;
}

const activePreviews = new WeakMap<
  Document,
  Map<string, { iframe: HTMLIFrameElement; timer: number }>
>();

function previewMap(document: Document) {
  const existing = activePreviews.get(document);
  if (existing) return existing;
  const created = new Map<string, { iframe: HTMLIFrameElement; timer: number }>();
  activePreviews.set(document, created);
  return created;
}

export function closeSandboxVerification(document: Document, id: string): boolean {
  const previews = activePreviews.get(document);
  const preview = previews?.get(id);
  if (!preview) return false;
  document.defaultView?.clearTimeout(preview.timer);
  preview.iframe.remove();
  previews?.delete(id);
  return true;
}

function bridgeSource(channel: string): string {
  return `(function(){const channel=${JSON.stringify(channel)};const post=(type,message)=>parent.postMessage({channel,type,message:String(message||"").slice(0,500)},"*");addEventListener("error",event=>{if(event.target&&event.target!==window){const target=event.target;post("resource-error","Resource failed: "+(target.src||target.href||target.tagName||"unknown"));return;}post("js-error",event.message||"Unknown runtime error")},true);addEventListener("unhandledrejection",event=>post("unhandledrejection",event.reason?.message||event.reason||"Unhandled rejection"));const original=console.error.bind(console);console.error=(...args)=>{post("console-error",args.map(value=>value?.message||String(value)).join(" "));original(...args)};try{window.alert=window.confirm=window.prompt=()=>undefined}catch{};post("ready","");})();`;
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
  },
): Promise<SandboxVerificationResult> {
  return new Promise((resolve) => {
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
    const width = input.width ?? 480;
    const height = input.height ?? 640;
    iframe.style.cssText = input.visual
      ? `position:fixed;left:12px;top:18px;width:${width}px;height:${height}px;border:1px solid #ccc;background:#fff;z-index:2147483647`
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
    const finish = (timedOut: boolean) => {
      if (finished) return;
      finished = true;
      if (timeoutTimer !== undefined) view.clearTimeout(timeoutTimer);
      if (settleTimer !== undefined) view.clearTimeout(settleTimer);
      if (collectionTimer !== undefined) view.clearTimeout(collectionTimer);
      view.removeEventListener("message", onMessage);
      iframe.removeEventListener("load", onLoad);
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
        previewMap(document).set(id, { iframe, timer });
        preview = {
          id,
          rect: {
            x: bounds.left + view.scrollX,
            y: bounds.top + view.scrollY,
            width: bounds.width,
            height: bounds.height,
          },
        };
      } else {
        iframe.remove();
      }
      resolve({ errors, timedOut, ...(preview === undefined ? {} : { preview }) });
    };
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
        !["ready", "js-error", "unhandledrejection", "console-error", "resource-error"].includes(
          event.data.type,
        )
      ) {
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
    if (input.kind === "html") {
      iframe.addEventListener("load", onLoad);
      timeoutTimer = view.setTimeout(() => finish(true), input.timeout);
    }
    iframe.srcdoc = buildSandboxVerificationDocument(input.kind, input.source, channel);
    (document.body ?? document.documentElement).append(iframe);
    if (input.kind === "javascript") {
      collectionStartedAt = Date.now();
      collectNextJavaScriptErrors();
    }
  });
}
