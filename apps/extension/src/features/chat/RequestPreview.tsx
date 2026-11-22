import { useI18n } from "../../platform/i18n/I18nContext";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import { requestPreviewHtml } from "../trajectory/viewer";
export function RequestPreview({ value, onClose }: { value: unknown; onClose(): void }) {
  const { t } = useI18n();
  const ref = useManagedDialog<HTMLDivElement>(onClose, "button");
  return (
    <div className="wa-dialog-backdrop">
      <div
        className="wa-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("requestPreview.dialogAria")}
        ref={ref}
      >
        <button type="button" onClick={onClose}>
          {t("common.close")}
        </button>
        <iframe
          title={t("requestPreview.iframeTitle")}
          sandbox=""
          srcDoc={requestPreviewHtml(value)}
          style={{ width: "min(720px,85vw)", height: "60vh", border: 0 }}
        />
      </div>
    </div>
  );
}
