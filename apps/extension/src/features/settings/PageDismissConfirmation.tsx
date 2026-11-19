import { PRODUCT_NAME } from "@web-assist/brand";
import { createPortal } from "react-dom";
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
        aria-label={`关闭本页 ${PRODUCT_NAME}`}
        aria-describedby="wa-page-dismiss-message"
      >
        <p id="wa-page-dismiss-message">
          隐藏本页浮动按钮、面板和选区入口，刷新页面后恢复。正在运行的任务继续执行。
        </p>
        <div className="wa-settings-close-actions">
          <button
            type="button"
            className="wa-settings-button"
            data-page-dismiss-cancel
            onClick={onCancel}
          >
            取消
          </button>
          <button type="button" className="wa-settings-button" onClick={onConfirm}>
            确认关闭本页
          </button>
        </div>
      </div>
    </div>,
    root.getOverlayContainer(),
  );
}
