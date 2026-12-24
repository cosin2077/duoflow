import { PRODUCT_NAME } from "@duoflow/brand";
import {
  type AgentEnvironmentContext,
  type AgentSessionSnapshot,
  type ConversationId,
  ConversationIdSchema,
  createId,
} from "@duoflow/contracts";
import type { TranslateFn } from "@duoflow/i18n";
import type { LivePageSelection } from "../../platform/page-selection";
import type { ComposeContextSidePanelIntent } from "../../platform/side-panel-intent";
import type { ComposerContextReference } from "../chat/Composer";
import { PAGE_CONTEXT_ERROR } from "../chat/error-presentation";
import {
  isPdfViewerUrl,
  PDF_VIEWER_EXTENSION_ID,
  pdfDocumentTitle,
  resolvePdfFetchUrl,
} from "../pdf/url";
import type { FollowedTab } from "./active-tab";
import { pageIdentity } from "./target-identity";

export const RESUMABLE = new Set(["created", "completed", "failed", "aborted"]);

export function isTargetLocked(snapshot: AgentSessionSnapshot | undefined): boolean {
  return (
    !!snapshot &&
    (!RESUMABLE.has(snapshot.run.status) ||
      ["steering", "compacting", "stopping"].includes(snapshot.run.activity?.phase ?? ""))
  );
}

export function sameTab(a: FollowedTab | undefined, b: FollowedTab | undefined): boolean {
  return a?.id === b?.id && a?.url === b?.url;
}

export function sameOrigin(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  try {
    const originA = new URL(a).origin;
    const originB = new URL(b).origin;
    return originA !== "null" && originA === originB;
  } catch {
    return false;
  }
}

export function matchTargetUrl(
  candidateUrl: string | undefined,
  targetUrl: string,
): "exact" | "canonical" | false {
  if (!candidateUrl) return false;
  if (candidateUrl === targetUrl) return "exact";
  try {
    const cand = new URL(candidateUrl);
    const targ = new URL(targetUrl);
    if (cand.origin !== targ.origin || cand.pathname !== targ.pathname) return false;
    if (cand.search === targ.search) return "exact";
    // 搜索结果页（如 Google /search?q=...&sei=...）重开或刷新后会变化追踪参数，按同路径 + 同 q 复用。
    const targQ = targ.searchParams.get("q");
    if (targQ && cand.searchParams.get("q") === targQ) return "canonical";
    return false;
  } catch {
    return false;
  }
}

export async function isSavedPageAvailable(
  target: FollowedTab | undefined,
  browsed: FollowedTab | undefined,
): Promise<boolean> {
  const identity = pageIdentity(target?.url);
  if (!target || !identity) return false;
  if (typeof chrome !== "undefined" && chrome.tabs?.get) {
    const live = await chrome.tabs.get(target.id).catch(() => undefined);
    return !!live && pageIdentity(live.url) === identity;
  }
  return browsed?.id === target.id && pageIdentity(browsed.url) === identity;
}

export function liveSelectionKey(selection: LivePageSelection): string {
  return `${selection.tabId}\0${selection.url}\0${selection.text}`;
}

export function isTargetUnavailableError(cause: unknown): boolean {
  return cause instanceof Error && cause.message.includes("The followed tab is not available");
}

export function historySourceLabel(
  rawUrl: string | undefined,
  t?: TranslateFn,
  origin?: "user" | "remote" | "a2a",
): string {
  const pureChat = t ? t("chat.pureChat") : "纯对话";
  const localFile = t ? t("chat.localFile") : "本地文件";
  const prefix =
    origin === "a2a"
      ? "A2A"
      : origin === "remote"
        ? t
          ? t("chat.background.remote").replace(/\s*·\s*$/, "")
          : "远程"
        : "";
  const trimmed = rawUrl?.trim();
  if (!trimmed) return prefix || pureChat;
  const resolved = isPdfViewerUrl(trimmed) ? (resolvePdfFetchUrl(trimmed) ?? trimmed) : trimmed;
  const url = URL.parse(resolved);
  if (!url || url.protocol === "chrome-extension:" || url.protocol === "about:") {
    return prefix || pureChat;
  }
  const host = url.hostname || (url.protocol === "file:" ? localFile : pureChat);
  return prefix ? `${prefix} · ${host}` : host;
}

/**
 * `chrome-extension://` pages have a 32-char hostname that is the extension ID — showing it as a
 * site name is noise. Chrome's built-in PDF viewer is handled natively as a readable PDF tab.
 */
export function isExtensionPageUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const url = new URL(rawUrl);
    return url.protocol === "chrome-extension:" && url.hostname !== PDF_VIEWER_EXTENSION_ID;
  } catch {
    return false;
  }
}

/** Friendly label for a page the Agent cannot run on; `undefined` means a readable page. */
export function extensionPageLabel(
  rawUrl: string | undefined,
  ownExtensionId: string | undefined,
  t?: TranslateFn,
): string | undefined {
  if (!isExtensionPageUrl(rawUrl)) return undefined;
  try {
    const { hostname, pathname } = new URL(rawUrl ?? "");
    if (ownExtensionId !== undefined && hostname === ownExtensionId) {
      return pathname.endsWith("/options.html")
        ? t
          ? t("chat.ownSettingsPage", { product: PRODUCT_NAME })
          : `${PRODUCT_NAME} 设置`
        : t
          ? t("chat.ownExtensionPage", { product: PRODUCT_NAME })
          : `${PRODUCT_NAME} 扩展页面`;
    }
  } catch {
    // Fall through to the generic label; an unparsable extension URL is still an extension page.
  }
  return t ? t("chat.extensionPage") : "扩展页面";
}

export function pageLabel(tab: FollowedTab | undefined, t?: TranslateFn): string {
  const title = tab?.title?.trim();
  if (title && title !== tab?.url) return title;
  if (tab?.url && isPdfViewerUrl(tab.url)) {
    return pdfDocumentTitle(tab.url, title);
  }
  return title || tab?.url || (t ? t("chat.unnamedPage") : "未命名页面");
}

export function newConversationId(): ConversationId {
  return ConversationIdSchema.parse(createId("conversation"));
}

export const MAX_CONTEXT_REFERENCES = 5;

export function truncateLabel(value: string, maxChars = 42): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  const chars = Array.from(normalized);
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join("")}…` : normalized;
}

export function compactUrlLabel(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.host}${path}` || rawUrl;
  } catch {
    return rawUrl;
  }
}

export function imageLabelFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const segment = parsed.pathname.split("/").filter(Boolean).at(-1);
    if (segment) return decodeURIComponent(segment);
    return parsed.host || rawUrl;
  } catch {
    return rawUrl;
  }
}

export function contextReferenceFromIntent(
  intent: ComposeContextSidePanelIntent,
  t?: TranslateFn,
): ComposerContextReference {
  const { context, sourceTitle, sourceUrl } = intent;
  const sourceFields = {
    ...(sourceTitle ? { sourceTitle } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
  };
  if (context.kind === "selection") {
    const text = truncateLabel(context.text, 34);
    return {
      id: intent.intentId,
      kind: "selection",
      label: t ? t("chat.ref.selection", { text }) : `选中：${text}`,
      text: context.text,
      ...(context.prefix ? { prefix: context.prefix } : {}),
      ...(context.suffix ? { suffix: context.suffix } : {}),
      ...sourceFields,
    };
  }
  if (context.kind === "translation_followup") {
    const modeLabel =
      context.mode === "explanation"
        ? t
          ? t("chat.ref.explanation")
          : "解释"
        : t
          ? t("chat.ref.translation")
          : "译文";
    const text = truncateLabel(context.selectedText, 28);
    return {
      id: intent.intentId,
      kind: "selection",
      label: t ? t("chat.ref.followup", { mode: modeLabel, text }) : `${modeLabel}续聊：${text}`,
      text: `原文：${context.selectedText}\n\n${modeLabel}：${context.resultText}`,
      ...sourceFields,
    };
  }
  if (context.kind === "image") {
    const label = truncateLabel(imageLabelFromUrl(context.srcUrl), 34);
    return {
      id: intent.intentId,
      kind: "image",
      label: t ? t("chat.ref.image", { label }) : `图片：${label}`,
      url: context.srcUrl,
      ...sourceFields,
    };
  }
  if (context.kind === "link") {
    const label = truncateLabel(context.label || compactUrlLabel(context.url), 34);
    return {
      id: intent.intentId,
      kind: "link",
      label: t ? t("chat.ref.link", { label }) : `链接：${label}`,
      url: context.url,
      ...sourceFields,
    };
  }
  const label = truncateLabel(sourceTitle || historySourceLabel(sourceUrl, t), 34);
  return {
    id: intent.intentId,
    kind: "page",
    label: t ? t("chat.ref.page", { label }) : `页面：${label}`,
    ...(sourceUrl ? { url: sourceUrl } : {}),
    ...sourceFields,
  };
}

export function buildSendEnvironment(
  relatedPages: Array<{ title: string; url: string; text: string }> | undefined,
  references: readonly ComposerContextReference[],
): AgentEnvironmentContext | undefined {
  const selectionRef = references.find((item) => item.kind === "selection" && item.text?.trim());
  const parsedSource = selectionRef?.sourceUrl ? URL.parse(selectionRef.sourceUrl) : null;
  const existingPageUrls = new Set(
    references.filter((item) => item.kind === "page" && item.url).map((item) => item.url as string),
  );
  const relatedPageRefs: ComposerContextReference[] = (relatedPages ?? [])
    .filter((page) => page.url && !existingPageUrls.has(page.url))
    .map((page) => ({
      id: `page:${page.url}`,
      kind: "page" as const,
      label: page.title.trim() || page.url,
      url: page.url,
    }));
  const mergedReferences = [...references, ...relatedPageRefs].slice(0, MAX_CONTEXT_REFERENCES);
  const environment: AgentEnvironmentContext = {
    ...(relatedPages?.length ? { relatedPages } : {}),
    ...(selectionRef?.text
      ? {
          selection: {
            text: selectionRef.text,
            ...(parsedSource?.host ? { sourceHost: parsedSource.host.slice(0, 180) } : {}),
            ...(parsedSource?.pathname ? { sourcePath: parsedSource.pathname.slice(0, 600) } : {}),
          },
        }
      : {}),
    ...(mergedReferences.length
      ? {
          references: mergedReferences.map((item) => ({
            kind: item.kind,
            label: item.label,
            ...(item.text === undefined ? {} : { text: item.text }),
            ...(item.prefix === undefined ? {} : { prefix: item.prefix }),
            ...(item.suffix === undefined ? {} : { suffix: item.suffix }),
            ...(item.url === undefined ? {} : { url: item.url }),
            ...(item.sourceTitle === undefined ? {} : { sourceTitle: item.sourceTitle }),
            ...(item.sourceUrl === undefined ? {} : { sourceUrl: item.sourceUrl }),
            ...(item.sourceMessageId === undefined
              ? {}
              : { sourceMessageId: item.sourceMessageId }),
          })),
        }
      : {}),
  };
  return Object.keys(environment).length > 0 ? environment : undefined;
}

function encodeTextFragmentPart(value: string): string {
  return encodeURIComponent(value).replace(/-/gu, "%2D");
}

function sliceFragmentEdge(text: string, side: "start" | "end", maxChars = 36): string {
  const words = text.split(/\s+/u).filter(Boolean);
  if (words.length >= 6) {
    const picked = side === "start" ? words.slice(0, 5) : words.slice(-5);
    const joined = picked.join(" ");
    if (joined.length <= maxChars + 24) return joined;
  }
  const chars = Array.from(text);
  return side === "start"
    ? chars.slice(0, maxChars).join("").trim()
    : chars.slice(-maxChars).join("").trim();
}

/**
 * Appends a WICG Scroll-To-Text-Fragment (`:~:text=...`) directive to an HTTP(S) URL so Chrome
 * natively scrolls to and highlights the quoted excerpt when reopening a closed source tab.
 */
export function buildTextFragmentUrl(rawUrl: string, rawText: string): string {
  const normalized = rawText.replace(/\s+/gu, " ").trim();
  if (!normalized) return rawUrl;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return rawUrl;
  const existingHash = parsed.hash.replace(/^#/u, "").split(":~:")[0] ?? "";
  let directive: string;
  if (normalized.length <= 80) {
    directive = `:~:text=${encodeTextFragmentPart(normalized)}`;
  } else {
    const start = sliceFragmentEdge(normalized, "start");
    const end = sliceFragmentEdge(normalized, "end");
    if (!start || !end) return rawUrl;
    directive = `:~:text=${encodeTextFragmentPart(start)},${encodeTextFragmentPart(end)}`;
  }
  parsed.hash = `${existingHash}${directive}`;
  return parsed.href;
}

export function unavailablePageHint(
  rawUrl: string | undefined,
  t?: TranslateFn,
): string | undefined {
  if (!rawUrl) return undefined;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return undefined;
  }
  const next = t
    ? t("chat.pureChatFallback")
    : "当前将使用纯对话模式；如需处理此页内容，也可以复制文字粘贴到这里。";
  if (isPdfViewerUrl(rawUrl)) return undefined;
  if (
    url.hostname === "chromewebstore.google.com" ||
    (url.hostname === "chrome.google.com" && url.pathname.startsWith("/webstore"))
  )
    return t
      ? t("chat.webstoreUnsupported", { fallback: next })
      : `Chrome 扩展商店禁止扩展读取和操作页面。${next}`;
  if (!["http:", "https:", "file:"].includes(url.protocol))
    return t
      ? t("chat.internalPageUnsupported", { fallback: next })
      : `浏览器内部页不支持页面读取与操作。${next}`;
  return undefined;
}

export class DraftFlushError extends Error {
  constructor(cause: unknown) {
    super("Conversation draft flush failed", { cause });
  }
}

export class DraftTaskCreationError extends Error {
  constructor(cause: unknown) {
    super("Conversation task creation failed", { cause });
  }
}

export const STALE_RUN_CONFLICT_PATTERN =
  /the conversation already has an active run|only an idle conversation can be continued|the active conversation cannot be changed/i;

export function isStaleRunConflictError(error: unknown): boolean {
  return error instanceof Error && STALE_RUN_CONFLICT_PATTERN.test(error.message);
}

export function errorText(error: unknown, fallback: string, t?: TranslateFn): string {
  const rootCause =
    error instanceof DraftFlushError || error instanceof DraftTaskCreationError
      ? (error.cause ?? error)
      : error;
  const rootMessage = rootCause instanceof Error ? rootCause.message : String(rootCause ?? "");
  if (/extension context invalidated|receiving end does not exist/iu.test(rootMessage)) {
    return "扩展已更新或后台已重启，请关闭并重新打开侧边栏后重试。";
  }
  if (error instanceof DraftFlushError)
    return t ? t("chat.error.draftFlush") : "草稿保存失败，已保留原目标和输入，请重试。";
  if (error instanceof DraftTaskCreationError)
    return t
      ? t("chat.error.draftTaskCreate")
      : "草稿已保存，但创建任务失败；原目标和草稿均已保留，请重试。";
  const message = error instanceof Error ? error.message : "";
  if (message.includes("The followed tab is not available"))
    return t
      ? t("errors.targetUnavailable")
      : "原执行页面已关闭或不可用，输入已保留。切换到任意网页后重新发送即可继续。";
  if (/sender document is not registered|STALE_TARGET/i.test(message))
    return `${PAGE_CONTEXT_ERROR.summary}。${PAGE_CONTEXT_ERROR.hint}输入已保留。`;
  const isLiveConfigMessage = /实时视频流|Gemini Live|Live\s*(模式|会话|Interactions)/iu.test(
    message,
  );
  if (!isLiveConfigMessage && /no active provider|配置.*模型/i.test(message))
    return t ? t("errors.noActiveProvider") : "尚未配置模型，请先在设置中填写 API。";
  if (/no pending approval exists/i.test(message))
    return t ? t("errors.noPendingApproval") : "该权限请求已失效或已处理";
  if (STALE_RUN_CONFLICT_PATTERN.test(message))
    return t
      ? t("errors.staleRunConflict")
      : "当前会话已有进行中或待确认的任务，已为你同步最新状态，请先处理或停止后再继续。";
  return message || fallback;
}
