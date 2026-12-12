import { PRODUCT_NAME } from "@duoflow/brand";
import { domainError, type PageTarget } from "@duoflow/contracts";
import { isPdfViewerUrl } from "../pdf/url";

export const SCREENSHOT_OWNED_UI_SELECTOR = [
  "#webassist-root",
  "#webassist-toasts",
  '[data-wa-owned="duoflow"]',
  "[data-duoflow-root]",
  "[data-duoflow-hook-approval]",
  "[data-duoflow-pointer-root]",
  "[data-duoflow-owned]",
  ".wa-root",
].join(", ");

const SCREENSHOT_OWNED_UI_CSS = `${SCREENSHOT_OWNED_UI_SELECTOR} { display: none !important; }`;

export interface ScreenshotUiIsolationAdapter {
  insertCSS(target: PageTarget, css: string): Promise<void>;
  ownedUiIsHidden(target: PageTarget, selector: string): Promise<boolean>;
  removeCSS(target: PageTarget, css: string): Promise<void>;
  isCurrentDocument(target: PageTarget): Promise<boolean>;
  skipIsolation?(target: PageTarget): boolean;
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Screenshot capture was aborted", "AbortError");
}

function waitForTurn(previous: Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    previous.then(finish, finish);
    if (signal.aborted) onAbort();
  });
}

export function createScreenshotUiIsolation(adapter: ScreenshotUiIsolationAdapter) {
  const tails = new Map<number, Promise<void>>();

  return async function withScreenshotUiHidden<T>(
    target: PageTarget,
    signal: AbortSignal,
    capture: () => Promise<T>,
  ): Promise<T> {
    if (isPdfViewerUrl(target.url) || adapter.skipIsolation?.(target)) {
      signal.throwIfAborted();
      return capture();
    }
    if (!target.chromeDocumentId)
      throw domainError("STALE_TARGET", "Screenshot target has no Chrome document identity");
    signal.throwIfAborted();

    const previous = tails.get(target.tabId) ?? Promise.resolve();
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => gate);
    tails.set(target.tabId, tail);

    try {
      await waitForTurn(previous, signal);
      signal.throwIfAborted();
      await adapter.insertCSS(target, SCREENSHOT_OWNED_UI_CSS);
      const outcome = await (async () => {
        signal.throwIfAborted();
        if (!(await adapter.ownedUiIsHidden(target, SCREENSHOT_OWNED_UI_SELECTOR))) {
          throw domainError(
            "STALE_TARGET",
            `${PRODUCT_NAME} UI could not be excluded from the screenshot`,
          );
        }
        signal.throwIfAborted();
        const result = await capture();
        signal.throwIfAborted();
        if (!(await adapter.isCurrentDocument(target))) {
          throw domainError("STALE_TARGET", "The page changed during screenshot capture");
        }
        return { ok: true as const, result };
      })().catch((error: unknown) => ({ ok: false as const, error }));

      let cleanupFailed = false;
      let cleanupError: unknown;
      try {
        await adapter.removeCSS(target, SCREENSHOT_OWNED_UI_CSS);
      } catch (error) {
        let sameDocument = true;
        try {
          sameDocument = await adapter.isCurrentDocument(target);
        } catch {
          // Preserve the cleanup error if the live document identity is uncertain.
        }
        if (sameDocument) {
          cleanupFailed = true;
          cleanupError = error;
        }
      }
      if (cleanupFailed) throw cleanupError;
      if (!outcome.ok) throw outcome.error;
      return outcome.result;
    } finally {
      releaseGate();
      if (tails.get(target.tabId) === tail) {
        void tail.then(() => {
          if (tails.get(target.tabId) === tail) tails.delete(target.tabId);
        });
      }
    }
  };
}
