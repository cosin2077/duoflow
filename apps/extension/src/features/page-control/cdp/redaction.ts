const SENSITIVE_KEY =
  /^(?:authorization|proxy-authorization|cookie|cookies|set-cookie|password|passwd|passcode|secret|token|access_token|refresh_token|api[-_]?key|session[-_]?id|credential|credentials|csrf(?:[-_]?token)?|nonce)$/i;

export function redactCdpValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== "object") return value;
  // "seen" tracks the recursion stack, not every value ever visited: a shared reference in a
  // sibling position is not a cycle, and deleting on exit keeps it from being reported as one.
  if (seen.has(value)) return "[circular]";
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => redactCdpValue(item, seen));

    const output: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      output[key] = SENSITIVE_KEY.test(key) ? "[redacted]" : redactCdpValue(nested, seen);
    }
    return output;
  } finally {
    seen.delete(value);
  }
}

const SENSITIVE_TEXT_ASSIGNMENT =
  /(["']?(?:authorization|proxy-authorization|cookie|set-cookie|password|passwd|passcode|secret|token|access_token|refresh_token|api[-_]?key|session[-_]?id|credential|credentials|csrf(?:[-_]?token)?|nonce)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}&<]+)/giu;
const SENSITIVE_HEADER =
  /(^|\n)(authorization|proxy-authorization|cookie|set-cookie)\s*:\s*[^\n]*/giu;
const INPUT_TAG = /<input\b[^>]*>/giu;
const TEXTAREA = /(<textarea\b[^>]*>)[\s\S]*?(<\/textarea\s*>)/giu;

export function redactSourceText(source: string): { text: string; redacted: boolean } {
  let redacted = false;
  let text = source.replace(SENSITIVE_HEADER, (_match, prefix: string, name: string) => {
    redacted = true;
    return `${prefix}${name}: [redacted]`;
  });
  text = text.replace(SENSITIVE_TEXT_ASSIGNMENT, (_match, prefix: string) => {
    redacted = true;
    return `${prefix}"[redacted]"`;
  });
  text = text.replace(INPUT_TAG, (input) => {
    const type = /\btype\s*=\s*["']?([^\s"'>]+)/iu.exec(input)?.[1]?.toLowerCase() ?? "text";
    if (!["text", "hidden", "password", "email", "search", "tel", "url"].includes(type)) {
      return input;
    }
    const next = input.replace(/\svalue\s*=\s*(?:["'][^"']*["']|[^\s>]+)/iu, ' value="[redacted]"');
    if (next !== input) redacted = true;
    return next;
  });
  text = text.replace(TEXTAREA, (_match, opening: string, closing: string) => {
    redacted = true;
    return `${opening}[redacted]${closing}`;
  });
  return { text, redacted };
}
