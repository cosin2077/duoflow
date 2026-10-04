/** Runtime result files remain readable to the Agent but are not user work products. */
export function isInternalWorkspacePath(path: string | undefined): boolean {
  return Boolean(
    path &&
      ["artifacts/tool-results/", "artifacts/extensions/"].some((prefix) =>
        path.startsWith(prefix),
      ),
  );
}
