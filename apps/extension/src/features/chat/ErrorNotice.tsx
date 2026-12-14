import type { CanonicalMessage } from "@duoflow/contracts";
import { useState } from "react";
import { presentError } from "./error-presentation";
import type { MessageActionResult } from "./MessageList";

export function ErrorNotice({
  message,
  latest,
  onRetry,
  onEditResend,
  onOpenSettings,
}: {
  message: CanonicalMessage;
  latest: boolean;
  onRetry?: (() => MessageActionResult) | undefined;
  onEditResend?: (() => void) | undefined;
  onOpenSettings?: (() => void) | undefined;
}) {
  const presented = presentError(message.content);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  return (
    <div className="wa-error-card">
      <strong>{presented.summary}</strong>
      {presented.hint ? <span className="wa-error-hint">{presented.hint}</span> : null}
      {latest ? (
        <div className="wa-error-actions">
          {onRetry ? (
            <button
              type="button"
              className="wa-error-action-primary"
              disabled={retrying}
              onClick={() => {
                setRetrying(true);
                void Promise.resolve(onRetry()).finally(() => setRetrying(false));
              }}
            >
              {retrying ? "重试中…" : "重试"}
            </button>
          ) : null}
          {onEditResend ? (
            <button type="button" className="wa-error-action-secondary" onClick={onEditResend}>
              编辑后重发
            </button>
          ) : null}
          {onOpenSettings && presented.settingsRelated ? (
            <button type="button" className="wa-error-action-secondary" onClick={onOpenSettings}>
              打开设置
            </button>
          ) : null}
          {presented.detail && presented.detail !== presented.summary ? (
            <button
              type="button"
              className="wa-error-action-quiet"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              {detailsOpen ? "收起详情" : "详情"}
            </button>
          ) : null}
        </div>
      ) : null}
      {detailsOpen ? <pre className="wa-error-detail">{presented.detail}</pre> : null}
    </div>
  );
}
