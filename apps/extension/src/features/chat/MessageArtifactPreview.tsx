import { Eye, Paperclip } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ResolvedArtifact } from "../artifacts/service";
import { PdfStatus } from "./PdfStatus";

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
      {imageUrl ? (
        <img src={imageUrl} alt={label} loading="lazy" />
      ) : (
        <Paperclip aria-hidden="true" size={13} />
      )}
      <span>
        {failed ? `附件 ${index + 1}` : label}
        <PdfStatus pdf={artifact?.pdf} />
      </span>
      {!imageUrl ? <Eye aria-hidden="true" size={13} /> : null}
    </button>
  );
}
