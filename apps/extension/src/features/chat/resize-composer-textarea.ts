export function resizeComposerTextarea(input: HTMLTextAreaElement) {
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
  // R3-A/Q1: the carded composer grows to about 8 lines, then scrolls inside the card.
  const contentMaxHeight = Math.ceil(
    lineHeight * 8 + pixels(style.paddingTop) + pixels(style.paddingBottom) + borderHeight,
  );
  const declaredMaxHeight = pixels(style.maxHeight, Number.POSITIVE_INFINITY);
  const maxHeight = Math.max(40, Math.min(contentMaxHeight, declaredMaxHeight));

  input.style.height = "auto";
  const contentHeight =
    input.value.length === 0 ? pixels(style.minHeight, 38) : input.scrollHeight + borderHeight;
  input.style.height = `${Math.min(contentHeight, maxHeight)}px`;
  input.style.overflowY = contentHeight > maxHeight ? "auto" : "hidden";
}
