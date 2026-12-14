import { X } from "lucide-react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { ArtifactPreviewDialog, downloadArtifactFile } from "../artifacts/preview";
import type { ResolvedArtifact } from "../artifacts/service";
import type { FollowedTab } from "./active-tab";
import { unavailablePageHint } from "./sidepanel-chat-helpers";

export function SidePanelInlineAlerts({
  closedTabRecoveryActive,
  browsedTab,
  onClosedTabRecovery,
  onDismissClosedTabRecovery,
  loadError,
  hasError,
  onRetryLoad,
  onDismissLoadError,
  previewArtifact,
  onClosePreviewArtifact,
}: {
  closedTabRecoveryActive: boolean;
  browsedTab: FollowedTab | undefined;
  onClosedTabRecovery(mode: "current" | "unbound"): void;
  onDismissClosedTabRecovery(): void;
  loadError: string | undefined;
  hasError: boolean;
  onRetryLoad(): void;
  onDismissLoadError(): void;
  previewArtifact: ResolvedArtifact | undefined;
  onClosePreviewArtifact(): void;
}) {
  const { t } = useI18n();
  return (
    <>
      {closedTabRecoveryActive ? (
        <div className="wa-sidepanel-load-error is-inline is-recovery" role="alert">
          <span>{t("chat.closedTabRecovery.prompt")}</span>
          <div className="wa-sidepanel-load-error-actions">
            {browsedTab?.url && !unavailablePageHint(browsedTab.url) ? (
              <button type="button" onClick={() => onClosedTabRecovery("current")}>
                {t("chat.closedTabRecovery.continueOnCurrent")}
              </button>
            ) : null}
            <button type="button" onClick={() => onClosedTabRecovery("unbound")}>
              {t("chat.closedTabRecovery.continueUnbound")}
            </button>
            <button
              type="button"
              className="wa-sidepanel-load-error-dismiss"
              aria-label={t("common.close")}
              onClick={onDismissClosedTabRecovery}
            >
              <X aria-hidden="true" size={14} />
            </button>
          </div>
        </div>
      ) : null}
      {loadError !== undefined && !hasError ? (
        <div className="wa-sidepanel-load-error is-inline" role="alert">
          <span>{loadError}</span>
          <div className="wa-sidepanel-load-error-actions">
            <button type="button" onClick={onRetryLoad}>
              {t("common.retry")}
            </button>
            <button
              type="button"
              className="wa-sidepanel-load-error-dismiss"
              aria-label={t("common.close")}
              onClick={onDismissLoadError}
            >
              <X aria-hidden="true" size={14} />
            </button>
          </div>
        </div>
      ) : null}
      {previewArtifact ? (
        <ArtifactPreviewDialog
          artifact={previewArtifact}
          onClose={onClosePreviewArtifact}
          onDownload={() => downloadArtifactFile(previewArtifact)}
        />
      ) : null}
    </>
  );
}
