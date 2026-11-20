export const UPSTREAM_COMMIT: string;
export function upstreamRepository(root?: string): Promise<string>;
export function upstreamGitPath(descriptor: string): string;
export function readUpstreamFile(
  file?: string,
  root?: string,
  commit?: string,
): Promise<import("node:buffer").Buffer>;
/**
 * 与 `readUpstreamFile` 相同，但在上游 git 仓库缺失时返回 `undefined` 而不是抛错。
 * 供参数化差分的测试文件在顶层调用，以便公仓（无上游）时整份跳过而不是加载失败。
 */
export function tryReadUpstreamFile(
  file?: string,
  root?: string,
  commit?: string,
): Promise<import("node:buffer").Buffer | undefined>;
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
