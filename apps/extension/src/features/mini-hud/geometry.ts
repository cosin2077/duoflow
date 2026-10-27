export const MINI_HUD_SIZE = 360;
export const MINI_ANSWER_GAP = 12;
export const MINI_VIEWPORT_MARGIN = 8;
export const MINI_COLLAPSE_SIZE = 24;
export type MiniHudPosition = { left: number; bottom: number };

export function miniAnswerWidth(viewportWidth: number): number {
  return Math.max(0, Math.min(MINI_HUD_SIZE, viewportWidth - MINI_VIEWPORT_MARGIN * 2));
}

export function clampMiniPosition(
  position: MiniHudPosition,
  viewport: { width: number; height: number },
  width: number,
  composerHeight: number,
): MiniHudPosition {
  const maxLeft = Math.max(MINI_VIEWPORT_MARGIN, viewport.width - width - MINI_VIEWPORT_MARGIN);
  const maxBottom = Math.max(
    MINI_VIEWPORT_MARGIN,
    viewport.height - composerHeight - MINI_VIEWPORT_MARGIN,
  );
  return {
    left: Math.round(Math.max(MINI_VIEWPORT_MARGIN, Math.min(position.left, maxLeft))),
    bottom: Math.round(Math.max(MINI_VIEWPORT_MARGIN, Math.min(position.bottom, maxBottom))),
  };
}

/** The input's bottom edge remains fixed when the answer area expands or collapses. */
export function miniAnswerPosition(input: {
  position: MiniHudPosition;
  viewport: { width: number; height: number };
  answerHeight: number;
  composerHeight: number;
}): { left: number; top: number } {
  return {
    left: input.position.left,
    top: Math.max(
      MINI_VIEWPORT_MARGIN,
      input.viewport.height -
        input.position.bottom -
        input.composerHeight -
        MINI_ANSWER_GAP -
        input.answerHeight,
    ),
  };
}
