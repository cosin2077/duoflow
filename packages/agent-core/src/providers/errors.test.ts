import { describe, expect, it } from "vitest";
import { classifyTransportFailure, normalizeProviderError } from "./errors";

describe("normalizeProviderError transport classification", () => {
  it("keeps a DNS failure identifiable instead of a generic retryable error", () => {
    const error = normalizeProviderError(
      new TypeError("Failed to fetch", {
        cause: new Error("getaddrinfo ENOTFOUND invalid.example"),
      }),
    );
    expect(error).toMatchObject({
      code: "PROVIDER_ERROR",
      retryable: true,
      failureKind: "dns",
    });
    expect(error.message).toContain("无法解析模型服务地址");
  });

  it("classifies a refused connection as a network failure", () => {
    expect(classifyTransportFailure(new TypeError("Failed to fetch"))).toMatchObject({
      kind: "network",
    });
    const error = normalizeProviderError(
      new TypeError("NetworkError when attempting to fetch resource."),
    );
    expect(error).toMatchObject({ failureKind: "network", retryable: true });
    expect(error.message).toContain("无法连接模型服务");
  });

  it("never turns an abort into a transport failure", () => {
    const abort = new DOMException("user stopped", "AbortError");
    expect(classifyTransportFailure(abort)).toBeUndefined();
    expect(normalizeProviderError(abort)).toMatchObject({ code: "ABORTED" });
    expect(normalizeProviderError(abort).failureKind).toBeUndefined();
  });

  it("leaves unrelated errors on the existing generic path", () => {
    const error = normalizeProviderError(new Error("weird thing happened"));
    expect(error).toMatchObject({ code: "PROVIDER_ERROR", retryable: true });
    expect(error.failureKind).toBeUndefined();
    expect(error.message).toBe("The model provider request failed");
  });
});
