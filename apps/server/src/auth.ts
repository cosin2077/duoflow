import { createHash, timingSafeEqual } from "node:crypto";

import type { AuthUser } from "./config";

function secureEqual(actual: string, expected: string): boolean {
  const actualHash = createHash("sha256").update(actual, "utf8").digest();
  const expectedHash = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(actualHash, expectedHash);
}

export function authenticate(
  authorization: string | undefined,
  users: readonly AuthUser[],
): AuthUser | undefined {
  if (!authorization) return undefined;
  if (/^Bearer\s+/iu.test(authorization)) {
    const token = authorization.replace(/^Bearer\s+/iu, "");
    return users.find((user) => user.token.length > 0 && secureEqual(token, user.token));
  }
  if (!/^Basic\s+/iu.test(authorization)) return undefined;
  try {
    const decoded = Buffer.from(authorization.replace(/^Basic\s+/iu, ""), "base64").toString(
      "utf8",
    );
    const separator = decoded.indexOf(":");
    if (separator < 0) return undefined;
    const username = decoded.slice(0, separator);
    const password = decoded.slice(separator + 1);
    const user = users.find((candidate) => candidate.username === username);
    return user?.password && secureEqual(password, user.password) ? user : undefined;
  } catch {
    return undefined;
  }
}
