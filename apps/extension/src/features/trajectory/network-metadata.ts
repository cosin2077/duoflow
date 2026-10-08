export const NETWORK_ERROR_NAMES = [
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "NetworkError",
  "AbortError",
  "TimeoutError",
  "SecurityError",
  "NotAllowedError",
  "NotReadableError",
  "error",
  "abort",
  "timeout",
] as const;
const names = new Set<string>(NETWORK_ERROR_NAMES);
export function isNetworkErrorName(value: unknown): value is (typeof NETWORK_ERROR_NAMES)[number] {
  return typeof value === "string" && names.has(value);
}
