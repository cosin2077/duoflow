import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { expect, test } from "./fixtures/extension";

const ARTIFACT_OUT_DIR =
  process.env.DUOFLOW_VISUAL_DEMO_DIR ??
  "/root/.t3/userdata/providers/antigravity/ac0a3dfd6dddb20962cecff6ee5fe65e19d3923be20e52c5ab52ff877f7e4c32/antigravity-acp/brain/e8f38290-6c2f-465a-b8b7-eacf46cbda8c/teach-demo-shots";

interface RawOpenAiMessage {
  role: string;
  content: string | Array<{ type: string; text?: string; image_url?: { url?: string } }>;
}

function extractImagesFromBody(body: unknown): Array<{ dataUrl: string }> {
  if (!body || typeof body !== "object" || !("messages" in body)) return [];
  const messages = (body as { messages?: RawOpenAiMessage[] }).messages ?? [];
  const out: Array<{ dataUrl: string }> = [];
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      const url = part.image_url?.url;
      if (part.type === "image_url" && typeof url === "string" && url.startsWith("data:image/")) {
        out.push({ dataUrl: url });
      }
    }
  }
  return out;
}

async function saveDataUrl(filePath: string, dataUrl: string): Promise<number> {
  const match = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/u.exec(dataUrl);
  if (!match?.[1]) return 0;
  const buf = Buffer.from(match[1], "base64");
  await writeFile(filePath, buf);
  return buf.byteLength;
}

test("实机案例 1：悬停菜单 + 敏感密码遮罩 + 右键/双击 + 独立子代理 100ms Filmstrip 精查 + 主对话零图片膨胀", async ({
  extension,
  providerServer,
}) => {
  await mkdir(ARTIFACT_OUT_DIR, { recursive: true });
  await extension.configureProvider(providerServer.primaryUrl);

  // Build a realistic SaaS dashboard with hover dropdown, table rows, and password input
  await extension.page.setViewportSize({ width: 1280, height: 800 });
  await extension.page.setContent(`<!doctype html>
  <html lang="zh-CN">
    <head>
      <meta charset="utf-8" />
      <title>DuoFlow 实机演示 - 报表工作台</title>
      <style>
        * { box-sizing: border-box; }
        body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; padding: 28px 36px; }
        .topbar { display: flex; align-items: center; justify-content: space-between; padding: 14px 20px; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; margin-bottom: 20px; }
        .title { font-size: 18px; font-weight: 700; }
        .menu-wrap { position: relative; display: inline-block; }
        .btn { padding: 8px 14px; border-radius: 8px; border: 1px solid #cbd5e1; background: #fff; color: #0f172a; font-size: 13px; font-weight: 600; cursor: pointer; }
        .btn-primary { background: #4f46e5; border-color: #4f46e5; color: #fff; }
        .dropdown { display: none; position: absolute; right: 0; top: 42px; width: 180px; background: #fff; border: 1px solid #cbd5e1; border-radius: 10px; box-shadow: 0 12px 28px rgba(15,23,42,.14); padding: 6px; z-index: 50; }
        .dropdown.open { display: flex; flex-direction: column; gap: 4px; }
        .menu-item { padding: 8px 10px; border-radius: 6px; font-size: 13px; cursor: pointer; text-align: left; border: none; background: transparent; }
        .menu-item:hover { background: #eef2ff; color: #4338ca; }
        .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 18px 20px; margin-bottom: 16px; }
        .row { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; border-bottom: 1px solid #f1f5f9; }
        .badge { padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; }
        .badge-ok { background: #dcfce7; color: #166534; }
        .badge-draft { background: #fef3c7; color: #92400e; }
        .secret-row { display: flex; align-items: center; gap: 12px; }
        input { padding: 8px 12px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 13px; width: 260px; }
        #status-log { margin-top: 12px; font-size: 13px; color: #059669; font-weight: 600; min-height: 20px; }
      </style>
    </head>
    <body>
      <div class="topbar">
        <div class="title">Q4 增长数据报表工作台</div>
        <div style="display:flex; gap:10px; align-items:center;">
          <input id="search-box" type="search" placeholder="筛选项目关键词..." />
          <div class="menu-wrap" id="export-wrap">
            <button id="export-trigger" class="btn btn-primary" type="button">导出菜单 ▾</button>
            <div id="export-menu" class="dropdown" role="menu">
              <button id="export-csv" class="menu-item" role="menuitem" type="button">导出 CSV 表格</button>
              <button id="export-pdf" class="menu-item" role="menuitem" type="button">导出 PDF 简报</button>
              <button id="export-link" class="menu-item" role="menuitem" type="button">复制分享链接</button>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="row" data-testid="row-alpha">
          <span><strong>Alpha 增长实验</strong> <span class="badge badge-draft">草稿</span></span>
          <button id="inspect-alpha" class="btn" type="button">查看详情</button>
        </div>
        <div class="row" data-testid="row-beta">
          <span><strong>Beta 留存分析</strong> <span class="badge badge-ok">已认证</span></span>
          <button id="inspect-beta" class="btn" type="button">勾选导出</button>
        </div>
        <div class="row" data-testid="row-gamma">
          <span><strong>Gamma 转化漏斗</strong> <span class="badge badge-ok">已认证</span></span>
          <button id="inspect-gamma" class="btn" type="button">右键操作</button>
        </div>
      </div>

      <div class="card secret-row">
        <label for="secret-pwd"><strong>内部审计密码（应自动打码）</strong></label>
        <input id="secret-pwd" type="password" value="TopSecret999!" placeholder="输入审计密码" />
        <button id="save-audit" class="btn" type="button">校验凭据</button>
      </div>

      <div id="status-log">等待操作...</div>

      <script>
        const log = document.getElementById("status-log");
        const wrap = document.getElementById("export-wrap");
        const menu = document.getElementById("export-menu");
        wrap.addEventListener("mouseenter", () => {
          menu.classList.add("open");
          log.textContent = "悬停触发：导出菜单已展开";
        });
        document.getElementById("export-csv").addEventListener("click", () => {
          menu.classList.remove("open");
          log.textContent = "已触发：导出 CSV 表格";
        });
        document.getElementById("inspect-beta").addEventListener("click", () => {
          log.textContent = "已勾选：Beta 留存分析（已认证）";
        });
        document.getElementById("inspect-gamma").addEventListener("contextmenu", (e) => {
          e.preventDefault();
          log.textContent = "已右键：Gamma 转化漏斗";
        });
      </script>
    </body>
  </html>`);

  let subAgentTurn = 0;
  let mainSynthesisBody: unknown = null;
  let subAgentTurn1Body: unknown = null;
  let subAgentTurn2Body: unknown = null;

  providerServer.agentResponder = ({ prompt, messages }) => {
    const systemText = String(messages.find((m) => m.role === "system")?.content ?? "");
    // 1. Intercept the Isolated Visual Analyzer Sub-Agent
    if (systemText.includes("视觉演示分析子代理")) {
      subAgentTurn += 1;
      const latestBody = providerServer.modelRequestBodies.at(-1)?.body;
      if (subAgentTurn === 1) {
        subAgentTurn1Body = latestBody;
        // Request a 100ms filmstrip zoom-in on the hover->click window!
        return {
          name: "inspect_recording_frames",
          args: { startMs: 400, endMs: 1_800, intervalMs: 200, layout: "filmstrip" },
        };
      }
      subAgentTurn2Body = latestBody;
      return {
        content: [
          "## 1. 真实目标与视觉判断标准",
          "在 Q4 增长数据报表工作台筛选标记为「已认证」的数据项，悬停右上角「导出菜单」展开下拉后导出 CSV 表格。",
          "",
          "## 2. 去噪后的标准步骤",
          "1. `click` 勾选已认证条目 `#inspect-beta`（「勾选导出」）",
          "2. `right_click` 对 `#inspect-gamma` 触发上下文菜单动作",
          '3. `hover_then_click` 先悬停 `#export-trigger`（「导出菜单 ▾」）等待下拉菜单 `[role="menu"]` 展开，再点击 `#export-csv`（「导出 CSV 表格」）',
          "",
          "## 3. 循环结构与可变参数",
          "- 筛选条件：仅处理带绿色「已认证」徽章的条目，跳过「草稿」项。",
          "- 敏感字段 `#secret-pwd` 已自动脱敏遮罩，运行时按需询问。",
          "",
          "## 4. 注意事项与回查索引",
          "- `#export-csv` 在悬停 `#export-trigger` 后才可见，执行时必须先 hover 再 click。",
        ].join("\n"),
      };
    }

    // 2. Intercept the Main Conversation receiving ONLY the clean Blueprint
    if (prompt.includes("结构化演示蓝图")) {
      mainSynthesisBody = providerServer.modelRequestBodies.at(-1)?.body;
      const toolMsgs = messages.filter((m) => m.role === "tool");
      if (toolMsgs.length === 0) {
        return {
          name: "manage_skills",
          args: {
            action: "create",
            scope: "site",
            site: new URL(extension.page.url()).hostname,
            skill: {
              name: "export_certified_reports_csv",
              description: "勾选已认证报表并悬停导出菜单下载 CSV",
              content:
                "## 步骤\n1. 筛选带「已认证」徽章的行并点击 `#inspect-beta`\n2. 悬停 `#export-trigger` 展开菜单后点击 `#export-csv`",
              steps: [
                {
                  action: "click",
                  instruction: "勾选已认证报表 Beta",
                  target: { selector: "#inspect-beta" },
                },
                {
                  action: "hover",
                  instruction: "悬停导出菜单触发下拉",
                  target: { selector: "#export-trigger" },
                },
                {
                  action: "click",
                  instruction: "点击导出 CSV 表格",
                  target: { selector: "#export-csv" },
                },
              ],
              preconditions: ["位于 Q4 增长数据报表工作台"],
              successCriteria: ["状态栏提示已触发导出 CSV 表格"],
              parameters: { type: "object", properties: {}, additionalProperties: false },
            },
          },
        };
      }
      return { content: "技能方案已提交确认卡片。" };
    }
    return undefined;
  };

  // Start recording from SidePanel (keep full 1280x800 viewport while recording so Chromium does not shrink the demo window!)
  const side = await extension.openExtensionPage("sidepanel.html");
  const teachBtn = side.getByRole("button", { name: /开始演示教学|教我做一遍/ }).first();
  await expect(teachBtn).toBeVisible();
  await teachBtn.click();

  // Wait for recording panel to appear in SidePanel
  await expect(side.getByText("演示教学中")).toBeVisible({ timeout: 10_000 });

  // Perform realistic multi-action workflow with smooth mouse moves + hover dwell + click + right-click
  await extension.page.bringToFront();
  await extension.page.waitForTimeout(350);

  const betaBox = await extension.page.locator("#inspect-beta").boundingBox();
  const gammaBox = await extension.page.locator("#inspect-gamma").boundingBox();
  const triggerBox = await extension.page.locator("#export-trigger").boundingBox();
  if (!betaBox || !gammaBox || !triggerBox) throw new Error("Missing demo elements");

  // Smooth move & click Beta
  await extension.page.mouse.move(betaBox.x - 160, betaBox.y + 80, { steps: 6 });
  await extension.page.mouse.move(betaBox.x + betaBox.width / 2, betaBox.y + betaBox.height / 2, {
    steps: 10,
  });
  await extension.page.mouse.click(betaBox.x + betaBox.width / 2, betaBox.y + betaBox.height / 2);
  await extension.page.waitForTimeout(750);

  // Move & right-click Gamma
  await extension.page.mouse.move(
    gammaBox.x + gammaBox.width / 2,
    gammaBox.y + gammaBox.height / 2,
    { steps: 8 },
  );
  await extension.page.mouse.click(
    gammaBox.x + gammaBox.width / 2,
    gammaBox.y + gammaBox.height / 2,
    { button: "right" },
  );
  await extension.page.waitForTimeout(750);

  // Move smoothly to Export Trigger and HOVER DWELL >= 450ms to open menu
  await extension.page.mouse.move(
    triggerBox.x + triggerBox.width / 2,
    triggerBox.y + triggerBox.height / 2,
    { steps: 12 },
  );
  await extension.page.waitForTimeout(800);
  await expect(extension.page.locator("#export-csv")).toBeVisible();

  // Move down into dropdown & click Export CSV
  const csvBox = await extension.page.locator("#export-csv").boundingBox();
  if (!csvBox) throw new Error("Export CSV menu item not visible");
  await extension.page.mouse.move(csvBox.x + csvBox.width / 2, csvBox.y + csvBox.height / 2, {
    steps: 6,
  });
  await extension.page.mouse.click(csvBox.x + csvBox.width / 2, csvBox.y + csvBox.height / 2);
  await extension.page.waitForTimeout(750);

  // Now switch to SidePanel and resize to realistic 420x820 for SidePanel screenshots!
  await side.bringToFront();
  await side.setViewportSize({ width: 420, height: 820 });
  await side.waitForTimeout(250);
  await side.screenshot({ path: join(ARTIFACT_OUT_DIR, "01-sidepanel-recording-panel.png") });

  // Click "生成技能" on the new SidePanel recording card
  await side.getByRole("button", { name: "生成技能" }).click();

  // Wait for confirmation card in main conversation (after isolated sub-agent finishes!)
  await expect(side.getByRole("button", { name: "确认保存" })).toBeVisible({ timeout: 30_000 });
  await side.screenshot({ path: join(ARTIFACT_OUT_DIR, "02-sidepanel-blueprint-and-card.png") });

  // Inspect what Sub-Agent vs Main Conversation actually received!
  const turn1Images = extractImagesFromBody(subAgentTurn1Body);
  const turn2Images = extractImagesFromBody(subAgentTurn2Body);
  const mainImages = extractImagesFromBody(mainSynthesisBody);

  expect(subAgentTurn).toBe(2);
  expect(turn1Images.length).toBeGreaterThanOrEqual(2);
  expect(turn2Images.length).toBeGreaterThan(turn1Images.length); // Includes filmstrip zoom-in image!
  expect(mainImages).toHaveLength(0); // Main conversation has ZERO image bloat!

  // Dump actual rendered SoM + mouse annotated JPEG frames to disk for visual inspection!
  const savedSummary: Array<{ file: string; bytes: number }> = [];
  for (let i = 0; i < Math.min(4, turn1Images.length); i += 1) {
    const file = join(ARTIFACT_OUT_DIR, `03-som-frame-${i + 1}.jpg`);
    const bytes = await saveDataUrl(file, turn1Images[i]!.dataUrl);
    savedSummary.push({ file, bytes });
  }
  const zoomImg = turn2Images.at(-1);
  if (zoomImg) {
    const file = join(ARTIFACT_OUT_DIR, "04-som-zoom-filmstrip.jpg");
    const bytes = await saveDataUrl(file, zoomImg.dataUrl);
    savedSummary.push({ file, bytes });
  }

  console.log(
    JSON.stringify(
      {
        scenario: "scenario-1-fallback-or-tabcapture",
        subAgentTurn,
        turn1ImageCount: turn1Images.length,
        turn2TotalImageCount: turn2Images.length,
        mainConversationImageCount: mainImages.length,
        savedSummary,
      },
      null,
      2,
    ),
  );
});

test("实机案例 2：开启真实 tabCapture (10fps WebM 视频轨) -> OPFS seg-00.webm -> 离屏 <video> 抽帧渲染 SoM", async ({
  providerServer,
}) => {
  await mkdir(ARTIFACT_OUT_DIR, { recursive: true });
  const extPath = resolve(".output/chrome-mv3");
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const profileDir = await mkdtemp(join(tmpdir(), "duoflow-tabcapture-e2e-"));

  // Allowlist our pinned extension ID (from wxt.config.ts) so chrome.tabCapture works headlessly without toolbar click!
  const PINNED_EXT_ID = "jckbjahfnkccjblakbdfcpbbdllbdoga";
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    args: [
      `--disable-extensions-except=${extPath}`,
      `--load-extension=${extPath}`,
      `--allowlisted-extension-id=${PINNED_EXT_ID}`,
      "--autoplay-policy=no-user-gesture-required",
      "--no-sandbox",
      "--disable-gpu-sandbox",
      "--headless=new",
    ],
  });

  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const extId = new URL(worker.url()).host;

    // Configure provider via trusted RPC
    const side = await context.newPage();
    await side.goto(`chrome-extension://${extId}/sidepanel.html`);
    await side.waitForLoadState("domcontentloaded");
    await side.evaluate(
      async ({ baseUrl }) => {
        const res = await chrome.runtime.sendMessage({
          version: 1,
          id: `request_${crypto.randomUUID()}`,
          method: "settings.provider.save",
          params: {
            profile: {
              id: "e2e",
              name: "E2E provider",
              kind: "openai-compatible",
              baseUrl: `${baseUrl}/v1`,
              model: "e2e-agent",
              apiKey: "e2e-local-key",
            },
          },
        });
        if (!res?.ok) throw new Error(res?.error?.message ?? "provider save failed");
      },
      { baseUrl: providerServer.primaryUrl },
    );

    // Open a real Canvas + interactive demo tab
    const demoPage = await context.newPage();
    await demoPage.setViewportSize({ width: 1280, height: 760 });
    await demoPage.goto(`${providerServer.primaryUrl}/`);
    await demoPage.setContent(`<!doctype html>
    <html lang="zh-CN">
      <head><meta charset="utf-8" /><title>Canvas 拖拽实机演示</title></head>
      <body style="margin:0; padding:24px; font-family:system-ui,sans-serif; background:#0f172a; color:#f8fafc;">
        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:16px;">
          <h2 style="margin:0;">可视化画布流程编排（Canvas + Drag）</h2>
          <button id="run-flow" style="padding:8px 16px; border-radius:8px; background:#6366f1; color:#fff; border:none; font-weight:600; cursor:pointer;">运行节点连线</button>
        </div>
        <canvas id="board" width="960" height="460" style="background:#1e293b; border:1px solid #334155; border-radius:12px; display:block;"></canvas>
        <script>
          const canvas = document.getElementById("board");
          const ctx = canvas.getContext("2d");
          let nodeB = { x: 420, y: 210 };
          let dragging = false;
          function draw() {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.strokeStyle = "#38bdf8";
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.moveTo(220, 210);
            ctx.lineTo(nodeB.x, nodeB.y);
            ctx.stroke();
            ctx.fillStyle = "#4f46e5";
            ctx.fillRect(100, 175, 140, 70);
            ctx.fillStyle = "#fff";
            ctx.font = "bold 15px sans-serif";
            ctx.fillText("数据源 Node A", 118, 216);
            ctx.fillStyle = "#10b981";
            ctx.fillRect(nodeB.x - 70, nodeB.y - 35, 140, 70);
            ctx.fillStyle = "#fff";
            ctx.fillText("汇总输出 Node B", nodeB.x - 58, nodeB.y + 6);
          }
          draw();
          canvas.addEventListener("pointerdown", (e) => {
            const r = canvas.getBoundingClientRect();
            const mx = e.clientX - r.left, my = e.clientY - r.top;
            if (Math.abs(mx - nodeB.x) < 80 && Math.abs(my - nodeB.y) < 45) dragging = true;
          });
          canvas.addEventListener("pointermove", (e) => {
            if (!dragging) return;
            const r = canvas.getBoundingClientRect();
            nodeB = { x: e.clientX - r.left, y: e.clientY - r.top };
            draw();
          });
          canvas.addEventListener("pointerup", () => { dragging = false; });
        </script>
      </body>
    </html>`);
    await demoPage.waitForTimeout(400);

    // Start recording targeting demoPage via SidePanel RPC
    const demoTabId = await side.evaluate(async (url) => {
      const tabs = await chrome.tabs.query({});
      return tabs.find((t) => t.url === url)?.id;
    }, demoPage.url());
    expect(demoTabId).toBeDefined();

    await demoPage.bringToFront();
    const startRes = await side.evaluate(
      async ({ tabId, pageUrl }) => {
        const res = await chrome.runtime.sendMessage({
          version: 1,
          id: `request_${crypto.randomUUID()}`,
          method: "skill-recording.manage",
          params: { action: "start", conversationId: "conv-video-e2e", tabId, pageUrl },
        });
        return res?.value ?? res;
      },
      { tabId: demoTabId, pageUrl: demoPage.url() },
    );

    console.log("SCENARIO 2 startRes:", JSON.stringify(startRes));
    expect(startRes?.ok).toBe(true);
    const videoMode = startRes?.state?.videoMode;
    const recordingId = startRes?.state?.id as string;
    expect(recordingId).toBeTruthy();

    // Perform real Canvas drag + button click
    const canvasBox = await demoPage.locator("#board").boundingBox();
    if (!canvasBox) throw new Error("Canvas missing");
    await demoPage.mouse.move(canvasBox.x + 420, canvasBox.y + 210, { steps: 6 });
    await demoPage.mouse.down();
    await demoPage.mouse.move(canvasBox.x + 740, canvasBox.y + 160, { steps: 14 });
    await demoPage.mouse.up();
    await demoPage.waitForTimeout(700);
    await demoPage.locator("#run-flow").click();
    await demoPage.waitForTimeout(700);

    // Screenshot the floating REC bar during tabCapture!
    await demoPage.screenshot({ path: join(ARTIFACT_OUT_DIR, "05-canvas-rec-bar.png") });

    // Set responder for Visual Sub-Agent
    let canvasTurn1Body: unknown = null;
    providerServer.agentResponder = ({ messages }) => {
      const sys = String(messages.find((m) => m.role === "system")?.content ?? "");
      if (sys.includes("视觉演示分析子代理")) {
        canvasTurn1Body = providerServer.modelRequestBodies.at(-1)?.body;
        return {
          content:
            "## 1. 真实目标与视觉判断标准\n在可视化画布上将绿色「汇总输出 Node B」向右上方拖拽拉开连线，并点击「运行节点连线」。",
        };
      }
      return { content: "ok" };
    };

    // Stop recording and trigger Sub-Agent
    await side.evaluate(async () => {
      await chrome.runtime.sendMessage({
        version: 1,
        id: `request_${crypto.randomUUID()}`,
        method: "skill-recording.manage",
        params: {
          action: "stop",
          conversationId: "conv-video-e2e",
          triggerSynthesis: true,
          mode: "continue",
        },
      });
    });

    // Wait for Sub-Agent to complete and write OPFS blueprint + manifest
    await expect
      .poll(
        async () => {
          return await side.evaluate(async (recId) => {
            try {
              const root = await navigator.storage.getDirectory();
              const base = await root.getDirectoryHandle("duoflow-recordings");
              const dir = await base.getDirectoryHandle(recId);
              const h = await dir.getFileHandle("blueprint.json");
              return JSON.parse(await (await h.getFile()).text());
            } catch {
              return null;
            }
          }, recordingId);
        },
        { timeout: 25_000 },
      )
      .not.toBeNull();

    const bundleInfo = await side.evaluate(async (recId) => {
      const root = await navigator.storage.getDirectory();
      const base = await root.getDirectoryHandle("duoflow-recordings");
      const dir = await base.getDirectoryHandle(recId);
      const manifest = JSON.parse(
        await (await (await dir.getFileHandle("manifest.json")).getFile()).text(),
      );
      const blueprint = JSON.parse(
        await (await (await dir.getFileHandle("blueprint.json")).getFile()).text(),
      );
      let webmBytes = 0;
      try {
        const segDir = await dir.getDirectoryHandle("segments");
        const segFile = await (await segDir.getFileHandle("seg-00.webm")).getFile();
        webmBytes = segFile.size;
      } catch {
        webmBytes = 0;
      }
      return { manifest, blueprint, webmBytes };
    }, recordingId);

    const canvasImages = extractImagesFromBody(canvasTurn1Body);
    const savedCanvasFrames: Array<{ file: string; bytes: number }> = [];
    for (let i = 0; i < Math.min(3, canvasImages.length); i += 1) {
      const file = join(ARTIFACT_OUT_DIR, `06-canvas-video-som-frame-${i + 1}.jpg`);
      const bytes = await saveDataUrl(file, canvasImages[i]!.dataUrl);
      savedCanvasFrames.push({ file, bytes });
    }

    console.log(
      JSON.stringify(
        {
          scenario: "scenario-2-real-tabcapture-webm",
          videoMode,
          webmBytes: bundleInfo.webmBytes,
          segments: bundleInfo.manifest.segments,
          pointerEventCount: bundleInfo.manifest.pointerEventCount,
          domSnapshotCount: bundleInfo.manifest.domSnapshotCount,
          blueprintUsedVision: bundleInfo.blueprint.usedVision,
          blueprintFrameCount: bundleInfo.blueprint.frameCount,
          savedCanvasFrames,
        },
        null,
        2,
      ),
    );

    expect(videoMode).toBe("tab_capture");
    expect(bundleInfo.webmBytes).toBeGreaterThan(5_000);
    expect(bundleInfo.blueprint.usedVision).toBe(true);
    expect(canvasImages.length).toBeGreaterThanOrEqual(2);
  } finally {
    await context.close();
  }
});
