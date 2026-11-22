import { PRODUCT_NAME } from "@web-assist/brand";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArtifactPreviewDialog, downloadArtifactFile } from "../../src/features/artifacts/preview";
import type { ResolvedArtifact } from "../../src/features/artifacts/service";
import { chromeArtifactSource } from "../../src/features/artifacts/source";
import { ChromeI18nProvider, useI18n } from "../../src/platform/i18n/I18nContext";
import { ensureOpenUiShadowRoot, UiRootProvider } from "../../src/platform/ui/ui-root";
import styles from "../../src/styles/shared.css?inline";
import "../../src/styles/shared.css";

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
const host = document.getElementById("root");
if (!host) throw new Error("Attachment preview root is missing");
const mount = ensureOpenUiShadowRoot(host, [styles]);
createRoot(mount).render(
  <ChromeI18nProvider syncDocumentLang>
    <UiRootProvider container={mount}>
      <AttachmentPreviewPage />
    </UiRootProvider>
  </ChromeI18nProvider>,
);
