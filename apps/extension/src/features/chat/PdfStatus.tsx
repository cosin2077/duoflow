import { useI18n } from "../../platform/i18n/I18nContext";
import type { StoredArtifact } from "../../platform/storage/database";

export function PdfStatus({ pdf }: { pdf: StoredArtifact["pdf"] }) {
  const { t } = useI18n();
  if (!pdf) return null;
  const text = t(`attachments.pdf.${pdf.state}`, { total: pdf.total, readable: pdf.readable });
  return (
    <small className="wa-pdf-status" data-state={pdf.state} title={text}>
      {text}
    </small>
  );
}
