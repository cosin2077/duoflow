import { expect, test } from "./fixtures/extension";

test("uploads, lists, and restores a complete archive through the Server fixture", async ({
  extension,
  providerServer,
}) => {
  await extension.configureServer(`${providerServer.primaryUrl}/remote/assist`, "e2e-server-token");

  const options = await extension.openExtensionPage("options.html");
  const response = await options.evaluate(async () => {
    const result = await chrome.runtime.sendMessage({
      version: 1,
      id: `request_${crypto.randomUUID()}`,
      method: "archive.server.backup",
      params: {},
    });
    return result;
  });
  await options.close();
  expect(response).toMatchObject({ ok: true });
  const created = response.value as { id: string; sites: number; bytes: number };
  expect(created).toMatchObject({ sites: 0 });
  expect(created.bytes).toBeGreaterThan(0);
  expect(providerServer.archiveChunks.size).toBeGreaterThan(0);
  expect(providerServer.archiveSnapshots.has(created.id)).toBe(true);

  const listPage = await extension.openExtensionPage("options.html");
  const listResponse = await listPage.evaluate(async () =>
    chrome.runtime.sendMessage({
      version: 1,
      id: `request_${crypto.randomUUID()}`,
      method: "archive.server.list",
      params: {},
    }),
  );
  await listPage.close();
  expect(listResponse).toMatchObject({ ok: true });
  const snapshots = listResponse.value as Array<{ id: string }>;
  expect(snapshots).toContainEqual(expect.objectContaining({ id: created.id }));
  await expect(extension.rpc("archive.server.restore", { id: created.id })).resolves.toEqual({
    restored: true,
  });
});
