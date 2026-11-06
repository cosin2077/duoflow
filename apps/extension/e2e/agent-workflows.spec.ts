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

async function openAgent(page: import("@playwright/test").Page): Promise<void> {
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
}

async function send(page: import("@playwright/test").Page, prompt: string): Promise<void> {
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
  await page.getByRole("button", { name: "发送指令" }).click();
}

interface ForkStorageSnapshot {
  conversations: Array<{ id: string; title: string; siteOrigin?: string }>;
  messages: Array<{ conversationId: string; [key: string]: unknown }>;
  entries: Array<{ workspaceId: string; path: string; currentFileRef: string }>;
  versions: Array<{
    workspaceId: string;
    fileRef: string;
    path: string;
    contentHash: string;
    bytes: number;
    chunks: Array<{ chunkIndex: number; bytes: number; hash: string }>;
  }>;
}

async function readForkStorage(extension: import("./fixtures/extension").ExtensionHarness) {
  const options = await extension.openExtensionPage("options.html");
  try {
    return await options.evaluate(async () => {
      const database = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
        const request = indexedDB.open("web-assist");
        request.onsuccess = () => resolveDatabase(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        const transaction = database.transaction(
          ["conversations", "messages", "fileSystemEntries", "fileSystemVersions"],
          "readonly",
        );
        const readAll = <T>(storeName: string) =>
          new Promise<T[]>((resolveRows, reject) => {
            const request = transaction.objectStore(storeName).getAll();
            request.onsuccess = () => resolveRows(request.result as T[]);
            request.onerror = () => reject(request.error);
          });
        const [conversations, messages, entries, versions] = await Promise.all([
          readAll<ForkStorageSnapshot["conversations"][number]>("conversations"),
          readAll<ForkStorageSnapshot["messages"][number]>("messages"),
          readAll<ForkStorageSnapshot["entries"][number]>("fileSystemEntries"),
          readAll<ForkStorageSnapshot["versions"][number]>("fileSystemVersions"),
        ]);
        return { conversations, messages, entries, versions };
      } finally {
        database.close();
      }
    });
  } finally {
    await options.close();
  }
}

test.beforeEach(async ({ extension, providerServer }) => {
  await extension.configureProvider(providerServer.primaryUrl);
});

test("executes a page tool through the real provider and injected UI", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await openAgent(extension.page);
  await send(extension.page, "READ_TITLE");

  const answer = extension.page.getByText("标题为 E2E Basic");
  await expect(answer).toBeVisible();
  await expect
    .poll(() =>
      answer.evaluate((element) => {
        const scroll = element.closest("[data-testid=message-scroll-boundary]");
        if (!scroll) return false;
        const messageBounds = element.getBoundingClientRect();
        const scrollBounds = scroll.getBoundingClientRect();
        return messageBounds.top >= scrollBounds.top && messageBounds.bottom <= scrollBounds.bottom;
      }),
    )
    .toBe(true);
  await expect(extension.page.locator(".wa-tool-result pre")).toBeHidden();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
});

test("forks a conversation with its referenced FileSystem file and reads the copied file", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await openAgent(extension.page);
  await send(extension.page, "FORK_FILE_CREATE");

  const createAnswer = extension.page.getByText("分支文件已写入");
  const approval = extension.page.getByRole("button", { name: "批准并继续" });
  await expect
    .poll(async () => (await createAnswer.isVisible()) || (await approval.isVisible()))
    .toBe(true);
  if (await approval.isVisible()) await approval.click();
  await expect(createAnswer).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");

  const sourceState = await readForkStorage(extension);
  const sourceEntry = sourceState.entries.find(({ path }) => path === "notes/fork.txt");
  expect(sourceEntry).toBeDefined();
  if (!sourceEntry) throw new Error("source FileSystem entry was not persisted");
  const sourceVersion = sourceState.versions.find(
    ({ workspaceId, fileRef }) =>
      workspaceId === sourceEntry.workspaceId && fileRef === sourceEntry.currentFileRef,
  );
  expect(sourceVersion).toBeDefined();
  if (!sourceVersion) throw new Error("source FileSystem version was not persisted");
  const parentConversationId = sourceEntry.workspaceId.split(":conversation:").at(-1);
  expect(parentConversationId).toBeTruthy();

  await createAnswer.hover();
  await extension.page.getByRole("button", { name: "从这条消息分叉" }).last().click();

  await expect.poll(async () => (await readForkStorage(extension)).conversations.length).toBe(2);
  const branchState = await readForkStorage(extension);
  const branch = branchState.conversations.find(
    ({ id, title }) => id !== parentConversationId && title.endsWith("· 分支"),
  );
  expect(branch).toBeDefined();
  if (!branch) throw new Error("branch conversation was not persisted");
  const branchEntry = branchState.entries.find(
    ({ workspaceId, path }) =>
      workspaceId.endsWith(`:conversation:${branch.id}`) && path === sourceEntry.path,
  );
  expect(branchEntry).toBeDefined();
  if (!branchEntry) throw new Error("branch FileSystem entry was not copied");
  expect(branchEntry.currentFileRef).not.toBe(sourceEntry.currentFileRef);

  const branchVersion = branchState.versions.find(
    ({ workspaceId, fileRef }) =>
      workspaceId === branchEntry.workspaceId && fileRef === branchEntry.currentFileRef,
  );
  expect(branchVersion).toMatchObject({
    path: sourceVersion.path,
    contentHash: sourceVersion.contentHash,
    bytes: sourceVersion.bytes,
    chunks: sourceVersion.chunks,
  });
  const branchMessages = branchState.messages.filter(
    ({ conversationId }) => conversationId === branch.id,
  );
  const serializedBranchMessages = JSON.stringify(branchMessages);
  expect(serializedBranchMessages).toContain(branchEntry.currentFileRef);
  expect(serializedBranchMessages).not.toContain(sourceEntry.currentFileRef);

  await send(extension.page, "FORK_FILE_READ");
  await expect(extension.page.getByText("分支文件读取完成")).toBeVisible();
  expect(providerServer.capturedFileSystemResults).toContainEqual(
    expect.stringContaining("分支复制内容"),
  );
  await expect.poll(() => extension.runStatuses()).toContain("completed");
});

test("sends bounded, accessible, redacted DOM snapshot state to the Provider", async ({
  extension,
  providerServer,
}) => {
  const check = await reserve(extension);
  if (process.env.WA_REGION_ACCEPTANCE_SESSION)
    expect(process.env.WEB_ASSIST_E2E_EXTENSION_PATH).toMatch(/chrome-mv3-dev$/u);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await check();
  await extension.page.evaluate(() => {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<input type="checkbox" aria-label="Remember browser" checked>
       <select aria-label="Plan"><option>Starter</option><option selected>Team</option></select>
       <input type="password" aria-label="Password" value="DOM_SECRET_VALUE">`,
    );
    const shadowHost = document.createElement("section");
    shadowHost.attachShadow({ mode: "open" }).innerHTML =
      '<button aria-label="Open shadow action">Shadow action</button>';
    document.body.append(shadowHost);
    document.body.insertAdjacentHTML(
      "beforeend",
      Array.from({ length: 260 }, (_, index) => `<button>Snapshot action ${index}</button>`).join(
        "",
      ),
    );
  });
  await openAgent(extension.page);
  await send(extension.page, "DOM_SNAPSHOT_STATE");
  await expect(extension.page.getByText("快照语义已采集")).toBeVisible();
  await check();

  const snapshots = providerServer.capturedPageSnapshots.map((content) => {
    const envelope =
      typeof content === "string"
        ? (JSON.parse(content) as { payload?: unknown })
        : (content as { payload?: unknown });
    return (
      typeof envelope.payload === "string" ? JSON.parse(envelope.payload) : envelope.payload
    ) as { truncated?: boolean; nodes?: Array<Record<string, unknown>> };
  });
  const nodes = snapshots.flatMap((snapshot) => snapshot.nodes ?? []);
  expect(nodes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "Remember browser", checked: true }),
      expect.objectContaining({
        name: "Plan",
        current: "Team",
        options: ["Starter", "Team"],
      }),
      expect.objectContaining({ name: "Open shadow action" }),
    ]),
  );
  expect(snapshots.some((snapshot) => snapshot.truncated)).toBe(true);
  expect(JSON.stringify(snapshots)).not.toContain("DOM_SECRET_VALUE");
});

test("continues streaming into the same Agent after its shadow host is reattached", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await openAgent(extension.page);
  await send(extension.page, "STREAM_REATTACH");
  await expect(extension.page.getByText("第一段")).toBeVisible();

  await extension.page.locator("[data-web-assist-root]").evaluate((host) => host.remove());

  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);
  await expect(extension.page.getByText("第一段第二段")).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
});

test("renders one tool result after reattaching the Agent during tool execution", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await openAgent(extension.page);
  await send(extension.page, "TOOL_REATTACH");
  await expect(extension.page.getByRole("status", { name: "Agent 活动" })).toContainText("wait");

  await extension.page.locator("[data-web-assist-root]").evaluate((host) => host.remove());

  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);
  await expect(extension.page.getByText("工具重挂完成")).toBeVisible();
  await expect(extension.page.locator(".wa-execution-trace-step")).toHaveCount(1);
  await expect(extension.page.locator('[aria-label="展开工具 wait 详情"]')).toHaveCount(1);
  await expect.poll(() => extension.runStatuses()).toContain("completed");
});

test("renders approved Markdown images without leaking the page referrer", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await openAgent(extension.page);
  await send(extension.page, "MARKDOWN_IMAGES");

  const images = extension.page.locator(".wa-markdown-image");
  await expect(images).toHaveCount(2);
  await expect(images.nth(0)).toHaveAttribute("src", `${providerServer.primaryUrl}/pixel.png`);
  await expect(images.nth(1)).toHaveAttribute("src", /^data:image\/png;base64,/u);
  for (const image of [images.nth(0), images.nth(1)]) {
    await expect(image).toHaveAttribute("loading", "lazy");
    await expect(image).toHaveAttribute("referrerpolicy", "no-referrer");
  }
  await expect(extension.page.getByRole("img", { name: "危险图" })).toHaveCount(0);
});

test("keeps the run across a cross-origin navigation", async ({ extension, providerServer }) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await openAgent(extension.page);
  await send(extension.page, "NAVIGATE_NEXT");

  await expect(extension.page).toHaveURL(`${providerServer.secondaryUrl}/next`);
  await openAgent(extension.page);
  await expect(extension.page.getByText("跨页面导航已完成")).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
});

test("keeps the run while returning through browser history", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.goto(`${providerServer.secondaryUrl}/next`);
  await openAgent(extension.page);
  await send(extension.page, "GO_BACK");

  await expect(extension.page).toHaveURL(`${providerServer.primaryUrl}/basic`);
  await openAgent(extension.page);
  await expect(extension.page.getByText("返回上一页已完成")).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
});

test("moves the run into an agent-created tab and continues there", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await openAgent(extension.page);
  await send(extension.page, "OPEN_TAB");
  await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
  const opened = extension.context.waitForEvent("page");
  await extension.page.getByRole("button", { name: "批准并继续" }).click();

  const newPage = await opened;
  await expect(newPage).toHaveURL(`${providerServer.secondaryUrl}/next`);
  await newPage.waitForLoadState("domcontentloaded");
  await expect(newPage.getByRole("heading", { name: "跨域导航后的页面" })).toBeVisible();
  await expect
    .poll(() => extension.backgroundTabTasks())
    .toContainEqual(
      expect.objectContaining({
        phase: "terminal",
        status: "completed",
        delivery: "finalized",
      }),
    );
  await expect
    .poll(() => extension.toolCalls("open_tab"))
    .toContainEqual(expect.objectContaining({ status: "committed" }));
  await expect.poll(() => providerServer.requestCount("OPEN_TAB_CHILD")).toBeGreaterThan(0);
  await expect
    .poll(() => extension.messages())
    .toContainEqual(
      expect.objectContaining({
        kind: "background-tab-outcome",
        content: expect.stringContaining("新标签页子任务已完成"),
      }),
    );
  await expect.poll(() => newPage.isClosed()).toBe(true);
  await expect(extension.page.getByText("新标签页任务已完成")).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
});

test("keeps conversation action menus operable after reopening the workbench", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await openAgent(extension.page);
  await send(extension.page, "READ_TITLE");
  await expect(extension.page.getByText("标题为 E2E Basic")).toBeVisible();
  for (let attempt = 0; attempt < 2; attempt++) {
    await extension.page.getByRole("button", { name: "工作台", exact: true }).click();
    const trigger = extension.page.getByRole("button", { name: /^会话操作：/u }).first();
    await trigger.click();
    const menu = extension.page.getByRole("menu").last();
    const rename = menu.getByRole("menuitem", { name: /^重命名 /u });
    const firstAction = menu.locator('button[role="menuitem"]:not(:disabled)').first();
    await expect(firstAction).toBeFocused();
    await firstAction.press("Escape");
    await expect(trigger).toBeFocused();
    await trigger.click();
    await rename.click();
    const editor = extension.page.getByRole("textbox", { name: "重命名会话" });
    await editor.fill(`菜单验收 ${attempt}`);
    await extension.page.getByRole("button", { name: "保存会话名称" }).click();
    await expect(
      extension.page.getByRole("menuitem", { name: `切换到 菜单验收 ${attempt}` }),
    ).toBeVisible();
    await extension.page.getByRole("button", { name: "关闭工作台" }).click();
  }
});
