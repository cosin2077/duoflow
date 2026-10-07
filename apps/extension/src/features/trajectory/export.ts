import type { TrajectorySnapshot } from "./recorder";
import { sessionZipFiles } from "./session-export";
import { streamingZip } from "./zip";
export async function buildTrajectoryZip(
  snapshot: TrajectorySnapshot | readonly TrajectorySnapshot[],
  options: { signal?: AbortSignal } = {},
): Promise<Blob> {
  return streamingZip(
    sessionZipFiles(
      Array.isArray(snapshot) ? snapshot : ([snapshot] as readonly TrajectorySnapshot[]),
      options.signal,
    ),
    options,
  );
}
export function trajectoryFilename(title: string): string {
  const stem =
    title
      .replace(/[\\/:*?"<>|\p{Cc}]/gu, "-")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, 80) || "执行记录";
  return `${stem}-trajectory.zip`;
}
