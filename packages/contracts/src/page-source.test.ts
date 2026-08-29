import { describe, expect, it } from "vitest";

import {
  DomainErrorCodeSchema,
  PageSourceOverlaySchema,
  PageSourceResourceSchema,
  PageSourceSearchQuerySchema,
} from "./index";

describe("page source contracts", () => {
  it("validates captured and unavailable resources without conflating them", () => {
    expect(
      PageSourceResourceSchema.parse({
        id: "source-1",
        tabId: 7,
        documentId: "document-1",
        kind: "script",
        source: "debugger",
        url: "https://example.test/app.js",
        mimeType: "text/javascript",
        size: 42,
        sha256: "a".repeat(64),
        capturedAt: 10,
        availability: "available",
        redacted: true,
        truncated: false,
      }),
    ).toMatchObject({ availability: "available", kind: "script" });

    expect(
      PageSourceResourceSchema.safeParse({
        id: "source-2",
        tabId: 7,
        documentId: "document-1",
        kind: "response",
        source: "network",
        url: "https://example.test/api",
        mimeType: "application/json",
        size: 0,
        capturedAt: 10,
        availability: "unavailable",
      }).success,
    ).toBe(false);
  });

  it("bounds search and overlay inputs and exposes the protected target code", () => {
    expect(DomainErrorCodeSchema.parse("PROTECTED_TARGET")).toBe("PROTECTED_TARGET");
    expect(PageSourceSearchQuerySchema.safeParse({ tabId: 1, text: "x", limit: 51 }).success).toBe(
      false,
    );
    expect(
      PageSourceOverlaySchema.safeParse({
        id: "overlay-1",
        tabId: 1,
        documentId: "document-1",
        origin: "https://example.test",
        urlPattern: "https://example.test/*",
        kind: "javascript",
        code: "document.body.dataset.test = 'yes'",
        persistent: true,
        enabled: true,
        applications: [],
        createdAt: 1,
        updatedAt: 1,
      }).success,
    ).toBe(true);
    expect(
      PageSourceOverlaySchema.safeParse({
        id: "overlay-2",
        tabId: 1,
        documentId: "document-1",
        origin: "https://example.test",
        urlPattern: "https://example.test/*",
        kind: "css",
        code: "body {}",
        persistent: true,
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      }).success,
    ).toBe(false);
  });
});
