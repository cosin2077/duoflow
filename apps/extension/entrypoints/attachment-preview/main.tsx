import { PRODUCT_NAME } from "@web-assist/brand";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArtifactPreviewDialog, downloadArtifactFile } from "../../src/features/artifacts/preview";
import type { ResolvedArtifact } from "../../src/features/artifacts/service";
import { chromeArtifactSource } from "../../src/features/artifacts/source";
import { ChromeI18nProvider } from "../../src/platform/i18n/I18nContext";
import { ensureOpenUiShadowRoot, UiRootProvider } from "../../src/platform/ui/ui-root";
import styles from "../../src/styles/shared.css?inline";
import "../../src/styles/shared.css";

document.title = `附件预览 · ${PRODUCT_NAME}`;

function AttachmentPreviewPage() {
  const [artifact, setArtifact] = useState<ResolvedArtifact>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let active = true;
    void chromeArtifactSource
      .get(location.hash.slice(1))
      .then((value) => {
        if (active) setArtifact(value);
      })
      .catch(() => {
        if (active) setError("附件不存在或无法读取。");
      });
    return () => {
      active = false;
    };
  }, []);
  if (error) return <p role="alert">{error}</p>;
  return artifact ? (
    <ArtifactPreviewDialog
      artifact={artifact}
      onClose={() => window.close()}
      onDownload={() => downloadArtifactFile(artifact)}
    />
  ) : (
    <p role="status">正在读取附件…</p>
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
