import { describe, expect, it, vi } from "vitest";

import { installConsoleHistoryLifecycle } from "./console-lifecycle";

describe("console history lifecycle", () => {
  it("clears only on top-level document commits and tab removal", () => {
    let onCommitted: ((details: { tabId: number; frameId: number }) => void) | undefined;
    let onRemoved: ((tabId: number) => void) | undefined;
    const webNavigation = {
      onCommitted: {
        addListener: vi.fn((listener: typeof onCommitted) => {
          onCommitted = listener;
        }),
        removeListener: vi.fn((listener: typeof onCommitted) => {
          if (onCommitted === listener) onCommitted = undefined;
        }),
      },
    };
    const tabs = {
      onRemoved: {
        addListener: vi.fn((listener: typeof onRemoved) => {
          onRemoved = listener;
        }),
        removeListener: vi.fn((listener: typeof onRemoved) => {
          if (onRemoved === listener) onRemoved = undefined;
        }),
      },
    };
    const clearConsoleLogs = vi.fn();
    const forgetConsoleLogs = vi.fn();
    const dispose = installConsoleHistoryLifecycle(
      { webNavigation, tabs },
      { clearConsoleLogs, forgetConsoleLogs },
    );

    onCommitted?.({ tabId: 7, frameId: 2 });
    expect(clearConsoleLogs).not.toHaveBeenCalled();
    onCommitted?.({ tabId: 7, frameId: 0 });
    expect(forgetConsoleLogs).toHaveBeenCalledWith(7);
    onRemoved?.(7);
    expect(forgetConsoleLogs).toHaveBeenCalledTimes(2);

    dispose();
    expect(onCommitted).toBeUndefined();
    expect(onRemoved).toBeUndefined();
  });
});
