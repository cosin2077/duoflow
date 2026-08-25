import { describe, expect, it } from "vitest";

import { buildSandboxVerificationDocument } from "./sandbox-verifier";

describe("sandbox verification document", () => {
  it("blocks network capabilities while retaining isolated inline script execution", () => {
    const document = buildSandboxVerificationDocument(
      "html",
      "<html><head><title>Fixture</title></head><body><script>throw new Error('boom')</script></body></html>",
      "channel-123",
    );

    expect(document).toContain("default-src 'none'");
    expect(document).toContain("connect-src 'none'");
    expect(document).toContain("form-action 'none'");
    expect(document).toContain("script-src 'unsafe-inline'");
    expect(document).toContain("channel-123");
    expect(document).toContain("throw new Error('boom')");
  });

  it("places the CSP before scripts that precede the source document head", () => {
    const document = buildSandboxVerificationDocument(
      "html",
      "<script>fetch('https://example.test/leak')</script><html><head><title>Late head</title></head><body></body></html>",
      "channel-before-head",
    );

    expect(document.indexOf('http-equiv="Content-Security-Policy"')).toBeGreaterThanOrEqual(0);
    expect(document.indexOf('http-equiv="Content-Security-Policy"')).toBeLessThan(
      document.indexOf("fetch('https://example.test/leak')"),
    );
  });

  it("escapes closing script tokens in JavaScript artifacts", () => {
    const document = buildSandboxVerificationDocument(
      "javascript",
      'const marker = "</script>"; throw new Error(marker)',
      "channel-456",
    );

    expect(document).toContain("<\\/script>");
    expect(document.match(/<script>/gu)).toHaveLength(2);
  });
});
