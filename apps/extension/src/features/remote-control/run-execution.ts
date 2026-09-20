import type { AgentRun, PageTarget, RunId } from "@web-assist/contracts";

interface RemoteAgentRunDependencies {
  getRun(runId: RunId): Promise<AgentRun | undefined>;
  continueDraft(runId: RunId, instruction: string, target: PageTarget): Promise<{ run: AgentRun }>;
  continueDraftFromRemote?(
    runId: RunId,
    instruction: string,
    target: PageTarget,
  ): Promise<{ run: AgentRun }>;
  waitForIdle(runId: RunId): Promise<void>;
  stop(runId: RunId): Promise<void>;
}

function abortError(): DOMException {
  return new DOMException("Remote Agent Run aborted", "AbortError");
}

async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(abortError());
    signal.addEventListener("abort", abort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function executeRemoteAgentRun(
  runId: RunId,
  instruction: string,
  signal: AbortSignal,
  dependencies: RemoteAgentRunDependencies,
): Promise<void> {
  const source = await dependencies.getRun(runId);
  if (!source?.target) throw new Error("Remote run target is unavailable");
  if (source.status !== "created") {
    throw new Error("Remote agent.run requires the persisted source Run to be a draft");
  }

  const continuation = dependencies.continueDraftFromRemote
    ? dependencies.continueDraftFromRemote(runId, instruction, source.target)
    : dependencies.continueDraft(runId, instruction, source.target);
  let continued: AgentRun;
  try {
    continued = (await abortable(continuation, signal)).run;
  } catch (error) {
    if (!signal.aborted) throw error;
    void dependencies.stop(runId).catch(() => undefined);
    void continuation
      .then(({ run }) => dependencies.stop(run.id).catch(() => undefined))
      .catch(() => undefined);
    throw abortError();
  }
  if (continued.id !== runId) {
    await dependencies.stop(continued.id).catch(() => undefined);
    throw new Error("Remote agent.run must continue the same persisted draft Run");
  }

  const stop = () => void dependencies.stop(continued.id).catch(() => undefined);
  signal.addEventListener("abort", stop, { once: true });
  try {
    await abortable(dependencies.waitForIdle(continued.id), signal);
  } finally {
    signal.removeEventListener("abort", stop);
  }
  const terminal = await dependencies.getRun(continued.id);
  if (terminal?.status !== "completed") {
    throw new Error(`Remote Agent ${terminal?.status ?? "lost"}`);
  }
}
