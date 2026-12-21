import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "./fixtures/extension";

// Valid 1x1 blue PNG bytes
const SAMPLE_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

async function startArticleFixtureServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    if (req.url === "/diagram.png") {
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
      res.end(SAMPLE_PNG_BYTES);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>DuoFlow 离线归档架构解析</title>
  <meta name="author" content="DuoFlow Team" />
  <meta property="og:site_name" content="DuoFlow Engineering" />
  <meta name="description" content="零 Token 复述的离线网页保存方案" />
  <style>
    body { font-family: sans-serif; margin: 0; padding: 24px; color: #1f2937; }
    nav, footer { padding: 12px; background: #f3f4f6; }
    article { max-width: 760px; margin: 24px auto; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border: 1px solid #d1d5db; padding: 8px; }
  </style>
</head>
<body>
  <nav id="site-nav">
    <a href="/home">Global Nav Home</a>
    <a href="/login">Sign In</a>
  </nav>

  <main>
    <article id="main-article">
      <h1>DuoFlow 离线归档架构解析</h1>
      <p>本文介绍 <strong>save_page</strong> 如何直接从已渲染 DOM 导出高可读性离线文件，避免大模型逐字复述。</p>
      <p>点击 <a href="/docs/save-page" onclick="window.__clicked=1">技术文档</a> 查看完整参数，或使用 <code>save_page()</code>。</p>
      <figure>
        <img data-src="/diagram.png" src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>" alt="架构示意图" width="48" height="48" />
        <figcaption>图 1：懒加载图片离线内联示例</figcaption>
      </figure>
      <canvas id="perf-chart" width="160" height="60" aria-label="性能柱状图"></canvas>
      <pre><code class="language-ts">const saved = await savePage({ format: "html", scope: "article" });</code></pre>
      <table>
        <thead><tr><th>格式</th><th>离线图片</th><th>零复述</th></tr></thead>
        <tbody>
          <tr><td>HTML</td><td>支持</td><td>是</td></tr>
          <tr><td>PDF</td><td>支持</td><td>是</td></tr>
        </tbody>
      </table>
      <ul>
        <li><input type="checkbox" checked />内联图片与画布</li>
        <li><input type="checkbox" />自动触发下载（可选）</li>
      </ul>
      <blockquote>一次工具调用完成离线保存，支持聊天卡片一键预览与下载。</blockquote>
      <a href="javascript:alert('xss')">危险脚本链接</a>
      <section id="pricing-card">
        <h2>价格方案</h2>
        <p>Community Edition：完全免费且开源。</p>
      </section>
    </article>
  </main>

  <footer id="site-footer">Footer Boilerplate Copyright 2026</footer>

  <script>
    const canvas = document.getElementById("perf-chart");
    if (canvas && canvas.getContext) {
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#1d4ed8";
      ctx.fillRect(10, 10, 40, 40);
      ctx.fillStyle = "#10b981";
      ctx.fillRect(70, 20, 40, 30);
    }
    window.__xssMarker = "must-never-appear-in-export";
  </script>
</body>
</html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/article`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

test("saves webpage as standalone HTML, selector Markdown, full-page PDF, and reader PDF with chat preview card", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(90_000);
  const articleServer = await startArticleFixtureServer();
  const proofDir = process.env.SAVE_PAGE_PROOF_DIR;
  if (proofDir) await mkdir(proofDir, { recursive: true });

  await extension.configureProvider(providerServer.primaryUrl);
  const settings = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: {
      ...settings.agent,
      executionMode: "autonomous",
      defaultConversationExecutionMode: "autonomous",
      fullAccessEnabled: true,
    },
  });

  const turnPlans = new Map<string, { args: Record<string, unknown>; reply: string }>([
    [
      "SAVE_HTML_ARTICLE",
      {
        args: { format: "html", scope: "article", filename: "duoflow-arch.html" },
        reply: "已保存离线 HTML 归档。",
      },
    ],
    [
      "SAVE_MD_PRICING",
      {
        args: { format: "md", scope: "selector", selector: "#pricing-card", filename: "pricing" },
        reply: "已导出价格方案 Markdown。",
      },
    ],
    [
      "SAVE_PDF_PAGE",
      {
        args: { format: "pdf", scope: "page", filename: "full-page.pdf" },
        reply: "已保存整页 PDF。",
      },
    ],
    [
      "SAVE_PDF_ARTICLE",
      {
        args: { format: "pdf", scope: "article", filename: "reader-article.pdf" },
        reply: "已保存阅读版正文 PDF。",
      },
    ],
  ]);

  providerServer.agentResponder = ({ prompt, messages }) => {
    const plan = turnPlans.get(prompt);
    if (!plan) return undefined;
    const userIndex = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    const hasToolResult = messages.slice(userIndex + 1).some(({ role }) => role === "tool");
    return hasToolResult ? { content: plan.reply } : { name: "save_page", args: plan.args };
  };

  let sidepanel: import("@playwright/test").Page | undefined;
  try {
    for (const p of extension.context.pages()) {
      if (p !== extension.page && p.url().includes("welcome.html")) {
        await p.close().catch(() => undefined);
      }
    }
    await extension.page.goto(articleServer.url, { waitUntil: "load" });
    await extension.page.bringToFront();
    sidepanel = await extension.openExtensionPage("sidepanel.html");
    await sidepanel.setViewportSize({ width: 480, height: 860 });
    await expect(sidepanel.getByRole("combobox", { name: "给 Agent 的指令" })).toBeVisible({
      timeout: 15_000,
    });

    const seenCallIds = new Set<string>();
    const runTurn = async (prompt: string) => {
      if (!sidepanel) throw new Error("sidepanel not initialized");
      const plan = turnPlans.get(prompt);
      if (!plan) throw new Error(`Missing plan for ${prompt}`);
      await sidepanel.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
      await sidepanel.getByRole("button", { name: "发送指令" }).click();
      await expect
        .poll(
          async () =>
            (await extension.toolCalls("save_page")).some(
              (call) => call.status === "committed" && !seenCallIds.has(call.id),
            ),
          { timeout: 30_000 },
        )
        .toBe(true);
      await expect(sidepanel.getByText(plan.reply)).toBeVisible({ timeout: 15_000 });
      const calls = (await extension.toolCalls("save_page")).filter(
        (call) => call.status === "committed" && !seenCallIds.has(call.id),
      );
      const latest = calls[0];
      if (!latest?.observation) throw new Error(`Missing observation for ${prompt}`);
      seenCallIds.add(latest.id);
      return {
        call: latest,
        receipt: JSON.parse(latest.observation) as {
          ok: boolean;
          format: string;
          scope: string;
          filename: string;
          mimeType: string;
          sizeBytes: number;
          embeddedImages?: number;
          workspacePath?: string;
        },
      };
    };

    // 1. Standalone HTML (article scope, embedded HTTP PNG + live canvas snapshot)
    const htmlTurn = await runTurn("SAVE_HTML_ARTICLE");
    expect(htmlTurn.receipt.ok).toBe(true);
    expect(htmlTurn.receipt.format).toBe("html");
    expect(htmlTurn.receipt.filename).toBe("duoflow-arch.html");
    expect(htmlTurn.receipt.mimeType).toBe("text/html");
    expect(htmlTurn.receipt.embeddedImages).toBeGreaterThanOrEqual(2);
    expect(htmlTurn.receipt.workspacePath).toBe("saved-pages/duoflow-arch.html");
    expect(htmlTurn.call.artifactIds).toHaveLength(1);

    const htmlArtifact = await extension.rpc<{
      artifact: { id: string; mimeType: string; name?: string };
      base64: string;
    }>("artifact.get", { id: htmlTurn.call.artifactIds[0] });
    const htmlText = Buffer.from(htmlArtifact.base64, "base64").toString("utf8");
    expect(htmlText.toLowerCase()).toContain("<!doctype html>");
    expect(htmlText).toContain("DuoFlow 离线归档架构解析");
    expect(htmlText).toContain("data:image/png;base64,");
    expect(htmlText).toContain("图 1：懒加载图片离线内联示例");
    expect(htmlText).not.toContain("<script");
    expect(htmlText).not.toContain("must-never-appear-in-export");
    expect(htmlText).not.toContain("onclick=");
    expect(htmlText).not.toContain("javascript:");
    expect(htmlText).not.toContain("Footer Boilerplate Copyright 2026");

    // Verify chat attachment card renders and opens sandboxed preview dialog cleanly
    const htmlCardButton = sidepanel.getByRole("button", { name: /duoflow-arch\.html/i });
    await expect(htmlCardButton).toBeVisible();
    if (proofDir) {
      await sidepanel.screenshot({ path: join(proofDir, "01-chat-card-html.png") });
    }
    await htmlCardButton.click();
    const previewDialog = sidepanel.getByRole("dialog");
    await expect(previewDialog).toBeVisible();
    await expect(previewDialog.locator("iframe")).toBeVisible();
    await expect(
      previewDialog
        .frameLocator("iframe")
        .getByRole("heading", { name: "DuoFlow 离线归档架构解析" })
        .first(),
    ).toBeVisible({ timeout: 10_000 });
    if (proofDir) {
      await sidepanel.screenshot({ path: join(proofDir, "02-html-preview-dialog.png") });
    }
    await previewDialog.getByRole("button", { name: /关闭|Close/i }).click();
    await expect(previewDialog).toBeHidden();

    // 2. Scoped selector Markdown
    const mdTurn = await runTurn("SAVE_MD_PRICING");
    expect(mdTurn.receipt.format).toBe("md");
    expect(mdTurn.receipt.filename).toBe("pricing.md");
    expect(mdTurn.receipt.mimeType).toBe("text/markdown");
    const mdArtifact = await extension.rpc<{ base64: string }>("artifact.get", {
      id: mdTurn.call.artifactIds[0],
    });
    const mdText = Buffer.from(mdArtifact.base64, "base64").toString("utf8");
    expect(mdText).toContain("---\ntitle:");
    expect(mdText).toContain("## 价格方案");
    expect(mdText).toContain("Community Edition：完全免费且开源。");
    expect(mdText).not.toContain("Footer Boilerplate");

    // 3. Full-page PDF via real CDP Page.printToPDF
    const pdfPageTurn = await runTurn("SAVE_PDF_PAGE");
    expect(pdfPageTurn.receipt.format).toBe("pdf");
    expect(pdfPageTurn.receipt.mimeType).toBe("application/pdf");
    const pdfPageArtifact = await extension.rpc<{ base64: string }>("artifact.get", {
      id: pdfPageTurn.call.artifactIds[0],
    });
    const pdfPageBytes = Buffer.from(pdfPageArtifact.base64, "base64");
    expect(pdfPageBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(pdfPageBytes.byteLength).toBeGreaterThan(1024);

    // 4. Reader-mode PDF (scope: "article") via ephemeral CDP tab renderHtmlToPdf
    const tabCountBefore = extension.context.pages().length;
    const pdfArticleTurn = await runTurn("SAVE_PDF_ARTICLE");
    expect(pdfArticleTurn.receipt.format).toBe("pdf");
    expect(pdfArticleTurn.receipt.mimeType).toBe("application/pdf");
    const pdfArticleArtifact = await extension.rpc<{ base64: string }>("artifact.get", {
      id: pdfArticleTurn.call.artifactIds[0],
    });
    const pdfArticleBytes = Buffer.from(pdfArticleArtifact.base64, "base64");
    expect(pdfArticleBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(pdfArticleBytes.byteLength).toBeGreaterThan(1024);
    // Verify ephemeral background tab was cleaned up
    expect(extension.context.pages().length).toBeLessThanOrEqual(tabCountBefore);

    if (proofDir) {
      await sidepanel.screenshot({ path: join(proofDir, "03-all-four-cards.png") });
    }
  } finally {
    delete providerServer.agentResponder;
    await sidepanel?.close().catch(() => undefined);
    await articleServer.close();
  }
});
