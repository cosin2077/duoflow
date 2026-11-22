import { createPortal } from "react-dom";
import { useI18n } from "../../platform/i18n/I18nContext";
import { useUiRoot } from "../../platform/ui/ui-root";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import { useSettingsDesign } from "./SettingsDesign";

export function SettingsCloseConfirmation({
  onCancel,
  onConfirm,
  onDontRemind,
  onRetry,
  saving,
  closeWhenSaved = true,
  hasUnsavedChanges = false,
  error,
  canRemember,
  retryAvailable = true,
}: {
  onCancel(): void;
  onConfirm(): void;
  onDontRemind(): void;
  onRetry(): void;
  saving: boolean;
  closeWhenSaved?: boolean;
  hasUnsavedChanges?: boolean;
  error?: string | undefined;
  canRemember: boolean;
  retryAvailable?: boolean;
}) {
  const { t } = useI18n();
  const sidepanel = useSettingsDesign();
  const root = useUiRoot();
  const dialog = useManagedDialog<HTMLDivElement>(onCancel, "[data-settings-close-cancel]");
  return createPortal(
    <div className="wa-settings-close-backdrop" role="presentation">
      <div
        ref={dialog}
        className="wa-settings-close-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-label={t("settings.closeConfirm.aria")}
        aria-describedby="wa-settings-close-message"
      >
        <p id="wa-settings-close-message">
          {error
            ? t("settings.closeConfirm.saveError")
            : saving
              ? closeWhenSaved
                ? t("settings.closeConfirm.savingAndClose")
                : t("settings.closeConfirm.savingWait")
              : hasUnsavedChanges
                ? t("settings.closeConfirm.unsaved")
                : t("settings.closeConfirm.ready")}
        </p>
        {error ? <p role="alert">{error}</p> : null}
        <div className="wa-settings-close-actions">
          <button
            type="button"
            className={sidepanel ? "wa-set-btn" : "wa-settings-button"}
            data-settings-close-cancel
            onClick={onCancel}
          >
            {t("common.cancel")}
          </button>
          {error ? (
            retryAvailable ? (
              <button
                type="button"
                className={
                  sidepanel
                    ? "wa-set-btn wa-primary-command"
                    : "wa-settings-button wa-primary-command"
                }
                disabled={saving}
                onClick={onRetry}
              >
                {t("settings.closeConfirm.retryAndClose")}
              </button>
            ) : null
          ) : (
            <>
              <button
                type="button"
                className={
                  sidepanel
                    ? "wa-set-btn wa-settings-close-quiet"
                    : "wa-settings-button wa-settings-close-quiet"
                }
                disabled={saving || !canRemember}
                onClick={onDontRemind}
              >
                {t("settings.closeConfirm.dontRemind")}
              </button>
              <button
                type="button"
                className={
                  sidepanel
                    ? "wa-set-btn wa-primary-command"
                    : "wa-settings-button wa-primary-command"
                }
                disabled={saving}
                onClick={onConfirm}
              >
                {t("settings.closeConfirm.confirm")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    root.getOverlayContainer(),
  );
}
