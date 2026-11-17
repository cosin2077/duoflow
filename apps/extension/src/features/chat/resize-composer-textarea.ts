export interface ComposerTextareaMetrics {
  /** Final inline height set on the element (content height clamped to the max). */
  contentHeight: number;
  /** Effective height cap after combining the 8-line default with any declared CSS max. */
  maxHeight: number;
  /** Content lines required by the current value, measured before clamping (min 1). */
  lines: number;
}

export function resizeComposerTextarea(input: HTMLTextAreaElement): ComposerTextareaMetrics {
  const style = getComputedStyle(input);
  const pixels = (value: string, fallback = 0) => {
    const number = Number.parseFloat(value);
    return Number.isFinite(number) ? number : fallback;
  };
  const fontSize = pixels(style.fontSize, 13);
  const rawLineHeight = style.lineHeight.trim();
  const lineHeightValue = Number.parseFloat(rawLineHeight);
  const lineHeight =
    !Number.isFinite(lineHeightValue) || rawLineHeight === "normal"
      ? fontSize * 1.5
      : rawLineHeight.endsWith("px")
        ? lineHeightValue
        : rawLineHeight.endsWith("%")
          ? (lineHeightValue * fontSize) / 100
          : lineHeightValue * fontSize;
  const borderHeight = pixels(style.borderTopWidth) + pixels(style.borderBottomWidth);
  const padHeight = pixels(style.paddingTop) + pixels(style.paddingBottom);
  // R3-A/Q1: the carded composer grows to about 8 lines, then scrolls inside the card.
  const contentMaxHeight = Math.ceil(lineHeight * 8 + padHeight + borderHeight);
  const declaredMaxHeight = pixels(style.maxHeight, Number.POSITIVE_INFINITY);
  const maxHeight = Math.max(40, Math.min(contentMaxHeight, declaredMaxHeight));

  // Measurement must not be animated: hosts like the Mini HUD enable
  // `interpolate-size: allow-keywords`, which lets the 120ms `height` transition interpolate
  // to/from `auto`. Reading scrollHeight mid-transition then reports the animated client
  // height (e.g. 40px for a now single-line draft), so wrapped/unwrapped detection latches on
  // the previous state. Reading with the transition disabled reflects the real content.
  const previousTransition = input.style.transition;
  input.style.transition = "none";
  input.style.height = "auto";
  // scrollHeight measured at height:auto is the content's required extent — the reliable
  // wrap signal. Once the final height is applied it equals clientHeight and can no longer
  // tell whether the text needs more than one line.
  const requiredScrollHeight = input.scrollHeight;
  const contentHeight =
    input.value.length === 0 ? pixels(style.minHeight, 38) : requiredScrollHeight + borderHeight;
  input.style.height = `${Math.min(contentHeight, maxHeight)}px`;
  input.style.overflowY = contentHeight > maxHeight ? "auto" : "hidden";
  input.style.transition = previousTransition;
  const lines =
    input.value.length === 0
      ? 1
      : Math.max(1, Math.round((requiredScrollHeight - padHeight) / lineHeight));
  return { contentHeight, maxHeight, lines };
}
