type MotionQueryWindow = {
  matchMedia(query: string): Pick<MediaQueryList, "matches">;
};

export function prefersReducedMotion(view: MotionQueryWindow | null | undefined): boolean {
  try {
    return view?.matchMedia("(prefers-reduced-motion: reduce)").matches ?? false;
  } catch {
    return false;
  }
}

export function preferredScrollBehavior(
  view: MotionQueryWindow | null | undefined,
): ScrollBehavior {
  return prefersReducedMotion(view) ? "instant" : "smooth";
}
