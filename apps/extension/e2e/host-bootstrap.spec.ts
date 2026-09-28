import { expect, test } from "./fixtures/extension";

test("keeps the page shell available on a Service Worker controlled document", async ({
  extension,
  providerServer,
}) => {
  const pageUrl = `${providerServer.primaryUrl}/basic`;
  await extension.page.goto(pageUrl);
  await extension.page.evaluate(async () => {
    await navigator.serviceWorker.register("/bootstrap-service-worker.js");
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(
          () => reject(new Error("Service Worker did not claim")),
          5_000,
        );
        navigator.serviceWorker.addEventListener(
          "controllerchange",
          () => {
            window.clearTimeout(timeout);
            resolve();
          },
          { once: true },
        );
      });
    }
  });

  await extension.page.reload();
  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);
  await expect(extension.page.getByRole("button", { name: "打开 Web Assist" })).toBeVisible();
  await expect
    .poll(() =>
      extension.page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return {
          controlled: navigator.serviceWorker.controller !== null,
          active: registration?.active !== null && registration?.active !== undefined,
        };
      }),
    )
    .toEqual({ controlled: true, active: true });
});

test("mounts the page shell under an enforced Trusted Types policy", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/trusted-types`);

  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);
  await expect(extension.page.getByRole("button", { name: "打开 Web Assist" })).toBeVisible();
  await expect
    .poll(() =>
      extension.page.evaluate(() => ({
        enforced: (window as Window & { __trustedTypesEnforced?: boolean }).__trustedTypesEnforced,
        hasPageDefaultPolicy:
          (window as Window & { trustedTypes?: { defaultPolicy: unknown | null } }).trustedTypes
            ?.defaultPolicy != null,
      })),
    )
    .toEqual({ enforced: true, hasPageDefaultPolicy: false });
});
