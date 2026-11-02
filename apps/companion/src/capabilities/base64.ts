import { Buffer } from "node:buffer";

import { domainError } from "@web-assist/contracts";

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * `Buffer.from(value, "base64")` silently skips illegal characters, which turns a
 * corrupted transfer into a truncated or garbled file while the caller still sees a
 * success. Decode strictly and prove the round trip instead.
 */
export function decodeBase64Strict(value: string, message = "Data must be valid base64"): Buffer {
  if (value.length % 4 !== 0 || !BASE64_PATTERN.test(value)) {
    throw domainError("INVALID_MESSAGE", message);
  }
  const data = Buffer.from(value, "base64");
  if (data.toString("base64") !== value) {
    throw domainError("INVALID_MESSAGE", message);
  }
  return data;
}
