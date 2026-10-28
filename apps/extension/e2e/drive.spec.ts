import { expect, test } from "./fixtures/extension";

test("backs up, restores, tests, and disconnects Google Drive through the settings UI", async ({
  extension,
}) => {
  const worker = await extension.worker();
  await worker.evaluate(() => {
    const fixture = globalThis as typeof globalThis & {
      driveFixtureUpload?: ArrayBuffer;
    };
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      if (url.origin !== "https://www.googleapis.com") {
        throw new Error(`Drive fixture rejected unexpected request: ${url.href}`);
      }
      if (url.pathname === "/drive/v3/files") {
        return Response.json({
          files: [
            {
              id: "fixture-backup",
              name: "web-assist-backup.webassist",
              modifiedTime: "2026-08-21T00:00:00.000Z",
            },
          ],
        });
      }
      if (url.pathname === "/drive/v3/files/fixture-backup" && url.searchParams.has("fields")) {
        return Response.json(
          { id: "fixture-backup", name: "web-assist-backup.webassist" },
          { headers: { etag: `"fixture-v1"` } },
        );
      }
      if (url.pathname === "/upload/drive/v3/files/fixture-backup") {
        if (
          init?.method !== "PATCH" ||
          new Headers(init.headers).get("if-match") !== `"fixture-v1"`
        ) {
          return new Response(null, { status: 412 });
        }
        fixture.driveFixtureUpload = await new Response(init.body).arrayBuffer();
        return Response.json({
          id: "fixture-backup",
          name: "web-assist-backup.webassist",
          size: String(fixture.driveFixtureUpload.byteLength),
        });
      }
      if (
        url.pathname === "/drive/v3/files/fixture-backup" &&
        url.searchParams.get("alt") === "media"
      ) {
        return new Response(fixture.driveFixtureUpload, {
          headers: { "content-type": "application/octet-stream" },
        });
      }
      if (url.pathname === "/drive/v3/about") {
        return Response.json({ user: { emailAddress: "fixture@example.test" } });
      }
      return new Response(null, { status: 404 });
    };
  });
  await extension.configureDriveFixture("fixture-client-id");
  const options = await extension.openExtensionPage("options.html");
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  const services = options.getByRole("region", {
    name: "Chrome 原生服务、数据与诊断",
  });
  await services.locator("details.wa-capability-advanced > summary").click();

  await expect(services.getByText("已连接", { exact: true })).toBeVisible();
  await services.getByLabel("Drive 备份密码", { exact: true }).fill("fixture-passphrase");
  await services.getByRole("button", { name: "立即备份" }).click();
  await expect(services.getByRole("status")).toContainText("已备份");
  await expect
    .poll(() =>
      worker.evaluate(
        () =>
          (globalThis as typeof globalThis & { driveFixtureUpload?: ArrayBuffer })
            .driveFixtureUpload?.byteLength ?? 0,
      ),
    )
    .toBeGreaterThan(0);

  await services.getByRole("button", { name: "测试" }).click();
  await expect(services.getByText("已连接 fixture@example.test")).toBeVisible();
  options.once("dialog", (dialog) => dialog.accept());
  await services.getByRole("button", { name: "从云端恢复" }).click();
  await expect(services.getByRole("status")).toContainText("已从云端恢复");

  options.once("dialog", (dialog) => dialog.accept());
  await services.getByRole("button", { name: "断开" }).click();
  await expect(
    services.locator("summary").filter({ hasText: "Google Drive 备份" }).getByText("未连接"),
  ).toBeVisible();
});
