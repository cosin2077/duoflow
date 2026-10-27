import { FileText, X } from "lucide-react";
import type { StoredArtifact } from "../../platform/storage/database";

export const pastedTextAttachmentThreshold = 4_000;

export function clipboardFiles(clipboardData: DataTransfer | null): File[] {
  if (!clipboardData) return [];
  return Array.from(clipboardData.items)
    .filter((item) => item.kind === "file")
    .flatMap((item) => {
      const file = item.getAsFile();
      return file ? [file] : [];
    });
}

export function pastedTextAttachment(clipboardData: DataTransfer | null): File | undefined {
  const text = clipboardData?.getData("text/plain") ?? "";
  if (text.length <= pastedTextAttachmentThreshold) return undefined;
  return new File([text], "粘贴的文本.txt", { type: "text/plain" });
}

export function clipboardAttachmentFiles(clipboardData: DataTransfer | null): File[] {
  const selected = clipboardFiles(clipboardData);
  if (selected.length > 0) return selected;
  const text = pastedTextAttachment(clipboardData);
  return text ? [text] : [];
}

export function AttachmentTray({
  artifacts,
  onRemove,
}: {
  artifacts: readonly StoredArtifact[];
  onRemove(id: StoredArtifact["id"]): void;
}) {
  if (artifacts.length === 0) return null;
  return (
    <ul className="wa-attachment-tray" aria-label="待发送附件">
      {artifacts.map((artifact) => (
        <li key={artifact.id}>
          <FileText aria-hidden="true" size={14} />
          <span title={artifact.name}>{artifact.name ?? "未命名附件"}</span>
          <button
            type="button"
            aria-label={`移除附件 ${artifact.name ?? "未命名附件"}`}
            onClick={() => onRemove(artifact.id)}
          >
            <X aria-hidden="true" size={13} />
          </button>
        </li>
      ))}
    </ul>
  );
}
