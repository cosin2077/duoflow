import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { domainError } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PageSourceView } from "./PageSourceView";
import type { PageSourceUiSource } from "./ui-source";

afterEach(cleanup);

describe("PageSourceView", () => {
  it("announces a truncated long line before skipping it and keeps full-artifact download", async () => {
    const user = userEvent.setup();
    const resource = {
      id: "long-line",
      tabId: 8,
      documentId: "document-1",
      kind: "script" as const,
      source: "page" as const,
      url: "https://example.test/min.js",
      mimeType: "text/javascript",
      size: 50000,
      sha256: "a".repeat(64),
      artifactId:
        "artifact_00000000-0000-4000-8000-000000000001" as import("@web-assist/contracts").ArtifactId,
      capturedAt: 10,
      availability: "available" as const,
      redacted: false,
      truncated: false,
    };
    const source = {
      activeTab: vi.fn(async () => ({ id: 8, url: "https://example.test", title: "Fixture" })),
      list: vi.fn(async () => [resource]),
      listOverlays: vi.fn(async () => []),
      read: vi.fn(async () => ({
        resource,
        startLine: 1,
        endLine: 1,
        text: "const prefix = true;",
        truncated: true,
        hasMore: true,
      })),
      capture: vi.fn(async () => [resource]),
      search: vi.fn(async () => []),
      applyOverlay: vi.fn(),
      removeOverlay: vi.fn(),
      setOverlayEnabled: vi.fn(),
      downloadArtifact: vi.fn(async () => undefined),
    } satisfies PageSourceUiSource;
    render(<PageSourceView source={source} />);
    await user.click(await screen.findByRole("button", { name: /min\.js/ }));
    expect(await screen.findByRole("status")).toHaveTextContent("末行仅显示前缀");
    await user.click(screen.getByRole("button", { name: "下载源码 Artifact" }));
    expect(source.downloadArtifact).toHaveBeenCalledWith(resource.artifactId, "min.js");
    await user.click(screen.getByRole("button", { name: "跳过截断行，读取下一段" }));
    expect(source.read).toHaveBeenLastCalledWith({
      resourceId: "long-line",
      startLine: 2,
      lineCount: 200,
    });
  });
  it("offers a direct path to the page-source permission when access is disabled", async () => {
    const unused = async () => {
      throw new Error("Not used in this scenario");
    };
    const source: PageSourceUiSource = {
      activeTab: async () => ({ id: 8, url: "https://example.test/", title: "Fixture" }),
      list: async () => {
        throw domainError("PERMISSION_DENIED", "Page source permission is disabled");
      },
      listOverlays: async () => [],
      capture: async () => [],
      search: async () => [],
      read: unused,
      applyOverlay: unused,
      setOverlayEnabled: unused,
      removeOverlay: async () => false,
      downloadArtifact: async () => undefined,
    };
    const openSettings = vi.fn();
    render(<PageSourceView source={source} onOpenSettings={openSettings} />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "开启页面源码权限" }));
    expect(openSettings).toHaveBeenCalledOnce();
  });

  it("renders the disabled-permission state as a neutral empty state, not an alert [WA-060]", async () => {
    const unused = async () => {
      throw new Error("Not used in this scenario");
    };
    const source: PageSourceUiSource = {
      activeTab: async () => ({ id: 8, url: "https://example.test/", title: "Fixture" }),
      list: async () => {
        throw domainError("PERMISSION_DENIED", "Page source permission is disabled");
      },
      listOverlays: async () => [],
      capture: async () => {
        throw domainError("PERMISSION_DENIED", "Page source permission is disabled");
      },
      search: async () => {
        throw domainError("PERMISSION_DENIED", "Page source permission is disabled");
      },
      read: unused,
      applyOverlay: unused,
      setOverlayEnabled: unused,
      removeOverlay: async () => false,
      downloadArtifact: async () => undefined,
    };
    render(<PageSourceView source={source} onOpenSettings={vi.fn()} />);

    expect(await screen.findByText(/页面源码权限未开启/u)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "开启页面源码权限" })).toBeInTheDocument();
  });

  it("captures, searches and reads a selected resource without loading all source text", async () => {
    const resource = {
      id: "source-1",
      tabId: 8,
      documentId: "document-1",
      kind: "script" as const,
      source: "debugger" as const,
      url: "https://example.test/app.js",
      mimeType: "text/javascript",
      size: 42,
      sha256: "a".repeat(64),
      capturedAt: 10,
      availability: "available" as const,
      redacted: false,
      truncated: false,
    };
    const originalResource = {
      ...resource,
      id: "source-original",
      url: "https://example.test/src/app.ts",
      mimeType: "text/typescript",
    };
    const source = {
      activeTab: vi.fn(async () => ({ id: 8, url: "https://example.test/", title: "Fixture" })),
      capture: vi.fn(async () => [resource, originalResource]),
      list: vi.fn(async () => []),
      search: vi.fn(async () => [
        {
          resourceId: "source-1",
          kind: "script" as const,
          url: "https://example.test/app.js",
          line: 1,
          snippet: "const fixture = true;",
          originalLocation: {
            url: "https://example.test/src/app.ts",
            line: 12,
            column: 5,
          },
        },
      ]),
      read: vi.fn(async (input: { resourceId: string; startLine: number; lineCount: number }) => ({
        resource: input.resourceId === originalResource.id ? originalResource : resource,
        startLine: input.startLine,
        endLine: input.startLine + 1,
        text: "const fixture = true;\nconst second = true;",
        hasMore: false,
      })),
      listOverlays: vi.fn(async () => []),
      applyOverlay: vi.fn(),
      removeOverlay: vi.fn(),
      setOverlayEnabled: vi.fn(),
      downloadArtifact: vi.fn(),
    };
    const user = userEvent.setup();
    render(<PageSourceView source={source} />);

    await user.click(await screen.findByRole("button", { name: "采集当前页源码" }));
    await user.type(screen.getByRole("searchbox", { name: "搜索页面源码" }), "fixture");
    await user.click(screen.getByRole("button", { name: "搜索源码" }));
    await user.click(await screen.findByRole("button", { name: /打开命中 app\.js/u }));

    expect(await screen.findByText("const fixture = true;")).toBeInTheDocument();
    const firstLine = screen.getByRole("button", { name: "选择第 12 行" });
    const secondLine = screen.getByRole("button", { name: "选择第 13 行" });
    expect(firstLine).toHaveAttribute("aria-pressed", "true");
    await user.click(secondLine);
    expect(secondLine).toHaveAttribute("aria-pressed", "true");
    expect(secondLine).toHaveClass("is-highlight");
    expect(firstLine).toHaveAttribute("aria-pressed", "false");
    firstLine.focus();
    await user.keyboard("{Enter}");
    expect(firstLine).toHaveAttribute("aria-pressed", "true");
    secondLine.focus();
    await user.keyboard(" ");
    expect(secondLine).toHaveAttribute("aria-pressed", "true");
    expect(source.read).toHaveBeenCalledTimes(1);
    expect(source.read).toHaveBeenCalledWith({
      resourceId: "source-original",
      startLine: 12,
      lineCount: 200,
    });
  });

  it("shows Chrome's protected-target boundary as a visible state", async () => {
    const source = {
      activeTab: vi.fn(async () => ({ id: 9, url: "chrome://extensions/", title: "Extensions" })),
      capture: vi.fn(async () => {
        const error = new Error("Chrome 不允许读取这个页面的源码") as Error & { code: string };
        error.code = "PROTECTED_TARGET";
        throw error;
      }),
      list: vi.fn(async () => []),
      search: vi.fn(),
      read: vi.fn(),
      listOverlays: vi.fn(async () => []),
      applyOverlay: vi.fn(),
      removeOverlay: vi.fn(),
      setOverlayEnabled: vi.fn(),
      downloadArtifact: vi.fn(),
    };
    const user = userEvent.setup();
    render(<PageSourceView source={source} />);

    await user.click(await screen.findByRole("button", { name: "采集当前页源码" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Chrome 不允许读取这个页面的源码");
    expect(screen.getByText(/仍可打开、聚焦、刷新或关闭标签页/u)).toBeInTheDocument();
  });
});
