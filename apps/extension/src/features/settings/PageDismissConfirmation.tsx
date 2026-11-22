import { PRODUCT_NAME } from "@web-assist/brand";
import { createPortal } from "react-dom";
import { useI18n } from "../../platform/i18n/I18nContext";
import { useUiRoot } from "../../platform/ui/ui-root";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";

export function PageDismissConfirmation({
  onCancel,
  onConfirm,
  trigger,
}: {
  onCancel(): void;
  onConfirm(): void;
  trigger: HTMLButtonElement;
}) {
  const { t } = useI18n();
  const root = useUiRoot();
  const dialog = useManagedDialog<HTMLDivElement>(onCancel, "[data-page-dismiss-cancel]", {
    trigger,
  });
  return createPortal(
    <div className="wa-settings-close-backdrop" role="presentation">
      <div
        ref={dialog}
        className="wa-settings-close-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-label={t("settings.pageDismiss.aria", { product: PRODUCT_NAME })}
        aria-describedby="wa-page-dismiss-message"
      >
        <p id="wa-page-dismiss-message">{t("settings.pageDismiss.message")}</p>
        <div className="wa-settings-close-actions">
          <button
            type="button"
            className="wa-settings-button"
            data-page-dismiss-cancel
            onClick={onCancel}
          >
            {t("common.cancel")}
          </button>
          <button type="button" className="wa-settings-button" onClick={onConfirm}>
            {t("settings.pageDismiss.confirm")}
          </button>
        </div>
      </div>
    </div>,
    root.getOverlayContainer(),
  );
}
