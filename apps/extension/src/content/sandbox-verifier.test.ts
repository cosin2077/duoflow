import { afterEach, describe, expect, it, vi } from "vitest";

import { buildSandboxVerificationDocument, verifyInSandbox } from "./sandbox-verifier";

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

describe("sandbox bridge readiness and runtime failures", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });
  function signal(type: string, source?: MessageEventSource | null, channelOverride?: string) {
    const iframe = document.querySelector("iframe");
    if (!iframe) throw new Error("Sandbox frame missing");
    const match = iframe.srcdoc.match(/const channel=([^;]+);/u);
    if (!match?.[1]) throw new Error("Sandbox channel missing");
    const channel = channelOverride ?? JSON.parse(match[1]);
    window.dispatchEvent(
      new MessageEvent("message", {
        source: source === undefined ? iframe.contentWindow : source,
        data: { channel, type, message: "Fixture runtime failure" },
      }),
    );
  }
  it.each(["html", "javascript"] as const)(
    "fails closed when the %s bridge never starts",
    async (kind) => {
      vi.useFakeTimers();
      const result = verifyInSandbox(document, { kind, source: "Fixture", timeout: 500 });
      await vi.advanceTimersByTimeAsync(800);
      expect((await result).errors).toContainEqual(
        expect.objectContaining({ type: "verification-unavailable", severity: "error" }),
      );
      expect(document.querySelector("iframe")).toBeNull();
    },
  );
  it.each(["wrong-source", "wrong-channel"])("rejects forged readiness from %s", async (kind) => {
    vi.useFakeTimers();
    const result = verifyInSandbox(document, {
      kind: "javascript",
      source: "void 0;",
      timeout: 500,
    });
    signal(
      "ready",
      kind === "wrong-source" ? window : undefined,
      kind === "wrong-channel" ? "other-channel" : undefined,
    );
    await vi.advanceTimersByTimeAsync(800);
    expect((await result).errors).toContainEqual(
      expect.objectContaining({ type: "verification-unavailable" }),
    );
  });
  it("accepts readiness from the exact frame and channel", async () => {
    vi.useFakeTimers();
    const result = verifyInSandbox(document, {
      kind: "javascript",
      source: "void 0;",
      timeout: 500,
    });
    signal("ready");
    await vi.advanceTimersByTimeAsync(800);
    expect(await result).toEqual({ errors: [], timedOut: false });
    expect(document.querySelector("iframe")).toBeNull();
  });
  it.each(["html", "javascript"] as const)(
    "treats %s resource failures as errors",
    async (kind) => {
      vi.useFakeTimers();
      const result = verifyInSandbox(document, { kind, source: "Fixture", timeout: 1000 });
      signal("ready");
      signal("resource-error");
      const iframe = document.querySelector("iframe");
      iframe?.dispatchEvent(new Event("load"));
      await vi.advanceTimersByTimeAsync(800);
      expect((await result).errors).toContainEqual({
        type: "resource-error",
        severity: "error",
        message: "Fixture runtime failure",
      });
    },
  );
});
