export interface BuildInfo {
  format: "duoflow-build";
  version: string;
  buildId: string;
  bundleHash: string;
  sourceCommit: string | null;
  sourceDirty: boolean | null;
  builtAt: string;
}

export function writeBuildInfo(options?: {
  output?: string;
  repository?: string;
}): Promise<BuildInfo>;
