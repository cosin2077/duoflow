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
  const { t, locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith("zh");
  const [artifact, setArtifact] = useState<ResolvedArtifact>();
  const [loadFailed, setLoadFailed] = useState(false);
  const hashId = location.hash.slice(1).trim();
  useEffect(() => {
    document.title = t("pageTitle.attachmentPreview", { product: PRODUCT_NAME });
  }, [t]);
  useEffect(() => {
    let active = true;
    if (!hashId) {
      setLoadFailed(true);
      return;
    }
    void chromeArtifactSource
      .get(hashId)
      .then((value) => {
        if (active) setArtifact(value);
      })
      .catch(() => {
        if (active) setLoadFailed(true);
      });
    return () => {
      active = false;
    };
  }, [hashId]);
  if (loadFailed) {
    const detail = !hashId
      ? isZh
        ? "当前链接缺少有效的附件标识参数，请从侧边栏对话中重新打开附件。"
        : "This preview link is missing an attachment ID. Reopen the attachment from a conversation."
      : isZh
        ? "该附件可能已被清理、过期或不再存在于本机缓存中。"
        : "This attachment may have been removed or is no longer available in local storage.";
    return (
      <main
        className="wa-root"
        style={{
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          padding: "24px",
          background: "var(--wa-paper)",
          color: "var(--wa-ink)",
          boxSizing: "border-box",
        }}
      >
        <section
          role="alert"
          style={{
            width: "min(440px, 100%)",
            padding: "24px",
            borderRadius: "var(--wa-radius-lg, 14px)",
            border: "1px solid var(--wa-line)",
            background: "var(--wa-paper-raised, var(--wa-paper))",
            boxShadow: "var(--wa-shadow-md, 0 8px 24px rgba(15, 23, 42, 0.12))",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
          }}
        >
          <div style={{ fontSize: "13px", fontWeight: 600, color: "var(--wa-ink-soft)" }}>
            {PRODUCT_NAME}
          </div>
          <h1 style={{ margin: 0, fontSize: "17px", lineHeight: 1.4, fontWeight: 600 }}>
            {t("attachment.notFound")}
          </h1>
          <p style={{ margin: 0, fontSize: "13px", lineHeight: 1.6, color: "var(--wa-ink-soft)" }}>
            {detail}
          </p>
          <div style={{ display: "flex", gap: "8px", marginTop: "4px" }}>
            <button
              type="button"
              onClick={() => window.close()}
              style={{
                padding: "7px 14px",
                borderRadius: "var(--wa-radius-sm, 8px)",
                border: "1px solid var(--wa-line)",
                background: "var(--wa-fill, transparent)",
                color: "var(--wa-ink)",
                fontSize: "13px",
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              {isZh ? "关闭页面" : "Close tab"}
            </button>
          </div>
        </section>
      </main>
    );
  }
  return artifact ? (
    <ArtifactPreviewDialog
      artifact={artifact}
      onClose={() => window.close()}
      onDownload={() => downloadArtifactFile(artifact)}
    />
  ) : (
    <main
      className="wa-root"
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        background: "var(--wa-paper)",
        color: "var(--wa-ink-soft)",
        fontSize: "13px",
      }}
    >
      <p role="status">{t("attachment.loading")}</p>
    </main>
  );
}

mountExtensionSurface({
  surfaceName: "Attachment preview",
  initialTitle: PRODUCT_NAME,
  shadowStyles: [styles],
  children: <AttachmentPreviewPage />,
});
