export function safeErrorMessage(error: unknown, fallback = "Operation failed"): string {
  const raw = error instanceof Error ? error.message : String(error || fallback);
  const message = raw
    .replace(/\s+/gu, " ")
    .trim()
    .replace(
      /("(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|passwd|secret)"\s*:\s*")[^"]*(")/giu,
      "$1***$2",
    )
    .replace(
      /('(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|passwd|secret)'\s*:\s*')[^']*(')/giu,
      "$1***$2",
    )
    .replace(
      /\b(api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|token|password|passwd|secret)\s*[:=]\s*(["'])[^"']*\2/giu,
      "$1: $2***$2",
    )
    .replace(/\b(Authorization\s*[:=]\s*)(Bearer|Basic)\s+[^\s,;]+/giu, "$1$2 ***")
    .replace(/\b(Bearer|Basic)\s+[^\s,;]+/giu, "$1 ***")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/giu, "$1***:***@")
    .replace(
      /([?&](?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|passwd|secret)=)[^&#\s]*/giu,
      "$1***",
    )
    .replace(
      /\b(api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|token|password|passwd|secret)\s*[:=]\s*[^\s,;]+/giu,
      "$1: ***",
    );
  return (message || fallback).slice(0, 500);
}
