import { type DomainError, domainError } from "@duoflow/contracts";

export type TabScriptProbeResult =
  | { ok: true; contentType?: string }
  | { ok: false; errorMessage: string };

export type UnboundTabProbeOutcome =
  | { kind: "non_html"; contentType: string }
  | { kind: "protected"; reason: string }
  | { kind: "unknown" };

const RESTRICTED_SCRIPT_ERROR_RE =
  /cannot access|restricted|chrome web store|extensions gallery|missing host permission|cannot be scripted/iu;

export function normalizeDocumentContentType(raw: string | null | undefined): string {
  if (!raw) return "";
  return (raw.split(";")[0] ?? "").trim().toLowerCase();
}

export function isHtmlDocumentContentType(raw: string | null | undefined): boolean {
  const mime = normalizeDocumentContentType(raw);
  return mime === "text/html" || mime === "application/xhtml+xml";
}

export async function probeHttpContentType(
  rawUrl: string,
  options?: { fetchImpl?: typeof fetch; timeoutMs?: number; signal?: AbortSignal },
): Promise<string> {
  if (!/^https?:\/\//iu.test(rawUrl)) return "";
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 3_000;
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(options?.signal?.reason);
  if (options?.signal?.aborted) {
    controller.abort(options.signal.reason);
  } else {
    options?.signal?.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(rawUrl, {
      method: "HEAD",
      credentials: "include",
      redirect: "follow",
      signal: controller.signal,
    });
    return normalizeDocumentContentType(response.headers.get("content-type"));
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener("abort", onParentAbort);
  }
}

export async function probeUnboundTabDocument(input: {
  url: string;
  probeScriptContentType: () => Promise<TabScriptProbeResult>;
  probeHttpContentType?: (url: string) => Promise<string>;
}): Promise<UnboundTabProbeOutcome> {
  const scriptProbe = await input.probeScriptContentType().catch((error: unknown) => ({
    ok: false as const,
    errorMessage: error instanceof Error ? error.message : String(error),
  }));

  if (scriptProbe.ok) {
    const mime = normalizeDocumentContentType(scriptProbe.contentType);
    if (mime && !isHtmlDocumentContentType(mime)) {
      return { kind: "non_html", contentType: mime };
    }
    return { kind: "unknown" };
  }

  const httpMime = normalizeDocumentContentType(
    await (input.probeHttpContentType ?? probeHttpContentType)(input.url).catch(() => ""),
  );
  if (httpMime && !isHtmlDocumentContentType(httpMime)) {
    return { kind: "non_html", contentType: httpMime };
  }

  if (RESTRICTED_SCRIPT_ERROR_RE.test(scriptProbe.errorMessage)) {
    return { kind: "protected", reason: scriptProbe.errorMessage };
  }

  return { kind: "unknown" };
}

export function unboundTabDomainError(
  tabId: number,
  outcome: Exclude<UnboundTabProbeOutcome, { kind: "unknown" }>,
): DomainError {
  if (outcome.kind === "non_html") {
    return domainError(
      "UNSUPPORTED_PAGE",
      `标签页 ${tabId} 为非 HTML 文档（${outcome.contentType}），无法注入页面控制脚本；请改用 fetch_url 直接读取该地址，或切换回普通网页标签页（无需刷新重试）`,
      false,
    );
  }
  return domainError(
    "PROTECTED_TARGET",
    `标签页 ${tabId} 受浏览器安全策略限制，无法注入页面控制脚本；请切换回普通网页标签页或改用 fetch_url（无需刷新重试）`,
    false,
  );
}
