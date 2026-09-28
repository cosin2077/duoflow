import { describe, expect, it, vi } from "vitest";

import { preferredScrollBehavior, prefersReducedMotion } from "./reduced-motion";

describe("reduced motion preferences", () => {
  it("uses automatic scrolling when the system requests reduced motion", () => {
    const view = { matchMedia: vi.fn(() => ({ matches: true })) };

    expect(prefersReducedMotion(view)).toBe(true);
    expect(preferredScrollBehavior(view)).toBe("instant");
    expect(view.matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
  });

  it("keeps smooth scrolling when reduced motion is not requested or unavailable", () => {
    expect(preferredScrollBehavior({ matchMedia: () => ({ matches: false }) })).toBe("smooth");
    expect(prefersReducedMotion(undefined)).toBe(false);
    expect(
      preferredScrollBehavior({
        matchMedia: () => {
          throw new Error("unsupported");
        },
      }),
    ).toBe("smooth");
  });
});
