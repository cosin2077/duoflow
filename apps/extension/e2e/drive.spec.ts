import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { type ExtensionHarness, expect, test } from "./fixtures/extension";

const execFileAsync = promisify(execFile);
const guardScript = "/root/.codex/skills/computer-use-coordination/scripts/session_guard.py";
const resource = "wa-region-acceptance-isolated-runner";

async function reserve(extension: ExtensionHarness) {
  const session = process.env.WA_REGION_ACCEPTANCE_SESSION;
  if (!session) return async () => undefined;
  const binding = await extension.computerBinding();
  const common = ["--session", session];
  await execFileAsync("python3", [
    guardScript,
    "bind",
    resource,
    ...common,
    "--replace",
    "--backend",
    "playwright-live-wxt-dev",
    "--browser-pid",
    String(binding.browserPid),
    "--profile",
    binding.profile,
    "--target-id",
    binding.targetId,
  ]);
  const check = async () =>
    execFileAsync("python3", [
      guardScript,
      "check",
      resource,
      ...common,
      "--browser-pid",
      String(binding.browserPid),
      "--target-id",
      binding.targetId,
    ]);
  await check();
  return check;
}

test("backs up, restores, tests, and disconnects Google Drive through the settings UI", async ({
  extension,
}) => {
  const check = await reserve(extension);
  if (process.env.WA_REGION_ACCEPTANCE_SESSION) {
    expect(process.env.WEB_ASSIST_E2E_EXTENSION_PATH).toMatch(/chrome-mv3-dev$/u);
  }
  await check();
  const worker = await extension.worker();
  await worker.evaluate(() => {
    const fixture = globalThis as typeof globalThis & {
      driveFixtureFiles?: Array<{
        id: string;
        name: string;
        bytes: ArrayBuffer;
        etag: string;
      }>;
      driveFixtureNextId?: number;
      driveFixtureRevoked?: boolean;
      driveFixtureRequests?: string[];
    };
    let files = fixture.driveFixtureFiles;
    if (!files) {
      files = [
        {
          id: "fixture-backup",
          name: "web-assist-backup.webassist",
          bytes: new ArrayBuffer(0),
          etag: '"fixture-v1"',
        },
      ];
      fixture.driveFixtureFiles = files;
    }
    let requests = fixture.driveFixtureRequests;
    if (!requests) {
      requests = [];
      fixture.driveFixtureRequests = requests;
    }
    const textBytes = (value: string) => new TextEncoder().encode(value);
    const indexOfBytes = (source: Uint8Array, target: Uint8Array, start = 0) => {
      outer: for (let index = start; index <= source.length - target.length; index += 1) {
        for (let offset = 0; offset < target.length; offset += 1) {
          if (source[index + offset] !== target[offset]) continue outer;
        }
        return index;
      }
      return -1;
    };
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      requests.push(`${String(init?.method ?? "GET").toUpperCase()} ${url.origin}${url.pathname}`);
      if (url.origin === "https://oauth2.googleapis.com" && url.pathname === "/revoke") {
        fixture.driveFixtureRevoked =
          init?.method === "POST" && Boolean(url.searchParams.get("token"));
        return new Response(null, { status: fixture.driveFixtureRevoked ? 200 : 400 });
      }
      if (url.origin !== "https://www.googleapis.com") {
        throw new Error(`Drive fixture rejected unexpected request: ${url.href}`);
      }
      if (url.pathname === "/drive/v3/files") {
        const query = url.searchParams.get("q") ?? "";
        const exact = /^name = '((?:\\.|[^'])*)'/u.exec(query)?.[1]?.replaceAll("\\'", "'");
        const prefix = /^name contains '([^']+)'/u.exec(query)?.[1];
        const matches = files.filter(
          (file) =>
            (exact === undefined || file.name === exact) &&
            (prefix === undefined || file.name.includes(prefix)),
        );
        return Response.json({
          files: matches.map(({ id, name }) => ({
            id,
            name,
            modifiedTime: "2026-08-21T00:00:00.000Z",
          })),
        });
      }
      const uploadPath = "/upload/drive/v3/files/";
      const drivePath = "/drive/v3/files/";
      const fileId = decodeURIComponent(
        url.pathname.startsWith(uploadPath)
          ? url.pathname.slice(uploadPath.length)
          : url.pathname.slice(drivePath.length),
      );
      const existing = files.find((file) => file.id === fileId);
      if (url.pathname.startsWith("/drive/v3/files/") && url.searchParams.has("fields")) {
        if (!existing) return new Response(null, { status: 404 });
        return Response.json(
          { id: existing.id, name: existing.name, version: "1" },
          { headers: { etag: existing.etag } },
        );
      }
      if (url.pathname.startsWith("/upload/drive/v3/files/") && init?.method === "PATCH") {
        if (!existing || new Headers(init.headers).get("if-match") !== existing.etag) {
          return new Response(null, { status: 412 });
        }
        existing.bytes = await new Response(init.body).arrayBuffer();
        existing.etag = `"fixture-${(Number(existing.etag.match(/(\d+)/u)?.[1]) || 1) + 1}"`;
        return Response.json(
          {
            id: existing.id,
            name: existing.name,
            size: String(existing.bytes.byteLength),
          },
          { headers: { etag: existing.etag } },
        );
      }
      if (url.pathname === "/upload/drive/v3/files" && init?.method === "POST") {
        const contentType = new Headers(init.headers).get("content-type") ?? "";
        const boundary = /boundary=([^;]+)/u.exec(contentType)?.[1];
        if (!boundary)
          throw new Error("Drive fixture received multipart upload without a boundary");
        const body = new Uint8Array(await new Response(init.body).arrayBuffer());
        const metadataMarker = textBytes("Content-Type: application/json; charset=UTF-8\r\n\r\n");
        const metadataStart = indexOfBytes(body, metadataMarker);
        const metadataEnd = indexOfBytes(body, textBytes(`\r\n--${boundary}\r\n`), metadataStart);
        const dataMarker = textBytes("Content-Type: application/octet-stream\r\n\r\n");
        const dataStartMarker = indexOfBytes(body, dataMarker, metadataEnd);
        const dataStart = dataStartMarker + dataMarker.byteLength;
        const dataEnd = indexOfBytes(body, textBytes(`\r\n--${boundary}--`), dataStart);
        if (metadataStart < 0 || metadataEnd < 0 || dataStartMarker < 0 || dataEnd < 0)
          throw new Error("Drive fixture could not parse multipart upload");
        const metadata = JSON.parse(
          new TextDecoder().decode(
            body.slice(metadataStart + metadataMarker.byteLength, metadataEnd),
          ),
        ) as { name?: unknown };
        if (typeof metadata.name !== "string")
          throw new Error("Drive fixture upload name is missing");
        const created = {
          id: `fixture-file-${(fixture.driveFixtureNextId ?? 0) + 1}`,
          name: metadata.name,
          bytes: body.slice(dataStart, dataEnd).buffer,
          etag: '"fixture-v1"',
        };
        fixture.driveFixtureNextId = (fixture.driveFixtureNextId ?? 0) + 1;
        files.push(created);
        return Response.json(
          { id: created.id, name: created.name, size: String(created.bytes.byteLength) },
          { headers: { etag: created.etag } },
        );
      }
      if (url.pathname.startsWith("/drive/v3/files/") && url.searchParams.get("alt") === "media") {
        if (!existing) return new Response(null, { status: 404 });
        return new Response(existing.bytes, {
          headers: { "content-type": "application/octet-stream" },
        });
      }
      if (url.pathname === "/drive/v3/about") {
        return Response.json({ user: { emailAddress: "fixture@example.test" } });
      }
      return new Response(null, { status: 404 });
    };
  });
  await check();
  await extension.configureDriveFixture("fixture-client-id");
  await check();
  const options = await extension.openExtensionPage("options.html");
  await options
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "服务与备份", exact: true })
    .click();
  const services = options.getByRole("region", { name: "服务与备份" });
  const drive = services.locator(".wa-service-box").filter({ hasText: "Google Drive 备份" });
  const driveStatus = drive.locator(".wa-service-status-icon");
  const nativeServices = options.getByRole("region", {
    name: "Chrome 原生服务、数据与诊断",
  });
  await expect(nativeServices).toBeVisible();
  await expect(nativeServices.getByRole("button", { name: "导出加密备份" })).toBeVisible();
  await expect(nativeServices.getByRole("button", { name: "导入备份" })).toBeVisible();
  await expect(driveStatus).toHaveAttribute("aria-label", "已连接");
  await check();
  await services.getByLabel("Drive 备份密码", { exact: true }).fill("fixture-passphrase");
  await services.getByRole("button", { name: "立即备份" }).click();
  await expect(services.getByText(/已备份/)).toBeVisible();
  await check();
  await expect
    .poll(() =>
      worker.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              driveFixtureFiles?: Array<{ name: string; bytes: ArrayBuffer }>;
            }
          ).driveFixtureFiles?.find((file) => file.name === "web-assist-backup.webassist")?.bytes
            .byteLength ?? 0,
      ),
    )
    .toBeGreaterThan(0);

  const archive = await extension
    .rpc<{ id: string; bytes: number }>("drive.archive.backup", {})
    .catch(async (error: unknown) => {
      const state = await worker.evaluate(() => {
        const fixture = globalThis as typeof globalThis & {
          driveFixtureFiles?: Array<{ name: string; bytes: ArrayBuffer }>;
          driveFixtureRequests?: string[];
        };
        return {
          requests: fixture.driveFixtureRequests,
          files: fixture.driveFixtureFiles?.map(({ name, bytes }) => ({
            name,
            bytes: bytes.byteLength,
          })),
        };
      });
      throw new Error(`Drive archive backup failed with fixture state ${JSON.stringify(state)}`, {
        cause: error,
      });
    });
  expect(archive.id).toMatch(/^snapshot_[a-f0-9]{32}$/u);
  expect(archive.bytes).toBeGreaterThan(0);
  const snapshots = await extension.rpc<Array<{ id: string }>>("drive.archive.list", {});
  expect(snapshots.map(({ id }) => id)).toContain(archive.id);
  await expect(
    extension.rpc<{ restored: true }>("drive.archive.restore", { id: archive.id }),
  ).resolves.toMatchObject({ restored: true });
  await expect
    .poll(() =>
      worker.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              driveFixtureFiles?: Array<{ name: string }>;
            }
          ).driveFixtureFiles?.filter((file) => file.name.startsWith("wa-archive-chunk-")).length ??
          0,
      ),
    )
    .toBeGreaterThan(0);

  await services.getByRole("button", { name: "测试" }).click();
  await expect(driveStatus).toHaveAttribute("aria-label", "已连接 fixture@example.test");
  await check();
  options.once("dialog", (dialog) => dialog.accept());
  await services.getByRole("button", { name: "从云端恢复" }).click();
  await expect(services.getByText("已从云端恢复")).toBeVisible();
  await check();

  options.once("dialog", (dialog) => dialog.accept());
  await services.getByRole("button", { name: "断开" }).click();
  await expect(driveStatus).toHaveAttribute("aria-label", "未连接");
  await expect(services.getByText("已断开 Google Drive，并已在 Google 端撤销授权")).toBeVisible();
  await expect
    .poll(() =>
      worker.evaluate(() =>
        Boolean(
          (globalThis as typeof globalThis & { driveFixtureRevoked?: boolean }).driveFixtureRevoked,
        ),
      ),
    )
    .toBe(true);
  await check();
});
