import type { CanonicalMessage, ToolCall } from "@web-assist/contracts";
import { Shield } from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useState } from "react";
import { chromeArtifactSource } from "../artifacts/source";
import { type ApprovalScope, isConversationManager } from "../tools/approval-scope";
import {
  type ApprovalAttachmentMetadata,
  conversationAttachmentIds,
  conversationAttachmentMetadata,
  toolApprovalAttachmentReferences,
  toolApprovalDetails,
  toolDisplayName,
} from "./tool-presentation";

function approvalTitle(call: ToolCall): string {
  if (call.approvalContext?.kind === "callable_script" || call.name === "call_script")
    return "运行已保存的脚本";
  if (call.name === "run_js") return "运行页面脚本";
  const label = toolDisplayName(call.name);
  return label === call.name ? `运行工具 ${call.name}` : label;
}

function approvalScopeLabel(scope: ToolCall["capability"]["scope"]): string {
  return {
    page: "当前网页",
    browser: "浏览器",
    network: "网络服务",
    local: "本机数据",
  }[scope];
}

function approvalRiskLabel(risk: ToolCall["capability"]["risk"]): string {
  return {
    low: "低风险",
    medium: "中风险",
    high: "高风险",
    critical: "极高风险",
  }[risk];
}

function approvalEffectSummary(effect: ToolCall["capability"]["effect"]): string {
  return {
    read: "读取所需信息，不会主动修改目标内容。",
    "reversible-write": "将执行可撤销的修改。",
    "external-write": "可能对页面、文件或外部服务造成影响；批准前请核对目标和内容。",
  }[effect];
}

function siteHost(formAction: string | undefined): string | undefined {
  if (!formAction) return undefined;
  try {
    return new URL(formAction).host || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Root-path destinations already read as the site itself ("提交查询到 127.0.0.1:4173"), so
 * appending "站点 127.0.0.1:4173" repeated the host with no separating space. A deeper path
 * ("提交表单到 httpbin.org/post") still leaves the site worth naming on its own.
 */
function siteNamedInAction(action: string, formAction: string | undefined): boolean {
  const host = siteHost(formAction);
  return host !== undefined && action.trim().endsWith(host);
}

function preventAccidentalApprovalKey(event: ReactKeyboardEvent<HTMLButtonElement>): void {
  const native = event.nativeEvent;
  if (
    (event.key === "Enter" || event.key === " ") &&
    (native.repeat || native.isComposing || native.keyCode === 229)
  ) {
    // Prevent the browser's native button activation as well as React handlers.
    event.preventDefault();
  }
}

export function ApprovalPrompt({
  call,
  messages = [],
  error,
  allowConversation = false,
  onResolve,
  compact = false,
}: {
  call: ToolCall;
  messages?: readonly CanonicalMessage[] | undefined;
  error?: string | undefined;
  allowConversation?: boolean | undefined;
  onResolve(decision: "approve" | "reject", scope?: ApprovalScope): void;
  compact?: boolean;
}) {
  const [attachmentMetadata, setAttachmentMetadata] = useState<
    ReadonlyMap<string, ApprovalAttachmentMetadata>
  >(() => new Map());
  const requestedIdsKey = JSON.stringify(toolApprovalAttachmentReferences(call));
  const conversationIdsKey = JSON.stringify(conversationAttachmentIds(messages));

  useEffect(() => {
    const requestedIds = JSON.parse(requestedIdsKey) as string[];
    const conversationIds = JSON.parse(conversationIdsKey) as string[];
    const permittedIds = new Set(requestedIds.filter((id) => conversationIds.includes(id)));
    if (call.name !== "upload_files" || permittedIds.size === 0 || typeof chrome === "undefined") {
      setAttachmentMetadata(new Map());
      return;
    }

    let active = true;
    void chromeArtifactSource
      .list()
      .then((artifacts) => {
        if (!active) return;
        setAttachmentMetadata(
          conversationAttachmentMetadata(conversationIds, artifacts, [...permittedIds]),
        );
      })
      .catch(() => {
        if (active) setAttachmentMetadata(new Map());
      });
    return () => {
      active = false;
    };
  }, [call.name, conversationIdsKey, requestedIdsKey]);

  const commitContext =
    call.approvalContext?.kind === "page_commit" ? call.approvalContext : undefined;
  const commitHost = siteHost(commitContext?.formAction);
  // Only name the site separately when the action sentence has not already named it.
  const commitSite =
    commitContext &&
    commitHost &&
    !siteNamedInAction(commitContext.action, commitContext.formAction)
      ? commitHost
      : undefined;

  return (
    <section
      className={`wa-approval-prompt${compact ? " is-compact" : ""}${allowConversation && isConversationManager(call.name) ? " wa-approval-conversation" : ""}`}
      aria-labelledby={`approval-title-${call.id}`}
    >
      <Shield aria-hidden="true" />
      <div className="wa-approval-content">
        <h3
          id={`approval-title-${call.id}`}
          className={compact ? "wa-approval-title" : undefined}
          aria-label="Agent 请求权限"
        >
          {compact ? (
            <>
              <Shield aria-hidden="true" size={16} strokeWidth={1.6} />
              <span>
                {call.approvalContext?.kind === "page_commit"
                  ? `需要确认：${call.approvalContext.action}`
                  : "Agent 请求权限"}
              </span>
              <span className="wa-approval-badge" aria-hidden="true">
                待确认
              </span>
            </>
          ) : (
            <>
              Agent 请求权限
              <span className="wa-approval-badge">待确认</span>
            </>
          )}
        </h3>
        {call.approvalContext?.kind === "page_commit" ? (
          <>
            {!compact ? <strong className="wa-approval-action">将向此站提交</strong> : null}
            {!compact ? (
              <p className="wa-approval-target">
                <code>{call.approvalContext.action}</code>
                {commitSite ? <span className="wa-approval-site">站点 {commitSite}</span> : null}
              </p>
            ) : null}
            <details className="wa-approval-technical">
              <summary
                aria-label={compact ? "技术信息" : undefined}
                className={compact ? "wa-approval-target" : undefined}
              >
                {compact ? (
                  <>
                    <code>{call.approvalContext.target}</code>
                    {siteHost(call.approvalContext.formAction) ? (
                      <span>· {siteHost(call.approvalContext.formAction)}</span>
                    ) : null}
                  </>
                ) : (
                  "技术信息"
                )}
              </summary>
              <p>{call.name} · 风险 PAGE_COMMIT</p>
              <dl className="wa-approval-fields">
                <div>
                  <dt>目标元素</dt>
                  <dd>{call.approvalContext.target}</dd>
                </div>
                {call.approvalContext.formAction ? (
                  <div>
                    <dt>提交到</dt>
                    <dd>
                      {call.approvalContext.method ?? "GET"} {call.approvalContext.formAction}
                    </dd>
                  </div>
                ) : null}
                {call.approvalContext.fields.map((field) => (
                  <div key={field.name}>
                    <dt>{field.name}</dt>
                    <dd>{field.value || "（空）"}</dd>
                  </div>
                ))}
              </dl>
            </details>
            {!compact ? <p>拒绝后不会执行，Agent 将停止该操作</p> : null}
          </>
        ) : (
          <>
            <strong className="wa-approval-action">{approvalTitle(call)}</strong>
            <p className="wa-approval-scope">
              {approvalScopeLabel(call.capability.scope)} ·{" "}
              {approvalRiskLabel(call.capability.risk)}
            </p>
            <p>{approvalEffectSummary(call.capability.effect)}</p>
            {call.approvalContext?.kind === "callable_script" ? (
              <p>
                脚本标识：{call.approvalContext.scriptId} · 已保存版本{" "}
                {call.approvalContext.revision}
              </p>
            ) : null}
            <details className="wa-approval-technical">
              <summary>技术信息</summary>
              <p>
                工具：{call.name} · 风险：{call.capability.risk} · 影响：{call.capability.effect}
              </p>
              {call.approvalContext?.kind === "callable_script" ? (
                <dl className="wa-approval-fields">
                  <div>
                    <dt>脚本标识</dt>
                    <dd>{call.approvalContext.scriptId}</dd>
                  </div>
                  <div>
                    <dt>保存版本</dt>
                    <dd>{call.approvalContext.revision}</dd>
                  </div>
                  <div>
                    <dt>源码摘要</dt>
                    <dd>{call.approvalContext.sourceHash}</dd>
                  </div>
                  <div>
                    <dt>目标文档</dt>
                    <dd>{call.approvalContext.documentId}</dd>
                  </div>
                  <div>
                    <dt>页面</dt>
                    <dd>{call.approvalContext.url}</dd>
                  </div>
                </dl>
              ) : null}
              <pre>{toolApprovalDetails(call, attachmentMetadata)}</pre>
            </details>
          </>
        )}
        {allowConversation && isConversationManager(call.name) ? (
          <p>
            本会话允许后，此管理工具的后续写操作不再询问，包含不同正文、资源、操作类型和作用域；其他工具单独授权。切换对话、刷新或关闭审批界面后失效。
          </p>
        ) : null}
        {error ? (
          <p className="wa-approval-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="wa-approval-actions">
          <button type="button" onClick={() => onResolve("reject")}>
            拒绝
          </button>
          <button
            type="button"
            aria-label="批准并继续"
            onKeyDown={preventAccidentalApprovalKey}
            onClick={(event) => {
              if (event.isTrusted) onResolve("approve", "once");
            }}
          >
            {compact ? "允许" : "批准并继续"}
          </button>
          {allowConversation && isConversationManager(call.name) ? (
            <button
              type="button"
              onKeyDown={preventAccidentalApprovalKey}
              onClick={(event) => {
                if (event.isTrusted) onResolve("approve", "conversation");
              }}
            >
              本会话允许
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
