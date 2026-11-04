export const MINI_HUD_SIZE = 500;
export const MINI_ANSWER_GAP = 12;
export const MINI_VIEWPORT_MARGIN = 16;
export const MINI_COLLAPSE_SIZE = 24;
export type MiniHudPosition = { left: number; bottom: number };

export interface MiniHudAnchor {
  side: "left" | "right";
  offsetX: number;
  bottom: number;
}

export function positionToAnchor(
  position: MiniHudPosition,
  viewportWidth: number,
  answerWidth: number,
): MiniHudAnchor {
  const isRight = position.left + answerWidth / 2 > viewportWidth / 2;
  return {
    side: isRight ? "right" : "left",
    offsetX: isRight
      ? Math.max(MINI_VIEWPORT_MARGIN, Math.round(viewportWidth - position.left - answerWidth))
      : Math.max(MINI_VIEWPORT_MARGIN, Math.round(position.left)),
    bottom: Math.round(position.bottom),
  };
}

export function anchorToPosition(
  anchor: MiniHudAnchor,
  viewportWidth: number,
  answerWidth: number,
): MiniHudPosition {
  return {
    left:
      anchor.side === "right"
        ? Math.max(MINI_VIEWPORT_MARGIN, Math.round(viewportWidth - anchor.offsetX - answerWidth))
        : Math.max(MINI_VIEWPORT_MARGIN, Math.round(anchor.offsetX)),
    bottom: Math.round(anchor.bottom),
  };
}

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
  focusedRect?: { top: number; bottom: number; left: number; right: number } | null;
}): { left: number; top: number; below: boolean } {
  const composerTop = input.viewport.height - input.position.bottom - input.composerHeight;
  // R8: HUD 贴近视口顶部时上方放不下答案卡，翻转到输入条下方展开，仍夹在视口内。
  const roomAbove = composerTop - MINI_ANSWER_GAP - input.answerHeight;
  if (roomAbove < MINI_VIEWPORT_MARGIN) {
    const belowTop = Math.min(
      composerTop + input.composerHeight + MINI_ANSWER_GAP,
      Math.max(MINI_VIEWPORT_MARGIN, input.viewport.height - input.answerHeight),
    );
    return { left: input.position.left, top: Math.round(belowTop), below: true };
  }
  let top = Math.max(MINI_VIEWPORT_MARGIN, Math.round(roomAbove));
  let left = input.position.left;
  // WA-061: avoid focused input if expanded answer card would cover it
  if (input.focusedRect) {
    const answerWidth = miniAnswerWidth(input.viewport.width);
    const answerRight = left + answerWidth;
    const answerBottom = top + input.answerHeight;
    const horizontalOverlap =
      left < input.focusedRect.right && answerRight > input.focusedRect.left;
    const verticalOverlap = top < input.focusedRect.bottom && answerBottom > input.focusedRect.top;
    if (horizontalOverlap && verticalOverlap) {
      const roomAbove = input.focusedRect.top - MINI_ANSWER_GAP - input.answerHeight;
      if (roomAbove >= MINI_VIEWPORT_MARGIN) {
        top = Math.round(roomAbove);
      } else {
        const roomLeft = input.focusedRect.left - answerWidth - MINI_ANSWER_GAP;
        if (roomLeft >= MINI_VIEWPORT_MARGIN) {
          left = Math.round(roomLeft);
        } else {
          const roomRight =
            input.viewport.width - (input.focusedRect.right + MINI_ANSWER_GAP) - answerWidth;
          if (roomRight >= MINI_VIEWPORT_MARGIN) {
            left = Math.round(input.focusedRect.right + MINI_ANSWER_GAP);
          } else {
            const roomBelow =
              input.viewport.height -
              (input.focusedRect.bottom + MINI_ANSWER_GAP) -
              input.answerHeight;
            if (roomBelow >= MINI_VIEWPORT_MARGIN) {
              top = Math.round(input.focusedRect.bottom + MINI_ANSWER_GAP);
            }
          }
        }
      }
    }
  }
  return { left, top, below: false };
}
