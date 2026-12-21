import { Eye, FileCode2, FileText, Paperclip } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ResolvedArtifact } from "../artifacts/service";
import { PdfStatus } from "./PdfStatus";

function formatCompactSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

function renderArtifactIcon(artifact: ResolvedArtifact | undefined) {
  const mime = artifact?.mimeType?.toLowerCase() ?? "";
  const name = artifact?.name?.toLowerCase() ?? "";
  if (mime === "text/html" || name.endsWith(".html") || name.endsWith(".htm")) {
    return <FileCode2 aria-hidden="true" size={13} />;
  }
  if (
    mime === "application/pdf" ||
    mime === "text/markdown" ||
    mime === "text/plain" ||
    /\.(?:pdf|md|markdown|txt)$/u.test(name)
  ) {
    return <FileText aria-hidden="true" size={13} />;
  }
  return <Paperclip aria-hidden="true" size={13} />;
}

export function MessageArtifactPreview({
  artifactId,
  index,
  onLoad,
  onPreview,
}: {
  artifactId: string;
  index: number;
  onLoad?: ((artifactId: string) => Promise<ResolvedArtifact>) | undefined;
  onPreview?: ((artifactId: string) => void) | undefined;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [artifact, setArtifact] = useState<ResolvedArtifact>();
  const [imageUrl, setImageUrl] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!onLoad) return;
    let active = true;
    let objectUrl: string | undefined;
    const load = () => {
      void onLoad(artifactId)
        .then((value) => {
          if (!active) return;
          setArtifact(value);
          if (value.mimeType.startsWith("image/")) {
            objectUrl = URL.createObjectURL(value.blob);
            setImageUrl(objectUrl);
          }
        })
        .catch(() => {
          if (active) setFailed(true);
        });
    };
    if (typeof IntersectionObserver === "undefined") {
      load();
    } else {
      const observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          observer.disconnect();
          load();
        },
        { rootMargin: "240px" },
      );
      if (ref.current) observer.observe(ref.current);
      return () => {
        active = false;
        observer.disconnect();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      };
    }
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [artifactId, onLoad]);

  const label = artifact?.name || `附件 ${index + 1}`;
  return (
    <button
      ref={ref}
      type="button"
      className={`wa-message-attachment-preview${imageUrl ? " is-image" : ""}`}
      aria-label={
        artifact?.pdf
          ? undefined
          : `预览附件 ${index + 1}${artifact?.name ? `：${artifact.name}` : ""}`
      }
      onClick={() => onPreview?.(artifactId)}
    >
      {imageUrl ? <img src={imageUrl} alt={label} loading="lazy" /> : renderArtifactIcon(artifact)}
      <span>
        {failed ? `附件 ${index + 1}` : label}
        <PdfStatus pdf={artifact?.pdf} />
      </span>
      {!imageUrl && artifact && artifact.size > 0 ? (
        <span className="wa-message-attachment-size">{formatCompactSize(artifact.size)}</span>
      ) : null}
      {!imageUrl ? <Eye aria-hidden="true" size={13} /> : null}
    </button>
  );
}
