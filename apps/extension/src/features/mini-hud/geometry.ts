import type { LauncherPosition } from "../chat/panel-geometry";

export const MINI_HUD_SIZE = 360;
export const MINI_ANSWER_GAP = 12;
export const MINI_VIEWPORT_MARGIN = 8;
export const MINI_COLLAPSE_SIZE = 24;
export const MINI_FAB_SIZE = 32;

/**
 * 答案区水平居中于 FAB、底边贴 FAB 顶边上方 `MINI_ANSWER_GAP`，并 clamp 在视口内。
 * FAB 尺寸由 `page-agent-launcher.css` 固定为 64px，这里不重复读取 DOM。
 */
export function miniAnswerPosition(input: {
  launcher: LauncherPosition;
  viewport: { width: number; height: number };
  answer: { width: number; height: number };
}): { left: number; top: number } {
  const { launcher, viewport, answer } = input;
  const fabCenterX = launcher.x + 32;
  const rawLeft = fabCenterX - answer.width / 2;
  const maxLeft = viewport.width - answer.width - MINI_VIEWPORT_MARGIN;
  const rawTop = launcher.y - MINI_ANSWER_GAP - answer.height;
  return {
    left: Math.max(MINI_VIEWPORT_MARGIN, Math.min(rawLeft, Math.max(MINI_VIEWPORT_MARGIN, maxLeft))),
    top: Math.max(MINI_VIEWPORT_MARGIN, rawTop),
  };
}
