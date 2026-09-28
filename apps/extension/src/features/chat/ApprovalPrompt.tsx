import type { CanonicalMessage, ToolCall } from "@web-assist/contracts";
import { AlertTriangle } from "lucide-react";
import { useEffect, useState } from "react";
import { chromeArtifactSource } from "../artifacts/source";
import {
  conversationAttachmentIds,
  conversationAttachmentMetadata,
  toolApprovalAttachmentReferences,
  toolApprovalDetails,
  type ApprovalAttachmentMetadata,
} from "./tool-presentation";

export function ApprovalPrompt({
  call,
  messages = [],
  error,
  onResolve,
}: {
  call: ToolCall;
  messages?: readonly CanonicalMessage[] | undefined;
  error?: string | undefined;
  onResolve(decision: "approve" | "reject"): void;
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
  }, [call.id, call.name, conversationIdsKey, requestedIdsKey]);

  return (
    <section className="wa-approval-prompt" aria-labelledby={`approval-title-${call.id}`}>
      <AlertTriangle aria-hidden="true" />
      <div>
        <h3 id={`approval-title-${call.id}`}>需要批准的操作</h3>
        <strong>{call.name}</strong>
        <p>
          {call.capability.risk} · {call.capability.effect} · 当前 Run 与站点
        </p>
        <pre>{toolApprovalDetails(call, attachmentMetadata)}</pre>
        {error ? <p role="alert">{error}</p> : null}
        <div className="wa-approval-actions">
          <button type="button" onClick={() => onResolve("reject")}>
            拒绝
          </button>
          <button type="button" onClick={() => onResolve("approve")}>
            批准并继续
          </button>
        </div>
      </div>
    </section>
  );
}
