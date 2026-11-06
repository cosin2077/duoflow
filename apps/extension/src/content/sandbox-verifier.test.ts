import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildSandboxVerificationDocument,
  closeSandboxVerification,
  scrollSandboxVerification,
  verifyInSandbox,
} from "./sandbox-verifier";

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
  it.each(["html", "javascript"] as const)(
    "destroys an in-flight %s sandbox immediately on abort",
    async (kind) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const reason = new Error("Verification stopped");
      const pending = verifyInSandbox(document, {
        kind,
        source: "Fixture",
        timeout: 8000,
        visual: true,
        signal: controller.signal,
      });
      const settled = pending.then(
        (value) => ({ value, error: undefined }),
        (error) => ({ value: undefined, error }),
      );
      signal("ready");
      expect(document.querySelector("iframe")).not.toBeNull();
      controller.abort(reason);
      await vi.advanceTimersByTimeAsync(1000);
      expect(document.querySelector("iframe")).toBeNull();
      expect((await settled).error).toBe(reason);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });
  function signal(
    type: string,
    source?: MessageEventSource | null,
    channelOverride?: string,
    message = "Fixture runtime failure",
  ) {
    const iframe = document.querySelector("iframe");
    if (!iframe) throw new Error("Sandbox frame missing");
    const match = iframe.srcdoc.match(/const channel=([^;]+);/u);
    if (!match?.[1]) throw new Error("Sandbox channel missing");
    const channel = channelOverride ?? JSON.parse(match[1]);
    window.dispatchEvent(
      new MessageEvent("message", {
        source: source === undefined ? iframe.contentWindow : source,
        data: { channel, type, message },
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
  it("keeps the visual viewport fixed while reporting the full content dimensions", async () => {
    vi.useFakeTimers();
    const result = verifyInSandbox(document, {
      kind: "html",
      source: "<main>Long content</main>",
      timeout: 1000,
      visual: true,
      width: 1000,
      height: 320,
    });
    signal("ready");
    signal("content-size", undefined, undefined, JSON.stringify({ width: 1000, height: 9000 }));
    const iframe = document.querySelector("iframe");
    expect(iframe?.style.height).toBe("320px");
    iframe?.dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(800);
    expect(await result).toMatchObject({
      errors: [],
      timedOut: false,
      preview: { contentWidth: 1000, contentHeight: 9000, contentTruncated: false },
    });
  });
  it("returns the sandbox's actual scroll offset for screenshot cropping", async () => {
    vi.useFakeTimers();
    const result = verifyInSandbox(document, {
      kind: "html",
      source: "<main>Scrollable fixture</main>",
      timeout: 1000,
      visual: true,
      width: 480,
      height: 320,
    });
    signal("ready");
    document.querySelector("iframe")?.dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(800);
    const preview = (await result).preview;
    const frame = document.querySelector("iframe");
    if (!preview || !frame?.contentWindow) throw new Error("Retained sandbox preview missing");
    let requestId: string | undefined;
    vi.spyOn(frame.contentWindow, "postMessage").mockImplementation((message) => {
      const request = message as { type?: string; id?: string };
      if (request.type === "capture-scroll") requestId = request.id;
    });

    const pending = scrollSandboxVerification(document, preview.id, 120, 300);
    expect(requestId).toEqual(expect.any(String));
    const match = frame.srcdoc.match(/const channel=([^;]+);/u);
    if (!match?.[1] || !requestId) throw new Error("Sandbox scroll request missing");
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: {
          channel: JSON.parse(match[1]),
          type: "capture-scroll-ready",
          id: requestId,
          left: 119,
          top: 297,
        },
      }),
    );

    await expect(pending).resolves.toEqual({ left: 119, top: 297 });
    closeSandboxVerification(document, preview.id);
  });
  it("aborts a pending sandbox scroll immediately and clears its response wait", async () => {
    vi.useFakeTimers();
    const result = verifyInSandbox(document, {
      kind: "html",
      source: "<main>Scrollable fixture</main>",
      timeout: 1000,
      visual: true,
      width: 480,
      height: 320,
    });
    signal("ready");
    const frame = document.querySelector("iframe");
    frame?.dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(800);
    const preview = (await result).preview;
    if (!preview || !frame?.contentWindow) throw new Error("Retained sandbox preview missing");
    let requestId: string | undefined;
    vi.spyOn(frame.contentWindow, "postMessage").mockImplementation((message) => {
      const request = message as { type?: string; id?: string };
      if (request.type === "capture-scroll") requestId = request.id;
    });
    const controller = new AbortController();
    const reason = new Error("Scroll cancelled");
    const pending = scrollSandboxVerification(document, preview.id, 0, 300, controller.signal);
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    if (!requestId) throw new Error("Sandbox scroll request missing");
    const match = frame.srcdoc.match(/const channel=([^;]+);/u);
    if (!match?.[1]) throw new Error("Sandbox channel missing");
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: {
          channel: JSON.parse(match[1]),
          type: "capture-scroll-ready",
          id: requestId,
          left: 0,
          top: 300,
        },
      }),
    );
    await vi.advanceTimersByTimeAsync(2500);
    expect(document.querySelector("iframe")).toBe(frame);
    closeSandboxVerification(document, preview.id);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("caps extreme visual dimensions and reports that the screenshot was truncated", async () => {
    vi.useFakeTimers();
    const result = verifyInSandbox(document, {
      kind: "html",
      source: "<main>Oversized content</main>",
      timeout: 1000,
      visual: true,
      width: 480,
      height: 320,
    });
    signal("ready");
    signal("content-size", undefined, undefined, JSON.stringify({ width: 20_000, height: 20_000 }));
    document.querySelector("iframe")?.dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(800);

    expect(await result).toMatchObject({
      preview: {
        contentWidth: 16_384,
        contentHeight: 16_384,
        contentTruncated: true,
      },
    });
  });
  it("expires retained visual previews and clears their timer", async () => {
    vi.useFakeTimers();
    const result = verifyInSandbox(document, {
      kind: "html",
      source: "<main>Preview fixture</main>",
      timeout: 5_000,
      visual: true,
    });
    signal("ready");
    document.querySelector("iframe")?.dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(800);
    expect(await result).toMatchObject({ preview: { id: expect.any(String) } });
    expect(document.querySelector("iframe")).not.toBeNull();

    await vi.advanceTimersByTimeAsync(30_000);

    expect(document.querySelector("iframe")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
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
