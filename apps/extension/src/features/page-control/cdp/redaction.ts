const SENSITIVE_KEY =
  /^(?:authorization|proxy-authorization|cookie|cookies|set-cookie|password|passwd|passcode|secret|token|access_token|refresh_token|api[-_]?key|session[-_]?id)$/i;

export function redactCdpValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[circular]";
  seen.add(value);

  if (Array.isArray(value)) return value.map((item) => redactCdpValue(item, seen));

  const output: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    output[key] = SENSITIVE_KEY.test(key) ? "[redacted]" : redactCdpValue(nested, seen);
  }
  return output;
}
