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
Received array: [{"arguments": {"idx": 2, "text": "trusted input"}, "artifactIds": [], "capability": {"effect": "reversible-write", "executor": "content", "permissions": [], "replay": "reconcile", "risk": "medium", "scope": "page"}, "createdAt": 1791689881099, "definitionDigest": "3eb75f25d67f544b0d8683417071cf153f4cfad7c6136a1e96fd58807faae9f3", "id": "tool_00913033-192f-4006-93ca-845acd16cd34", "idempotencyKey": "provider-trusted-input", "name": "input_text", "runId": "run_be1af6ae-6b0b-40a7-ab5a-59bdb579dcf0", "status": "failed", "updatedAt": 1791689881135}]

Call Log:
- Timeout 12000ms exceeded while waiting on the predicate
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
  6   | }) => {
  7   |   await extension.configureProvider(providerServer.primaryUrl);
  8   |   await extension.page.goto(`${providerServer.primaryUrl}/trusted-input`);
  9   |   await extension.page.locator("#trusted-input").fill("existing content");
  10  |   await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  11  |   await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("TRUSTED_INPUT");
  12  |   await extension.page.getByRole("button", { name: "发送指令" }).click();
  13  |   await expect
  14  |     .poll(() => extension.toolCalls("input_text"))
> 15  |     .toContainEqual(expect.objectContaining({ status: "committed" }));
      |      ^ Error: expect(received).toContainEqual(expected) // deep equality
  16  |   await expect(extension.page.locator("#trusted-input")).toHaveValue("trusted input");
  17  | });
  18  | 
  19  | test("does not type into a password field when the page redirects focus after the planned input click", async ({
  20  |   extension,
  21  |   providerServer,
  22  | }) => {
  23  |   await extension.configureProvider(providerServer.primaryUrl);
  24  |   await extension.page.goto(`${providerServer.primaryUrl}/trusted-input`);
  25  |   await extension.page.evaluate(() => {
  26  |     const original = document.querySelector<HTMLInputElement>("#trusted-input");
  27  |     const redirected = document.createElement("input");
  28  |     redirected.id = "redirected-password";
  29  |     redirected.type = "password";
  30  |     document.body.append(redirected);
  31  |     original?.addEventListener("click", () => redirected.focus());
  32  |   });
  33  |   await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  34  |   await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("TRUSTED_INPUT");
  35  |   await extension.page.getByRole("button", { name: "发送指令" }).click();
  36  |   await expect
  37  |     .poll(() => extension.toolCalls("input_text"))
  38  |     .toContainEqual(expect.objectContaining({ status: "failed" }));
  39  |   await expect(extension.page.locator("#redirected-password")).toHaveValue("");
  40  |   await expect(extension.page.locator("#trusted-input")).toHaveValue("");
  41  | });
  42  | 
  43  | test("submits browser-trusted click, text, and key events through CDP", async ({
  44  |   extension,
  45  |   providerServer,
  46  | }) => {
  47  |   await extension.configureProvider(providerServer.primaryUrl);
  48  |   await extension.page.goto(`${providerServer.primaryUrl}/trusted-input`);
  49  |   await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  50  | 
  51  |   const execute = async (prompt: string) => {
  52  |     const before = (await extension.messages()).filter(
  53  |       ({ content }) => content === "可信输入已完成",
  54  |     ).length;
  55  |     await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill(prompt);
  56  |     await extension.page.getByRole("button", { name: "发送指令" }).click();
  57  |     await expect
  58  |       .poll(
  59  |         async () =>
  60  |           (await extension.messages()).filter(({ content }) => content === "可信输入已完成").length,
  61  |       )
  62  |       .toBeGreaterThan(before);
  63  |   };
  64  | 
  65  |   await execute("TRUSTED_CLICK");
  66  |   await execute("TRUSTED_INPUT");
  67  |   await execute("TRUSTED_KEY");
  68  | 
  69  |   await expect
  70  |     .poll(() =>
  71  |       extension.page.evaluate(
  72  |         () =>
  73  |           (window as Window & { __webAssistTrustedEvents?: unknown[] }).__webAssistTrustedEvents,
  74  |       ),
  75  |     )
  76  |     .toEqual(
  77  |       expect.arrayContaining([
  78  |         expect.objectContaining({ type: "click", isTrusted: true }),
  79  |         expect.objectContaining({ type: "input", isTrusted: true, value: "trusted input" }),
  80  |         expect.objectContaining({ type: "keydown", isTrusted: true, key: "Enter" }),
  81  |         expect.objectContaining({ type: "keyup", isTrusted: true, key: "Enter" }),
  82  |       ]),
  83  |     );
  84  | });
  85  | 
  86  | test("keeps trusted navigation and refuses covered targets", async ({
  87  |   extension,
  88  |   providerServer,
  89  | }) => {
  90  |   await extension.configureProvider(providerServer.primaryUrl);
  91  |   await extension.page.goto(`${providerServer.primaryUrl}/trusted-navigate`);
  92  |   await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  93  |   await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("TRUSTED_NAVIGATION");
  94  |   await extension.page.getByRole("button", { name: "发送指令" }).click();
  95  |   await expect
  96  |     .poll(() => extension.toolCalls("click_element"))
  97  |     .toContainEqual(expect.objectContaining({ status: "committed" }));
  98  |   await expect(extension.page).toHaveURL(`${providerServer.secondaryUrl}/next`);
  99  | 
  100 |   await extension.page.goto(`${providerServer.primaryUrl}/trusted-overlay`);
  101 |   await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  102 |   await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("TRUSTED_OVERLAY");
  103 |   await extension.page.getByRole("button", { name: "发送指令" }).click();
  104 |   await expect
  105 |     .poll(() => extension.toolCalls("click_element"))
  106 |     .toContainEqual(expect.objectContaining({ status: "failed" }));
  107 |   await expect(extension.page.locator("body")).not.toHaveAttribute("data-covered", "button");
  108 | });
  109 | 
```