import { AlertCircle, RotateCw } from "lucide-react";
import { useEffect } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { Spinner } from "../../platform/ui/Spinner";
import { Composer, type ComposerProps } from "./Composer";
import { useConversationDraftState } from "./use-conversation-draft";

export interface DraftComposerSlotProps extends Omit<ComposerProps, "draft" | "attachments"> {
  providerNotConfigured?: boolean | undefined;
  onDraftReadyChange: (ready: boolean) => void;
}

/**
 * Owns `useConversationDraftState` at the composer boundary so typing in the textarea does not
 * re-render `ChatShell`, `MessageList`, or `ConversationMenu` on every keystroke.
 */
export function DraftComposerSlot({
  providerNotConfigured,
  onDraftReadyChange,
  draftController,
  conversationId,
  ...composerProps
}: DraftComposerSlotProps) {
  const { t } = useI18n();
  const {
    view: draftView,
    error: draftLoadError,
    retry: retryDraft,
  } = useConversationDraftState(draftController, conversationId);
  const ready = Boolean(draftView);
  useEffect(() => {
    onDraftReadyChange(ready);
  }, [ready, onDraftReadyChange]);
  if (draftView && !providerNotConfigured) {
    return (
      <Composer
        {...composerProps}
        conversationId={conversationId}
        draftController={draftController}
        draft={draftView.draft}
        attachments={draftView.attachments}
      />
    );
  }
  if (providerNotConfigured) return null;
  return (
    <div className={`wa-composer wa-composer-loading${draftLoadError ? " is-error" : ""}`}>
      <div
        className={`wa-composer-card wa-composer-card-loading${draftLoadError ? " is-error" : ""}`}
      >
        <textarea
          aria-label={draftLoadError ? t("composer.label") : t("chat.draftLoadingLabel")}
          disabled
          rows={1}
          placeholder=""
        />
        {draftLoadError ? (
          <div className="wa-composer-toolbar wa-composer-loading-bar is-error" role="alert">
            <span className="wa-composer-loading-message">
              <AlertCircle
                size={14}
                aria-hidden="true"
                className="wa-composer-loading-error-icon"
              />
              <span>{t("chat.draftLoadErrorNotice")}</span>
            </span>
            <button type="button" className="wa-composer-draft-retry" onClick={retryDraft}>
              <RotateCw size={12} aria-hidden="true" />
              <span>{t("chat.draftRetry")}</span>
            </button>
          </div>
        ) : (
          <div className="wa-composer-toolbar wa-composer-loading-bar">
            <span className="wa-composer-loading-status" role="status">
              <Spinner size={14} />
              <span>{t("chat.draftLoadingPlaceholder")}</span>
            </span>
            <span className="wa-composer-loading-send" aria-hidden="true" />
          </div>
        )}
      </div>
    </div>
  );
}
