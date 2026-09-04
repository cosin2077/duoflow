import { describe, expect, it } from "vitest";

import { safeErrorMessage } from "./safe-error";

describe("safeErrorMessage", () => {
  it("keeps useful failure context while redacting credentials and URL secrets", () => {
    const message = safeErrorMessage(
      new Error(
        "startup failed Authorization: Bearer token-value https://user:pass@example.test/?api_key=secret",
      ),
      "Background operation failed",
    );

    expect(message).toContain("startup failed");
    expect(message).not.toContain("token-value");
    expect(message).not.toContain("user:pass");
    expect(message).not.toContain("secret");
  });

  it("redacts quoted JSON and key-value credentials containing spaces", () => {
    const message = safeErrorMessage(
      new Error(
        'request failed {"apiKey":"secret with spaces","password":"quoted pass"} token="another secret"',
      ),
    );

    expect(message).toContain("request failed");
    expect(message).not.toContain("secret with spaces");
    expect(message).not.toContain("quoted pass");
    expect(message).not.toContain("another secret");
  });
});
