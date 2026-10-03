const terminalRunStatuses = new Set(["completed", "failed", "aborted"]);

interface AnchoredRunSource {
  get(runId: string): Promise<{ run: { status: string } } | undefined>;
  stop(runId: string): Promise<void>;
}

interface StopOptions {
  timeoutMs?: number;
  now?: () => number;
  wait?: (milliseconds: number) => Promise<void>;
}

const waitFor = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

export async function stopAnchoredConversation(
  source: AnchoredRunSource,
  runId: string,
  options: StopOptions = {},
): Promise<void> {
  const timeoutMs = Math.max(1, options.timeoutMs ?? 5_000);
  const now = options.now ?? Date.now;
  const wait = options.wait ?? waitFor;
  const snapshot = await source.get(runId);
  if (
    !snapshot ||
    snapshot.run.status === "created" ||
    terminalRunStatuses.has(snapshot.run.status)
  ) {
    return;
  }

  await source.stop(runId);
  const deadline = now() + timeoutMs;
  while (true) {
    const current = await source.get(runId);
    if (!current || terminalRunStatuses.has(current.run.status)) return;
    const remaining = deadline - now();
    if (remaining <= 0) {
      throw Object.assign(new Error("会话停止超时，未删除；请稍后重试"), {
        code: "RUN_FINALIZE_TIMEOUT",
      });
    }
    await wait(Math.min(50, remaining));
  }
}
