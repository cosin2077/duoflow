import { useEffect } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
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
    <div className="wa-composer wa-composer-loading">
      <textarea
        aria-label={draftLoadError ? t("composer.label") : t("chat.draftLoadingLabel")}
        disabled
        placeholder={
          draftLoadError ? t("chat.draftLoadErrorPlaceholder") : t("chat.draftLoadingPlaceholder")
        }
      />
      <div role={draftLoadError ? "alert" : "status"}>
        {draftLoadError ? t("chat.draftLoadErrorNotice") : t("chat.draftLoadingPlaceholder")}
        {draftLoadError ? (
          <button type="button" onClick={retryDraft}>
            {t("chat.draftRetry")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
