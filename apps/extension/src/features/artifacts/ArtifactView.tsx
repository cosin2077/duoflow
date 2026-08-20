import type { StoredArtifact } from "../../platform/storage/database";

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 ** 2) return `${Math.round(size / 1024)} KB`;
  return `${(size / 1024 ** 2).toFixed(1)} MB`;
}

export function ArtifactView({
  artifacts,
  onPreview,
  onDownload,
}: {
  artifacts: readonly StoredArtifact[];
  onPreview(artifact: StoredArtifact): void;
  onDownload(artifact: StoredArtifact): void;
}) {
  if (artifacts.length === 0) {
    return <p className="wa-artifact-empty">暂无产物</p>;
  }

  return (
    <ol className="wa-artifact-list">
      {artifacts.map((artifact) => {
        const name = artifact.name ?? `未命名${artifact.kind === "screenshot" ? "截图" : "产物"}`;
        return (
          <li key={artifact.id}>
            <span>
              <strong>{name}</strong>
              <small>
                {formatBytes(artifact.size)} · {artifact.mimeType}
              </small>
            </span>
            <span className="wa-artifact-actions">
              <button type="button" aria-label={`预览 ${name}`} onClick={() => onPreview(artifact)}>
                预览
              </button>
              <button
                type="button"
                aria-label={`下载 ${name}`}
                onClick={() => onDownload(artifact)}
              >
                下载
              </button>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
