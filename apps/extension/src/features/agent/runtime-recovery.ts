export async function recoverConfiguredRuns(
  loadAgentSettings: () => Promise<{ resumeInterruptedRuns: boolean }>,
  workflow: { recover(): Promise<void> },
): Promise<void> {
  if (!(await loadAgentSettings()).resumeInterruptedRuns) return;
  await workflow.recover();
}

export async function recoverDocumentRuns(
  workflow: { recoverRun(runId: string): Promise<void> },
  runs: readonly { id: string }[],
): Promise<void> {
  await Promise.all(runs.map((run) => workflow.recoverRun(run.id)));
}
