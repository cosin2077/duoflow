import { PRODUCT_NAME } from "@duoflow/brand";
import { useEffect, useState } from "react";
import { mountExtensionSurface } from "../../src/app/mount-extension-surface";
import { ArtifactPreviewDialog, downloadArtifactFile } from "../../src/features/artifacts/preview";
import type { ResolvedArtifact } from "../../src/features/artifacts/service";
import { chromeArtifactSource } from "../../src/features/artifacts/source";
import { useI18n } from "../../src/platform/i18n/I18nContext";
import "../../src/styles/host-document.css";
import styles from "../../src/styles/shared.css?inline";

function AttachmentPreviewPage() {
  const { t } = useI18n();
  const [artifact, setArtifact] = useState<ResolvedArtifact>();
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    document.title = t("pageTitle.attachmentPreview", { product: PRODUCT_NAME });
  }, [t]);
  useEffect(() => {
    let active = true;
    void chromeArtifactSource
      .get(location.hash.slice(1))
      .then((value) => {
        if (active) setArtifact(value);
      })
      .catch(() => {
        if (active) setLoadFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);
  if (loadFailed) return <p role="alert">{t("attachment.notFound")}</p>;
  return artifact ? (
    <ArtifactPreviewDialog
      artifact={artifact}
      onClose={() => window.close()}
      onDownload={() => downloadArtifactFile(artifact)}
    />
  ) : (
    <p role="status">{t("attachment.loading")}</p>
  );
}

mountExtensionSurface({
  surfaceName: "Attachment preview",
  initialTitle: PRODUCT_NAME,
  shadowStyles: [styles],
  children: <AttachmentPreviewPage />,
});
