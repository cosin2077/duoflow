export interface ExtensionBuildMeta {
  buildInfoPresent: boolean;
  extensionVersion: string;
  buildId: string | null;
  bundleHash: string | null;
  gitSha: string;
  sourceCommit: string | null;
  sourceDirty: boolean | null;
  builtAt: string | null;
}

export function loadLocalEvalEnv(rootDir?: string): Record<string, boolean>;
export function readExtensionBuildMeta(options?: {
  extensionOutputPath?: string;
  fallbackVersion?: string;
}): ExtensionBuildMeta;
