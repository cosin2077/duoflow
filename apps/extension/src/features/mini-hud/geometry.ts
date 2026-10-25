import type { LauncherPosition } from "../chat/panel-geometry";

export const MINI_HUD_SIZE = 360;
export const MINI_ANSWER_GAP = 12;
export const MINI_VIEWPORT_MARGIN = 8;
export const MINI_COLLAPSE_SIZE = 24;
/** FAB 在 `page-agent-launcher.css` 中固定 64px，中心偏移为其一半。 */
export const MINI_FAB_RADIUS = 32;

/**
 * 答案区宽度是唯一真值：CSS 用 `--mini-answer-width` 消费同一数值，
 * 避免窄屏断点下 JS 与 CSS 各算一套导致定位偏心。
 */
export function miniAnswerWidth(viewportWidth: number): number {
  return Math.min(MINI_HUD_SIZE, viewportWidth - MINI_VIEWPORT_MARGIN * 2);
}

/**
 * 答案区水平居中于 FAB、底边贴 FAB 顶边上方 `MINI_ANSWER_GAP`，并 clamp 在视口内。
 */
export function miniAnswerPosition(input: {
  launcher: LauncherPosition;
  viewport: { width: number; height: number };
  answer: { width: number; height: number };
}): { left: number; top: number } {
  const { launcher, viewport, answer } = input;
  const rawLeft = launcher.x + MINI_FAB_RADIUS - answer.width / 2;
  const maxLeft = viewport.width - answer.width - MINI_VIEWPORT_MARGIN;
  const rawTop = launcher.y - MINI_ANSWER_GAP - answer.height;
  return {
    left: Math.max(
      MINI_VIEWPORT_MARGIN,
      Math.min(rawLeft, Math.max(MINI_VIEWPORT_MARGIN, maxLeft)),
    ),
    top: Math.max(MINI_VIEWPORT_MARGIN, rawTop),
  };
}
