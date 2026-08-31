export type RunFinalizationStage = "verify" | "persist" | "flush" | "release";

export type RunFinalizationResult =
  | { ok: true; leaseValid: true; persisted: true; released: true }
  | {
      ok: false;
      stage: RunFinalizationStage;
      leaseValid: boolean | null;
      persisted: boolean;
      released: false;
      timedOut: boolean;
      error?: unknown;
    };

export interface RunFinalizationOptions {
  timeoutMs?: number;
  verifyLease?: () => boolean | Promise<boolean>;
  persist?: () => boolean | void | Promise<boolean> | Promise<void>;
  flush?: () => boolean | void | Promise<boolean> | Promise<void>;
  releaseLease?: () => boolean | Promise<boolean>;
}

const RUN_FINALIZE_TIMEOUT_MS = 5_000;

class RunFinalizationError extends Error {
  constructor(
    readonly stage: RunFinalizationStage,
    readonly timedOut: boolean,
  ) {
    super(`Run finalization ${timedOut ? "timed out" : "was rejected"}: ${stage}`);
    this.name = "RunFinalizationError";
  }
}

export async function finalizeRunStorageWithin(
  options: RunFinalizationOptions,
): Promise<RunFinalizationResult> {
  const deadlineAt = Date.now() + Math.max(1, options.timeoutMs ?? RUN_FINALIZE_TIMEOUT_MS);
  const runStep = async <T>(stage: RunFinalizationStage, operation: () => T | Promise<T>) => {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) throw new RunFinalizationError(stage, true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.resolve().then(operation),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new RunFinalizationError(stage, true)), remaining);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
  const required = async (
    stage: RunFinalizationStage,
    operation: () => boolean | void | Promise<boolean> | Promise<void>,
  ) => {
    if ((await runStep(stage, operation)) === false) {
      throw new RunFinalizationError(stage, false);
    }
  };

  let stage: RunFinalizationStage = "verify";
  try {
    if (options.verifyLease !== undefined) {
      const leaseValid = await runStep(stage, options.verifyLease);
      if (!leaseValid) {
        return {
          ok: false,
          stage,
          leaseValid: false,
          persisted: false,
          released: false,
          timedOut: false,
        };
      }
    }
    stage = "persist";
    if (options.persist !== undefined) await required(stage, options.persist);
    stage = "flush";
    if (options.flush !== undefined) await required(stage, options.flush);
    stage = "release";
    if (options.releaseLease !== undefined) await required(stage, options.releaseLease);
    return { ok: true, leaseValid: true, persisted: true, released: true };
  } catch (error) {
    const failureStage = error instanceof RunFinalizationError ? error.stage : stage;
    return {
      ok: false,
      stage: failureStage,
      leaseValid: failureStage === "verify" ? null : true,
      persisted: failureStage === "release",
      released: false,
      timedOut: error instanceof RunFinalizationError && error.timedOut,
      error,
    };
  }
}
