/**
 * Triple-click (paragraph) selections in Chrome end at offset 0 of the *next*
 * block, so the selection reaches into content the user never highlighted.
 * Pull the end back to the last selected character and drop edge whitespace.
 */
export function trimSelectionRange(range: Range): Range {
  const trimmed = range.cloneRange();
  const root = trimmed.commonAncestorContainer;
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(
    root.nodeType === Node.TEXT_NODE ? (root.parentNode ?? root) : root,
    NodeFilter.SHOW_TEXT,
  );
  let lastText: Text | undefined;
  let lastEnd = 0;
  let firstText: Text | undefined;
  let firstStart = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (!trimmed.intersectsNode(text)) continue;
    const start = text === trimmed.startContainer ? trimmed.startOffset : 0;
    const end = text === trimmed.endContainer ? trimmed.endOffset : text.length;
    const slice = text.data.slice(start, end);
    if (!slice.trim()) continue;
    if (!firstText) {
      firstText = text;
      firstStart = start + (slice.length - slice.trimStart().length);
    }
    lastText = text;
    lastEnd = end - (slice.length - slice.trimEnd().length);
  }
  if (!firstText || !lastText) return range;
  trimmed.setStart(firstText, firstStart);
  trimmed.setEnd(lastText, lastEnd);
  return trimmed;
}
