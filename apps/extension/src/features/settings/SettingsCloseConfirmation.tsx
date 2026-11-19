import { createPortal } from "react-dom";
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
        aria-label="确认关闭设置"
        aria-describedby="wa-settings-close-message"
      >
        <p id="wa-settings-close-message">
          {error
            ? "配置保存失败，请重试保存后关闭。"
            : saving
              ? closeWhenSaved
                ? "正在保存配置，完成后关闭。"
                : "正在保存配置，保存完成后可确认关闭。"
              : hasUnsavedChanges
                ? "设置未能全部保存。未保存的更改会在关闭时丢弃。"
                : "确认关闭设置？已填写的配置会自动保存。"}
        </p>
        {error ? <p role="alert">{error}</p> : null}
        <div className="wa-settings-close-actions">
          <button
            type="button"
            className={sidepanel ? "wa-set-btn" : "wa-settings-button"}
            data-settings-close-cancel
            onClick={onCancel}
          >
            取消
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
                重试保存并关闭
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
                不再提醒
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
                确认关闭
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    root.getOverlayContainer(),
  );
}
