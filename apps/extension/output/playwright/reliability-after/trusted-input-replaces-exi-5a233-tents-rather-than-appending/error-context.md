# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: trusted-input.spec.ts >> replaces existing input contents rather than appending
- Location: e2e/trusted-input.spec.ts:3:1

# Error details

```
Error: expect(received).toContainEqual(expected) // deep equality

Expected value: ObjectContaining {"status": "committed"}
Received array: [{"arguments": {"idx": 2, "text": "trusted input"}, "artifactIds": [], "capability": {"effect": "reversible-write", "executor": "content", "permissions": [], "replay": "reconcile", "risk": "medium", "scope": "page"}, "createdAt": 1791690147642, "definitionDigest": "3eb75f25d67f544b0d8683417071cf153f4cfad7c6136a1e96fd58807faae9f3", "id": "tool_596f73eb-7ea3-4a61-9807-b3842d89d152", "idempotencyKey": "provider-trusted-input", "name": "input_text", "runId": "run_a9185f51-693c-4da5-9b3e-411348430900", "status": "failed", "updatedAt": 1791690147731}]
```

# Page snapshot

```yaml
- main [ref=e2]:
  - heading "Trusted Input Fixture" [level=1] [ref=e3]
  - button "Trusted button" [ref=e4]
  - textbox "Trusted input" [ref=e5]: existing content
```

# Test source

```ts
  1   | import { expect, test } from "./fixtures/extension";
  2   | 
  3   | test("replaces existing input contents rather than appending", async ({
  4   |   extension,
  5   |   providerServer,
  6   | }, testInfo) => {
  7   |   await extension.configureProvider(providerServer.primaryUrl);
  8   |   await extension.page.goto(`${providerServer.primaryUrl}/trusted-input`);
  9   |   await extension.page.locator("#trusted-input").fill("existing content");
  10  |   await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  11  |   await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("TRUSTED_INPUT");
  12  |   await extension.page.getByRole("button", { name: "发送指令" }).click();
  13  |   await expect
  14  |     .poll(() => extension.toolCalls("input_text"))
  15  |     .toContainEqual(expect.objectContaining({ status: expect.stringMatching(/committed|failed/) }));
  16  |   await testInfo.attach("input-receipts", {
  17  |     body: JSON.stringify((await extension.messages()).map((m) => m.content)),
  18  |     contentType: "application/json",
  19  |   });
> 20  |   expect(await extension.toolCalls("input_text")).toContainEqual(
      |                                                   ^ Error: expect(received).toContainEqual(expected) // deep equality
  21  |     expect.objectContaining({ status: "committed" }),
  22  |   );
  23  |   await expect(extension.page.locator("#trusted-input")).toHaveValue("trusted input");
  24  | });
  25  | 
  26  | test("does not type into a password field when the page redirects focus after the planned input click", async ({
  27  |   extension,
  28  |   providerServer,
  29  | }) => {
  30  |   await extension.configureProvider(providerServer.primaryUrl);
  31  |   await extension.page.goto(`${providerServer.primaryUrl}/trusted-input`);
  32  |   await extension.page.evaluate(() => {
  33  |     const original = document.querySelector<HTMLInputElement>("#trusted-input");
  34  |     const redirected = document.createElement("input");
  35  |     redirected.id = "redirected-password";
  36  |     redirected.type = "password";
  37  |     document.body.append(redirected);
  38  |     original?.addEventListener("click", () => redirected.focus());
  39  |   });
  40  |   await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  41  |   await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("TRUSTED_INPUT");
  42  |   await extension.page.getByRole("button", { name: "发送指令" }).click();
  43  |   await expect
  44  |     .poll(() => extension.toolCalls("input_text"))
  45  |     .toContainEqual(expect.objectContaining({ status: "failed" }));
  46  |   await expect(extension.page.locator("#redirected-password")).toHaveValue("");
  47  |   await expect(extension.page.locator("#trusted-input")).toHaveValue("");
  48  | });
  49  | 
  50  | test("submits browser-trusted click, text, and key events through CDP", async ({
  51  |   extension,
  52  |   providerServer,
  53  | }) => {
  54  |   await extension.configureProvider(providerServer.primaryUrl);
  55  |   await extension.page.goto(`${providerServer.primaryUrl}/trusted-input`);
  56  |   await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  57  | 
  58  |   const execute = async (prompt: string) => {
  59  |     const before = (await extension.messages()).filter(
  60  |       ({ content }) => content === "可信输入已完成",
  61  |     ).length;
  62  |     await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill(prompt);
  63  |     await extension.page.getByRole("button", { name: "发送指令" }).click();
  64  |     await expect
  65  |       .poll(
  66  |         async () =>
  67  |           (await extension.messages()).filter(({ content }) => content === "可信输入已完成").length,
  68  |       )
  69  |       .toBeGreaterThan(before);
  70  |   };
  71  | 
  72  |   await execute("TRUSTED_CLICK");
  73  |   await execute("TRUSTED_INPUT");
  74  |   await execute("TRUSTED_KEY");
  75  | 
  76  |   await expect
  77  |     .poll(() =>
  78  |       extension.page.evaluate(
  79  |         () =>
  80  |           (window as Window & { __webAssistTrustedEvents?: unknown[] }).__webAssistTrustedEvents,
  81  |       ),
  82  |     )
  83  |     .toEqual(
  84  |       expect.arrayContaining([
  85  |         expect.objectContaining({ type: "click", isTrusted: true }),
  86  |         expect.objectContaining({ type: "input", isTrusted: true, value: "trusted input" }),
  87  |         expect.objectContaining({ type: "keydown", isTrusted: true, key: "Enter" }),
  88  |         expect.objectContaining({ type: "keyup", isTrusted: true, key: "Enter" }),
  89  |       ]),
  90  |     );
  91  | });
  92  | 
  93  | test("keeps trusted navigation and refuses covered targets", async ({
  94  |   extension,
  95  |   providerServer,
  96  | }) => {
  97  |   await extension.configureProvider(providerServer.primaryUrl);
  98  |   await extension.page.goto(`${providerServer.primaryUrl}/trusted-navigate`);
  99  |   await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  100 |   await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("TRUSTED_NAVIGATION");
  101 |   await extension.page.getByRole("button", { name: "发送指令" }).click();
  102 |   await expect
  103 |     .poll(() => extension.toolCalls("click_element"))
  104 |     .toContainEqual(expect.objectContaining({ status: "committed" }));
  105 |   await expect(extension.page).toHaveURL(`${providerServer.secondaryUrl}/next`);
  106 | 
  107 |   await extension.page.goto(`${providerServer.primaryUrl}/trusted-overlay`);
  108 |   await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  109 |   await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("TRUSTED_OVERLAY");
  110 |   await extension.page.getByRole("button", { name: "发送指令" }).click();
  111 |   await expect
  112 |     .poll(() => extension.toolCalls("click_element"))
  113 |     .toContainEqual(expect.objectContaining({ status: "failed" }));
  114 |   await expect(extension.page.locator("body")).not.toHaveAttribute("data-covered", "button");
  115 | });
  116 | 
```