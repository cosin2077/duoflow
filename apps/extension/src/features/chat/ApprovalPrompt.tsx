import type { CanonicalMessage, ToolCall } from "@web-assist/contracts";
import { AlertTriangle } from "lucide-react";
import { useEffect, useState } from "react";
import { chromeArtifactSource } from "../artifacts/source";
import { type ApprovalScope, isConversationManager } from "../tools/approval-scope";
import {
  type ApprovalAttachmentMetadata,
  conversationAttachmentIds,
  conversationAttachmentMetadata,
  toolApprovalAttachmentReferences,
  toolApprovalDetails,
} from "./tool-presentation";

function siteHost(formAction: string | undefined): string | undefined {
  if (!formAction) return undefined;
  try {
    return new URL(formAction).host || undefined;
  } catch {
    return undefined;
  }
}

export function ApprovalPrompt({
  call,
  messages = [],
  error,
  allowConversation = false,
  onResolve,
}: {
  call: ToolCall;
  messages?: readonly CanonicalMessage[] | undefined;
  error?: string | undefined;
  allowConversation?: boolean | undefined;
  onResolve(decision: "approve" | "reject", scope?: ApprovalScope): void;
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

  return (
    <section
      className={`wa-approval-prompt${allowConversation && isConversationManager(call.name) ? " wa-approval-conversation" : ""}`}
      aria-labelledby={`approval-title-${call.id}`}
    >
      <AlertTriangle aria-hidden="true" />
      <div>
        <h3 id={`approval-title-${call.id}`}>Agent 请求权限</h3>
        {call.approvalContext?.kind === "page_commit" ? (
          <>
            <strong className="wa-approval-action">将向此站提交</strong>
            <p>{call.approvalContext.action}</p>
            {siteHost(call.approvalContext.formAction) ? (
              <p className="wa-approval-site">站点 {siteHost(call.approvalContext.formAction)}</p>
            ) : null}
            <details className="wa-approval-technical">
              <summary>技术信息</summary>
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
            <p>拒绝后不会执行，Agent 将停止该操作</p>
          </>
        ) : (
          <>
            <strong>{call.name}</strong>
            <p>
              {call.capability.risk} · {call.capability.effect} · 当前 Run 与站点
            </p>
            <pre>{toolApprovalDetails(call, attachmentMetadata)}</pre>
          </>
        )}
        {allowConversation && isConversationManager(call.name) ? (
          <p>
            本会话允许后，此管理工具的后续写操作不再询问，包含不同正文、资源、操作类型和作用域；其他工具单独授权。切换对话、刷新或关闭审批界面后失效。
          </p>
        ) : null}
        {error ? <p role="alert">{error}</p> : null}
        <div className="wa-approval-actions">
          <button type="button" onClick={() => onResolve("reject")}>
            拒绝
          </button>
          <button
            type="button"
            onClick={(event) => {
              if (event.isTrusted) onResolve("approve", "once");
            }}
          >
            批准并继续
          </button>
          {allowConversation && isConversationManager(call.name) ? (
            <button
              type="button"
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
