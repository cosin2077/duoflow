import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useDebouncedCommit } from "./use-debounced-commit";

function Harness({
  onCommit,
  value,
  next = "edited",
}: {
  onCommit(value: string): void;
  value: string;
  next?: string;
}) {
  const { setDraft } = useDebouncedCommit({ value, onCommit, delayMs: 500 });
  return (
    <button type="button" onClick={() => setDraft(next)}>
      edit
    </button>
  );
}

describe("useDebouncedCommit", () => {
  it("commits a pending edit when the component unmounts inside the debounce window", () => {
    vi.useFakeTimers();
    try {
      const onCommit = vi.fn();
      const view = render(<Harness value="initial" onCommit={onCommit} />);

      view.getByRole("button").click();
      expect(onCommit).not.toHaveBeenCalled();

      // Switching settings sections used to drop the keystroke silently.
      act(() => view.unmount());

      expect(onCommit).toHaveBeenCalledWith("edited");
      vi.advanceTimersByTime(1_000);
      expect(onCommit).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not treat a write of the current value as a pending edit", () => {
    vi.useFakeTimers();
    try {
      const onCommit = vi.fn();
      const view = render(<Harness value="initial" next="initial" onCommit={onCommit} />);

      view.getByRole("button").click();
      act(() => view.unmount());

      expect(onCommit).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not commit on unmount when nothing is pending", () => {
    const onCommit = vi.fn();
    const view = render(<Harness value="initial" onCommit={onCommit} />);

    act(() => view.unmount());

    expect(onCommit).not.toHaveBeenCalled();
  });
});
