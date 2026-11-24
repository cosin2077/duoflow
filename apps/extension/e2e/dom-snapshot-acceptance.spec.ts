import { PRODUCT_NAME } from "@web-assist/brand";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { type ExtensionHarness, expect, test } from "./fixtures/extension";

const execFileAsync = promisify(execFile);
const guardScript = process.env.WA_E2E_SESSION_GUARD ?? "";
const resource = "wa-region-acceptance-isolated-runner";

async function reserve(extension: ExtensionHarness) {
  const session = process.env.WA_REGION_ACCEPTANCE_SESSION;
  if (!session || !guardScript) return async () => undefined;
  const binding = await extension.computerBinding();
  const common = ["--session", session];
  await execFileAsync("python3", [
    guardScript,
    "bind",
    resource,
    ...common,
    "--replace",
    "--backend",
    "playwright-dom-snapshot-e2e",
    "--browser-pid",
    String(binding.browserPid),
    "--profile",
    binding.profile,
    "--target-id",
    binding.targetId,
  ]);
  const check = () =>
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

function parseToolPayload(value: unknown): unknown {
  let current = value;
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current === "string") {
      try {
        current = JSON.parse(current) as unknown;
      } catch {
        return current;
      }
    }
    if (typeof current === "object" && current !== null && "payload" in current) {
      current = (current as { payload: unknown }).payload;
      continue;
    }
    return current;
  }
  return current;
}

test("keeps the Agent run across an indexed link click to a replacement document", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(90_000);
  const check = await reserve(extension);
  if (process.env.WA_REGION_ACCEPTANCE_SESSION)
    expect(process.env.WEB_ASSIST_E2E_EXTENSION_PATH).toMatch(/chrome-mv3-dev$/u);
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  const destination = `${providerServer.secondaryUrl}/next`;
  await extension.page.evaluate((href) => {
    const link = document.createElement("a");
    link.href = href;
    link.textContent = "Continue to destination";
    document.body.append(link);
  }, destination);

  const planningErrors: string[] = [];
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "CLICK_LINK_NAVIGATION") return undefined;
    const toolResults = messages.filter(({ role }) => role === "tool");
    if (toolResults.length === 0) return { name: "page_snapshot", args: {} };
    if (toolResults.length === 1) {
      const snapshot = parseToolPayload(toolResults[0]?.content) as
        | {
            revision?: number;
            nodes?: Array<{ index?: number; name?: string }>;
          }
        | undefined;
      const target = snapshot?.nodes?.find(({ name }) => name === "Continue to destination");
      if (!snapshot?.revision || !target?.index) {
        planningErrors.push("The current snapshot omitted the navigation link or revision");
        return { error: "Expected the navigation link in the current page snapshot" };
      }
      return {
        name: "click_element",
        args: { idx: target.index, revision: snapshot.revision },
      };
    }
    return { content: "链接导航后 Agent 已继续" };
  };

  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("CLICK_LINK_NAVIGATION");
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  await expect(extension.page).toHaveURL(destination);
  await check();
  await expect(extension.page.getByRole("heading", { name: "跨域导航后的页面" })).toBeVisible();
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await expect(extension.page.getByText("链接导航后 Agent 已继续")).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  expect(planningErrors).toEqual([]);
  expect(await extension.toolCalls("click_element")).toContainEqual(
    expect.objectContaining({ status: "committed" }),
  );
});
