import { FileText, X } from "lucide-react";

export const maximumAttachmentCount = 5;
export const maximumAttachmentBytes = 10 * 1024 * 1024;

export function appendAttachments(current: readonly File[], selected: readonly File[]) {
  if (selected.some((file) => file.size > maximumAttachmentBytes)) {
    return { files: [...current], error: "单个附件不能超过 10 MB" };
  }
  const combined = [...current, ...selected];
  return {
    files: combined.slice(0, maximumAttachmentCount),
    error: combined.length > maximumAttachmentCount ? "最多只能添加 5 个附件" : undefined,
  };
}

export function clipboardImageFiles(clipboardData: DataTransfer | null): File[] {
  if (!clipboardData) return [];
  return Array.from(clipboardData.items)
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .flatMap((item) => {
      const file = item.getAsFile();
      return file ? [file] : [];
    });
}

export function AttachmentTray({
  files,
  onRemove,
}: {
  files: readonly File[];
  onRemove(index: number): void;
}) {
  if (files.length === 0) return null;
  return (
    <ul className="wa-attachment-tray" aria-label="待发送附件">
      {files.map((file, index) => (
        <li key={`${file.name}:${file.size}:${file.lastModified}`}>
          <FileText aria-hidden="true" size={14} />
          <span title={file.name}>{file.name}</span>
          <button
            type="button"
            aria-label={`移除附件 ${file.name}`}
            onClick={() => onRemove(index)}
          >
            <X aria-hidden="true" size={13} />
          </button>
        </li>
      ))}
    </ul>
  );
}
