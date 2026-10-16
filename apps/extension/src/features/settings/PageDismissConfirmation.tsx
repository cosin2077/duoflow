import { createPortal } from "react-dom";
import { useUiRoot } from "../../platform/ui/ui-root";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";

export function PageDismissConfirmation({
  onCancel,
  onConfirm,
  saving,
  error,
}: {
  onCancel(): void;
  onConfirm(): void;
  saving: boolean;
  error?: string | undefined;
}) {
  const root = useUiRoot();
  const dialog = useManagedDialog<HTMLDivElement>(onCancel, "[data-page-dismiss-cancel]");
  return createPortal(
    <div className="wa-settings-close-backdrop" role="presentation">
      <div
        ref={dialog}
        className="wa-settings-close-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-label="关闭本页 Web Assist"
        aria-describedby="wa-page-dismiss-message"
      >
        <p id="wa-page-dismiss-message">
          隐藏本页浮动按钮、面板和选区入口，刷新页面后恢复。正在运行的任务继续执行。
        </p>
        {error ? <p role="alert">{error}</p> : null}
        {saving ? <p role="status">正在保存设置，完成后关闭本页界面。</p> : null}
        <div className="wa-settings-close-actions">
          <button
            type="button"
            className="wa-settings-button"
            data-page-dismiss-cancel
            onClick={onCancel}
          >
            取消
          </button>
          <button
            type="button"
            className="wa-settings-button"
            disabled={saving}
            onClick={onConfirm}
          >
            {error ? "重试保存并关闭本页" : "确认关闭本页"}
          </button>
        </div>
      </div>
    </div>,
    root.getOverlayContainer(),
  );
}
