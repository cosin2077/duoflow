import { domainError } from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";

export interface GlobalStateMutationContext {
  signal?: AbortSignal;
  verifyLease?: () => Promise<boolean>;
}

interface LockState {
  owner?: string;
}

const locks = new WeakMap<WebAssistDatabase, LockState>();

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw domainError("ABORTED", "全局存储写入已取消");
  }
}

async function assertAuthority(context: GlobalStateMutationContext): Promise<void> {
  assertNotAborted(context.signal);
  if (context.verifyLease && !(await context.verifyLease())) {
    throw domainError("PERMISSION_DENIED", "会话租约已失效，拒绝修改全局存储");
  }
  assertNotAborted(context.signal);
}

function waitOrAbort(signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, 25));
  assertNotAborted(signal);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, 25);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(domainError("ABORTED", "全局存储写入已取消"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * IndexedDB transactions serialize persistent updates. This per-database lock
 * adds an abortable, lease-aware wait before opening those short transactions.
 */
export async function withGlobalStateMutationLock<T>(
  database: WebAssistDatabase,
  context: GlobalStateMutationContext,
  operation: () => Promise<T>,
): Promise<T> {
  let state = locks.get(database);
  if (!state) {
    state = {};
    locks.set(database, state);
  }
  const owner = crypto.randomUUID();

  await assertAuthority(context);
  while (state.owner !== undefined) {
    await waitOrAbort(context.signal);
    await assertAuthority(context);
  }

  state.owner = owner;
  try {
    await assertAuthority(context);
    assertNotAborted(context.signal);
    return await operation();
  } finally {
    if (state.owner === owner) delete state.owner;
  }
}

export async function withAbortableGlobalStateTransaction<T>(
  database: WebAssistDatabase,
  context: GlobalStateMutationContext,
  operation: () => Promise<T>,
): Promise<T> {
  let abortTransaction: (() => void) | undefined;
  const transaction = database.transaction("rw", database.globalState, async (tx) => {
    abortTransaction = () => {
      try {
        tx.abort();
      } catch {
        // The transaction may already have committed or aborted.
      }
    };
    context.signal?.addEventListener("abort", abortTransaction, { once: true });
    assertNotAborted(context.signal);
    return operation();
  });
  try {
    return await transaction;
  } finally {
    if (abortTransaction) context.signal?.removeEventListener("abort", abortTransaction);
  }
}

export function assertGlobalMutationNotAborted(signal?: AbortSignal): void {
  assertNotAborted(signal);
}
