export const UPSTREAM_COMMIT: string;
export function upstreamRepository(root?: string): Promise<string>;
export function upstreamGitPath(descriptor: string): string;
export function readUpstreamFile(
  file?: string,
  root?: string,
  commit?: string,
): Promise<import("node:buffer").Buffer>;
export function readPinnedUpstreamSnapshot(root?: string): Promise<{
  commit: string;
  clientPath: string;
  clientSource: string;
  serverDir: string;
  serverSources: Array<{ path: string; source: string }>;
  serverProject: { version: string; fileCount: number; sha256: string; source: string };
  uiReference?: { path: string; sha256: string };
  behaviorTests: { directory: string; count: number; sha256: string };
}>;
