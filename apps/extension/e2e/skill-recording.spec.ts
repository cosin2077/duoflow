import { expect, test } from "./fixtures/extension";

test("教我做一遍实机全流程：录制 -> 合成草稿 -> allowDraft 试跑验证（不越权发布）", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);

  // Set up an interactive page with an input and submit button.
  await extension.page.setContent(`<!doctype html>
  <html lang="zh-CN">
    <head><meta charset="utf-8" /><title>Teach Me Once Demo Page</title></head>
    <body style="font-family: system-ui, sans-serif; padding: 32px; background: #f8fafc;">
      <h1 style="margin-top:0">任务演示页</h1>
      <div style="display:flex; gap:8px; max-width:520px;">
        <input id="demo-input" placeholder="输入待办事项" style="flex:1; padding:10px 12px; border:1px solid #cbd5e1; border-radius:8px;" />
        <button id="demo-submit" type="button" style="padding:10px 16px; background:#5b4cf0; color:#fff; border:none; border-radius:8px; cursor:pointer;">添加任务</button>
      </div>
      <ul id="demo-list" style="margin-top:16px;"></ul>
      <script>
        document.getElementById("demo-submit").addEventListener("click", () => {
          const input = document.getElementById("demo-input");
          const li = document.createElement("li");
          li.textContent = input.value || "(empty)";
          document.getElementById("demo-list").appendChild(li);
          input.value = "";
        });
      </script>
    </body>
  </html>`);

  const observedPrompts: string[] = [];
  const observedToolObservations: string[] = [];

  providerServer.agentResponder = ({ prompt, messages }) => {
    const toolMessages = messages.filter((message) => message.role === "tool");
    const lastUserText = prompt;

    if (lastUserText.includes("已完成网页演示教学")) {
      if (!observedPrompts.includes("synthesis")) observedPrompts.push("synthesis");
      // Verify the synthesis prompt no longer tells the model to call search_tools for manage_skills.
      expect(lastUserText).not.toContain("若未直接暴露");

      const createCalls = toolMessages.filter((m) => String(m.content).includes("demo_add_todo"));
      if (createCalls.length === 0) {
        return {
          name: "manage_skills",
          args: {
            action: "create",
            scope: "site",
            site: new URL(extension.page.url()).hostname,
            skill: {
              name: "demo_add_todo",
              description: "在演示页输入框填写待办内容并点击添加任务",
              content:
                "## 步骤\n1. 聚焦 `#demo-input` 并输入 `{{taskText}}`\n2. 点击 `#demo-submit` 添加任务",
              steps: [
                {
                  action: "input",
                  instruction: "在输入框填写待办内容",
                  parameter: "taskText",
                  target: { role: "textbox", name: "输入待办事项" },
                },
                {
                  action: "click",
                  instruction: "点击添加任务按钮",
                  target: { role: "button", name: "添加任务" },
                },
              ],
              preconditions: ["位于 Teach Me Once Demo Page"],
              successCriteria: ["任务列表新增对应条目"],
              parameters: {
                type: "object",
                properties: {
                  taskText: { type: "string", description: "待办文本" },
                },
                required: ["taskText"],
                additionalProperties: false,
              },
            },
          },
        };
      }
      return {
        content:
          "已保存草稿技能 `demo_add_todo`（未发布）。\n\n- 目标：在演示页输入待办并提交\n- 参数：`taskText`\n你可以直接点击下方「试跑验证」先测试草稿效果。",
      };
    }

    if (lastUserText.includes("试跑技能「demo_add_todo」")) {
      if (!observedPrompts.includes("trial")) observedPrompts.push("trial");
      expect(lastUserText).toContain("allowDraft: true");
      expect(lastUserText).not.toContain("若未直接暴露");

      const guideResults = toolMessages.filter(
        (m) =>
          String(m.content).includes("demo_add_todo") && String(m.content).includes("taskText"),
      );
      if (guideResults.length === 0) {
        return {
          name: "run_skill_guide",
          args: {
            name: "demo_add_todo",
            scope: "site",
            site: new URL(extension.page.url()).hostname,
            allowDraft: true,
            parameters: { taskText: "实机试跑验证任务" },
          },
        };
      }
      observedToolObservations.push(String(guideResults[0]?.content ?? ""));
      return {
        content:
          "草稿试跑指南已成功拉取。已核对步骤与参数 `taskText=实机试跑验证任务`，确认在关键提交前向你确认。",
      };
    }

    return undefined;
  };

  // 1. Open Side Panel and start "教我做一遍"
  const side = await extension.openExtensionPage("sidepanel.html");
  await side.setViewportSize({ width: 420, height: 780 });
  const teachBtn = side.getByRole("button", { name: /开始演示教学|教我做一遍/ }).first();
  await expect(teachBtn).toBeVisible();
  await teachBtn.click();

  // 2. Verify in-page REC bar appears and stays cleanly inside viewport
  await extension.page.bringToFront();
  const barBox = await extension.page.waitForFunction(() => {
    const host = document.getElementById("webassist-skill-recording-bar");
    if (!host) return null;
    const rect = host.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      vw: window.innerWidth,
      vh: window.innerHeight,
    };
  });
  const rect = await barBox.jsonValue();
  expect(rect).toBeTruthy();
  expect(rect!.left).toBeGreaterThanOrEqual(0);
  expect(rect!.top).toBeGreaterThanOrEqual(0);
  expect(rect!.right).toBeLessThanOrEqual(rect!.vw);
  expect(rect!.bottom).toBeLessThanOrEqual(rect!.vh);

  // 3. Perform real user actions on the page
  await extension.page.locator("#demo-input").click();
  await extension.page.locator("#demo-input").fill("买牛奶和咖啡");
  await extension.page.locator("#demo-submit").click();
  await expect(extension.page.locator("#demo-list li")).toHaveText(["买牛奶和咖啡"]);

  // Wait briefly for step capture to reflect in REC bar, then screenshot
  await extension.page.waitForTimeout(400);
  await extension.page.screenshot({
    path: testInfo.outputPath("verify-teach-01-recording-bar.png"),
  });

  // 4. Stop recording via the in-page REC bar's Finish button
  await extension.page.evaluate(() => {
    const host = document.getElementById("webassist-skill-recording-bar");
    const root = host?.shadowRoot ?? host;
    const finishBtn =
      root?.querySelector<HTMLButtonElement>('[data-action="stop"]') ??
      Array.from(root?.querySelectorAll("button") ?? []).find((btn) =>
        /完成|停止|Finish|Stop/i.test(btn.textContent ?? ""),
      );
    if (!finishBtn) throw new Error("REC bar finish button not found");
    finishBtn.click();
  });

  // 5. Verify Side Panel receives synthesis blueprint, pops confirmation card, saves draft, and offers "试跑一下"
  await side.bringToFront();
  const confirmButton = side.getByRole("button", { name: "确认保存" });
  await expect(confirmButton).toBeVisible({ timeout: 20_000 });
  await confirmButton.click();

  const trialButton = side.getByRole("button", { name: "试跑一下" });
  await expect(trialButton).toBeVisible({ timeout: 20_000 });
  await side.screenshot({
    path: testInfo.outputPath("verify-teach-02-draft-card.png"),
  });

  // 6. Click "试跑一下" and verify allowDraft trial runs WITHOUT auto-publishing
  await trialButton.click();
  await expect(side.getByText(/草稿试跑指南已成功拉取/)).toBeVisible({ timeout: 20_000 });
  await side.screenshot({
    path: testInfo.outputPath("verify-teach-03-draft-trial.png"),
  });

  // 7. Verify skill is persisted cleanly and prompts ran in order
  const siteHost = new URL(extension.page.url()).hostname;
  const skills = await extension.rpc<{ raw: string }>("settings.skills.load", {
    scope: "site",
    site: siteHost,
  });
  const parsedSkills = JSON.parse(skills.raw) as Array<{ name: string; status: string }>;
  const demoSkill = parsedSkills.find((s) => s.name === "demo_add_todo");
  expect(demoSkill).toBeTruthy();
  expect(observedPrompts).toEqual(["synthesis", "trial"]);
  expect(observedToolObservations[0]).toContain("demo_add_todo");
});
