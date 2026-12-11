import { X } from "lucide-react";
import { useRef } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../platform/i18n/I18nContext";
import { deepActiveElement, useUiRoot } from "../../platform/ui/ui-root";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import { requestPreviewHtml } from "../trajectory/viewer";

export function RequestPreview({ value, onClose }: { value: unknown; onClose(): void }) {
  const { t } = useI18n();
  const uiRoot = useUiRoot();
  const trigger = useRef(deepActiveElement(document));
  const ref = useManagedDialog<HTMLDivElement>(onClose, "button");
  const dialog = (
    // biome-ignore lint/a11y/noStaticElementInteractions: Backdrop click closes modal; keyboard Escape is handled by useManagedDialog.
    <div
      className="wa-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="wa-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("requestPreview.dialogAria")}
        ref={ref}
      >
        <header className="wa-dialog-header">
          <strong className="wa-dialog-title">{t("requestPreview.dialogAria")}</strong>
          <button
            type="button"
            className="wa-dialog-close"
            aria-label={t("common.close")}
            onClick={onClose}
          >
            <X aria-hidden="true" size={14} />
            <span>{t("common.close")}</span>
          </button>
        </header>
        <iframe
          className="wa-dialog-frame"
          title={t("requestPreview.iframeTitle")}
          sandbox=""
          srcDoc={requestPreviewHtml(value)}
        />
      </div>
    </div>
  );
  return createPortal(dialog, uiRoot.getOverlayContainer(trigger.current));
}
