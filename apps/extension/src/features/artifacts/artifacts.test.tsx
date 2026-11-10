import "fake-indexeddb/auto";
import "@testing-library/jest-dom/vitest";

import { Buffer, Blob as NodeBlob } from "node:buffer";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ArtifactIdSchema } from "@web-assist/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { RpcRouter } from "../../platform/messaging/router";
import { WebAssistDatabase } from "../../platform/storage/database";
import { ArtifactView } from "./ArtifactView";
import {
  ArtifactPreview,
  ArtifactPreviewDialog,
  createHtmlPreviewDocument,
  isTextArtifact,
  MAX_TEXT_PREVIEW_BYTES,
} from "./preview";
import { registerArtifactRoutes } from "./routes";
import { ArtifactService } from "./service";

const databases: WebAssistDatabase[] = [];

beforeAll(() => vi.stubGlobal("Blob", NodeBlob));

afterAll(() => vi.unstubAllGlobals());

function createService(now: () => number = () => 10) {
  const database = new WebAssistDatabase(`web-assist-artifacts-${crypto.randomUUID()}`);
  databases.push(database);
  return { database, service: new ArtifactService(database, now) };
}

afterEach(async () => {
  cleanup();
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("ArtifactService", () => {
  it("creates and resolves attachment bytes through validated RPC routes", async () => {
    const { service } = createService();
    const router = registerArtifactRoutes(new RpcRouter(), service);
    const created = await router.dispatch({
      version: 1,
      id: `request_${crypto.randomUUID()}`,
      method: "artifact.create",
      params: { name: "note.txt", mimeType: "text/plain", base64: "aGVsbG8=" },
    });
    if (!created.ok) throw new Error("artifact creation failed");
    const artifactId = (created.value as { id: string }).id;

    const resolved = await router.dispatch({
      version: 1,
      id: `request_${crypto.randomUUID()}`,
      method: "artifact.get",
      params: { id: artifactId },
    });

    expect(resolved).toMatchObject({
      ok: true,
      value: { artifact: { id: artifactId, name: "note.txt" }, base64: "aGVsbG8=" },
    });
  });

  it("accepts an 11 MiB attachment through the production RPC route", async () => {
    const { database, service } = createService();
    const router = registerArtifactRoutes(new RpcRouter(), service);
    const size = 11 * 1024 * 1024;
    const base64 = Buffer.alloc(size, 0x61).toString("base64");

    const created = await router.dispatch({
      version: 1,
      id: `request_${crypto.randomUUID()}`,
      method: "artifact.create",
      params: { name: "large.bin", mimeType: "application/octet-stream", base64 },
    });

    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const artifactId = (created.value as { id: string }).id;
    await expect(service.get(ArtifactIdSchema.parse(artifactId))).resolves.toMatchObject({
      size,
      blob: { size },
    });
    await expect(database.artifactBlobs.count()).resolves.toBe(1);
  });

  it("hashes real bytes and stores one blob for duplicate content", async () => {
    const { database, service } = createService();

    const first = await service.create({
      kind: "file",
      mimeType: "text/plain",
      name: "first.txt",
      blob: new Blob(["same"], { type: "text/plain" }),
    });
    const second = await service.create({
      kind: "file",
      mimeType: "text/plain",
      name: "second.txt",
      blob: new Blob(["same"], { type: "text/plain" }),
    });

    expect(first.sha256).toBe("0967115f2813a3541eaef77de9d9d5773f1c0c04314b0bbfe4ff3b3b1c55b5d5");
    expect(second).toMatchObject({ sha256: first.sha256, name: "second.txt" });
    expect(second.id).not.toBe(first.id);
    expect(await database.artifacts.count()).toBe(2);
    expect(await database.artifactBlobs.count()).toBe(1);
    const resolved = await service.get(second.id);
    expect(resolved?.blob.size).toBe(4);
    expect(resolved?.blob.type).toBe("text/plain");
  });

  it("rejects metadata whose declared MIME type conflicts with a typed blob", async () => {
    const { service } = createService();

    await expect(
      service.create({
        kind: "file",
        mimeType: "text/html",
        blob: new Blob(["plain"], { type: "text/plain" }),
      }),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
  });

  it("lists newest artifact metadata first without loading blob bodies", async () => {
    let now = 10;
    const { service } = createService(() => now++);
    await service.create({
      kind: "file",
      mimeType: "text/plain",
      name: "older.txt",
      blob: new Blob(["old"], { type: "text/plain" }),
    });
    await service.create({
      kind: "export",
      mimeType: "application/json",
      name: "newer.json",
      blob: new Blob(["{}"], { type: "application/json" }),
    });

    await expect(service.list()).resolves.toMatchObject([
      { name: "newer.json", createdAt: 11 },
      { name: "older.txt", createdAt: 10 },
    ]);
  });
});

describe("ArtifactView", () => {
  it("offers explicit preview and download actions", () => {
    const onPreview = vi.fn();
    const onDownload = vi.fn();
    const artifact = {
      id: ArtifactIdSchema.parse("artifact_00000000-0000-4000-8000-000000000001"),
      kind: "file" as const,
      mimeType: "text/html",
      name: "report.html",
      size: 2048,
      sha256: "a".repeat(64),
      createdAt: 10,
    };

    render(<ArtifactView artifacts={[artifact]} onPreview={onPreview} onDownload={onDownload} />);

    expect(screen.getByText("report.html")).toBeInTheDocument();
    expect(screen.getByText("2 KB · text/html")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "预览 report.html" }));
    fireEvent.click(screen.getByRole("button", { name: "下载 report.html" }));
    expect(onPreview).toHaveBeenCalledWith(artifact);
    expect(onDownload).toHaveBeenCalledWith(artifact);
  });

  it.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1024, "1 KB"],
    [1024 ** 2, "1.0 MB"],
  ])("renders %i bytes with the native artifact size label %s", (size, label) => {
    const artifact = {
      id: ArtifactIdSchema.parse(
        `artifact_00000000-0000-4000-8000-${String(size).padStart(12, "0")}`,
      ),
      kind: "file" as const,
      mimeType: "image/png",
      name: "image.png",
      size,
      sha256: "a".repeat(64),
      createdAt: 10,
    };

    render(<ArtifactView artifacts={[artifact]} onPreview={vi.fn()} onDownload={vi.fn()} />);

    expect(screen.getByText(`${label} · image/png`)).toBeInTheDocument();
  });
});

describe("safe HTML preview", () => {
  it("uses a unique-origin sandbox, restrictive CSP, and per-preview channel nonce", () => {
    const preview = createHtmlPreviewDocument(
      "<h1>产物</h1><script>top.location='https://evil.test'</script>",
      () => "preview-nonce-123",
    );

    expect(preview.sandbox).toBe("allow-scripts");
    expect(preview.sandbox).not.toContain("allow-same-origin");
    expect(preview.srcDoc).toContain("default-src 'none'");
    expect(preview.srcDoc).toContain("script-src 'nonce-preview-nonce-123'");
    expect(preview.srcDoc).toContain("preview-nonce-123");
  });

  it("creates an explicit executable preview that remains network-isolated", () => {
    const preview = createHtmlPreviewDocument(
      "<!doctype html><html><head><title>Demo</title></head><body><script>document.body.dataset.ran='yes'</script></body></html>",
      () => "run-nonce-123",
      "run",
    );

    expect(preview.mode).toBe("run");
    expect(preview.sandbox).toBe("allow-scripts");
    expect(preview.srcDoc).toContain("script-src 'unsafe-inline'");
    expect(preview.srcDoc).toContain("connect-src 'none'");
    expect(preview.srcDoc).toContain("form-action 'none'");
    expect(preview.srcDoc).toContain("document.body.dataset.ran='yes'");
    expect(preview.srcDoc).not.toContain("allow-same-origin");
  });

  it("requires an explicit action before switching an HTML artifact to run mode", async () => {
    const artifact = {
      id: ArtifactIdSchema.parse("artifact_00000000-0000-4000-8000-000000000002"),
      kind: "file" as const,
      mimeType: "text/html",
      name: "interactive.html",
      size: 41,
      sha256: "b".repeat(64),
      createdAt: 10,
      blob: new Blob(["<script>document.body.textContent='ran'</script>"], {
        type: "text/html",
      }),
    };

    render(<ArtifactPreviewDialog artifact={artifact} onClose={vi.fn()} onDownload={vi.fn()} />);

    expect(await screen.findByTitle("interactive.html 安全预览")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "运行 HTML 预览" }));
    expect(screen.getByTitle("interactive.html 运行预览")).toBeInTheDocument();
  });

  it("renders the preview in an explicitly titled iframe", () => {
    render(<ArtifactPreview html="<p>报告</p>" title="研究报告预览" nonce={() => "fixed"} />);

    const frame = screen.getByTitle("研究报告预览");
    expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    expect(frame).not.toHaveAttribute("allow", expect.stringContaining("clipboard"));
  });
});

describe("attachment text preview formats", () => {
  it.each([
    "notes.md",
    "data.csv",
    "data.json",
    "example.tsx",
    "script.py",
    "main.rs",
    "config.yaml",
  ])("recognizes %s even without a useful MIME type", (name) => {
    expect(isTextArtifact({ name, mimeType: "application/octet-stream" })).toBe(true);
  });
  it.each(["photo.png", "report.pdf", "archive.zip"])("keeps %s out of text previews", (name) => {
    expect(isTextArtifact({ name, mimeType: "application/octet-stream" })).toBe(false);
  });
});

describe("bounded preview and URL ownership", () => {
  const base = {
    id: ArtifactIdSchema.parse("artifact_00000000-0000-4000-8000-000000000003"),
    kind: "file" as const,
    name: "large.html",
    mimeType: "text/html",
    size: 1,
    sha256: "c".repeat(64),
    createdAt: 10,
  };
  it("never reads or renders an oversized text/HTML blob even if metadata understates its size", () => {
    const blob = new Blob(["x".repeat(MAX_TEXT_PREVIEW_BYTES + 1)], { type: "text/html" });
    const text = vi.spyOn(blob, "text");
    render(
      <ArtifactPreviewDialog artifact={{ ...base, blob }} onClose={vi.fn()} onDownload={vi.fn()} />,
    );
    expect(screen.getByText(/超过 2 MB/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "运行 HTML 预览" })).toBeNull();
    expect(document.querySelector("iframe, pre")).toBeNull();
    expect(text).not.toHaveBeenCalled();
  });
  it("releases an image URL on pagehide, and only once when subsequently unmounted", () => {
    const create = vi.fn(() => "blob:owned-preview");
    const revoke = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: create });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revoke });
    const { unmount } = render(
      <ArtifactPreviewDialog
        artifact={{ ...base, mimeType: "image/png", name: "image.png", blob: new Blob(["png"]) }}
        onClose={vi.fn()}
        onDownload={vi.fn()}
      />,
    );
    expect(create).toHaveBeenCalledOnce();
    expect(revoke).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("pagehide"));
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:owned-preview");
    unmount();
    expect(revoke).toHaveBeenCalledOnce();
  });
  it("dispatches downloads to the persistent owner with original bytes and propagates missing artifacts", async () => {
    const { service } = createService();
    const artifact = await service.create({
      kind: "file",
      name: "notes.txt",
      mimeType: "text/plain",
      blob: new Blob(["download bytes"], { type: "text/plain" }),
    });
    const download = vi.fn(async (_blob: Blob, _filename: string) => 17);
    const router = registerArtifactRoutes(new RpcRouter(), service, { download });
    const request = (id: string) =>
      router.dispatch({
        version: 1,
        id: `request_${crypto.randomUUID()}`,
        method: "artifact.download",
        params: { id },
      });
    expect(await request(artifact.id)).toMatchObject({ ok: true, value: { downloadId: 17 } });
    expect(download).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), "notes.txt");
    expect(await download.mock.calls[0]?.[0]?.text()).toBe("download bytes");
    expect(await request("artifact_00000000-0000-4000-8000-000000000099")).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
    expect(download).toHaveBeenCalledOnce();
  });
  it.each([
    "application/json-patch",
    "application/javascript-evil",
    "application/xml-zip",
    "application/x-python-binary",
  ])("rejects MIME prefixes such as %s", (mimeType) => {
    expect(isTextArtifact({ mimeType, name: "opaque.bin" })).toBe(false);
  });
  it.each([
    "text/plain",
    "text/markdown; charset=utf-8",
    "application/json; charset=utf-8",
    "application/problem+json",
    "application/javascript",
  ])("recognizes complete MIME %s", (mimeType) => {
    expect(isTextArtifact({ mimeType })).toBe(true);
  });
});
