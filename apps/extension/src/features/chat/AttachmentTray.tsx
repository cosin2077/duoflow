import { FileText, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { StoredArtifact } from "../../platform/storage/database";
import type { ResolvedArtifact } from "../artifacts/service";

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
  onLoad,
  onPreview,
  disabled = false,
}: {
  artifacts: readonly StoredArtifact[];
  onLoad?: ((id: string) => Promise<ResolvedArtifact>) | undefined;
  onPreview?: ((id: string) => void) | undefined;
  onRemove(id: StoredArtifact["id"]): void;
  disabled?: boolean;
}) {
  if (artifacts.length === 0) return null;
  return (
    <ul className="wa-attachment-tray" aria-label="待发送附件">
      {artifacts.map((artifact) => (
        <li key={artifact.id}>
          {onPreview ? (
            <button
              type="button"
              className="wa-attachment-preview"
              aria-label={`预览附件 ${artifact.name ?? "未命名附件"}`}
              onClick={() => onPreview(artifact.id)}
            >
              <AttachmentThumbnail artifact={artifact} onLoad={onLoad} />
              <span>{artifact.name ?? "未命名附件"}</span>
            </button>
          ) : (
            <span className="wa-attachment-preview">
              <AttachmentThumbnail artifact={artifact} onLoad={onLoad} />
              <span>{artifact.name ?? "未命名附件"}</span>
            </span>
          )}
          <button
            type="button"
            className="wa-attachment-remove"
            aria-label={`移除附件 ${artifact.name ?? "未命名附件"}`}
            disabled={disabled}
            onClick={() => onRemove(artifact.id)}
          >
            <X aria-hidden="true" size={13} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function AttachmentThumbnail({
  artifact,
  onLoad,
}: {
  artifact: StoredArtifact;
  onLoad?: ((id: string) => Promise<ResolvedArtifact>) | undefined;
}) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    setUrl(undefined);
    if (!artifact.mimeType.startsWith("image/") || !onLoad) return;
    let active = true;
    let objectUrl: string | undefined;
    void onLoad(artifact.id)
      .then(({ blob }) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [artifact.id, artifact.mimeType, onLoad]);
  return url ? (
    <img src={url} alt={artifact.name ?? "图片附件"} width={40} height={40} />
  ) : (
    <FileText aria-hidden="true" size={20} />
  );
}
