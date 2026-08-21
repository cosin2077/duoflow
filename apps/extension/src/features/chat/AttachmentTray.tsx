import { FileText, X } from "lucide-react";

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
