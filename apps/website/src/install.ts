import { PRODUCT_NAME } from "@duoflow/brand";
import type { Locale } from "./html.ts";
import {
  arrow,
  DOWNLOAD_MIRROR_BASE_URL,
  escapeHtml,
  footer,
  GITHUB_LATEST_DOWNLOAD_URL,
  GITHUB_RELEASES_URL,
  githubReleaseDownloadUrl,
  header,
  pathFor,
} from "./html.ts";
import { versionSentence } from "./versions.ts";

export interface ExtensionRelease {
  version: string;
  buildId?: string;
  sourceCommit?: string | null;
  filename: string;
  sha256: string;
  bytes: number;
  minimumChromeVersion: string;
}

export function install(locale: Locale, release: ExtensionRelease | null): string {
  const en = locale === "en";
  const sections = en
    ? [
        ["download", "Get the extension"],
        ["load", "Load it in Chrome"],
        ["configure", "Choose your model"],
        ["start", "Start on a page"],
        ["optional", "Optional capabilities"],
      ]
    : [
        ["download", "获取扩展"],
        ["load", "加载到 Chrome"],
        ["configure", "配置模型"],
        ["start", "在页面中开始"],
        ["optional", "按需扩展能力"],
      ];
  const toc = sections.map((s) => `<li><a href="#${s[0]}">${s[1]}</a></li>`).join("");
  const command = "pnpm install --frozen-lockfile\npnpm --filter @duoflow/extension build";
  const primaryDownloadUrl = release
    ? githubReleaseDownloadUrl(release.version, release.filename)
    : GITHUB_LATEST_DOWNLOAD_URL;
  const mirrorDownloadUrl = DOWNLOAD_MIRROR_BASE_URL
    ? `${DOWNLOAD_MIRROR_BASE_URL}/${release ? release.filename : "DuoFlow-latest.zip"}`
    : release
      ? `/downloads/${release.filename}`
      : null;
  const downloadMeta = release
    ? `${release.buildId ? `build ${escapeHtml(release.buildId)} · ` : ""}${(release.bytes / 1024 / 1024).toFixed(1)} MB · Chrome ${escapeHtml(release.minimumChromeVersion)}+ · GitHub Releases`
    : en
      ? "Hosted on GitHub Releases · Chrome 138+"
      : "托管于 GitHub Releases · Chrome 138+";
  return `${header(locale, "install")}<main id="main" class="container">
    <div class="page-head"><span class="eyebrow">${en ? "YOUR FIRST STEPS" : "从这里，开始你的第一步"}</span><h1>${en ? "Make yourself at home." : "准备好，就可以开始。"}</h1><p>${en ? "Download and extract, load in Chrome, add your model API key—start your first duo run in 3 minutes." : "下载解压、加载到 Chrome、填入你自己的模型 API Key，三分钟开始第一次协作。"}</p><p class="page-meta">${en ? "Development release · Chrome 138+ · Not listed in extension stores" : "开发版 · Chrome 138+ · 尚未上架扩展商店"}</p></div>
    <details class="mobile-toc"><summary>${en ? "On this page" : "本页目录"}</summary><ol>${toc}</ol></details>
    <div class="guide-layout"><aside class="page-toc" aria-label="${en ? "On this page" : "本页目录"}"><span>${en ? "GET STARTED" : "开始使用"}</span><ol>${toc}</ol></aside><div class="guide-content">
    <section class="guide-step" id="download"><h2><span>01</span>${en ? "Get the extension." : "获取扩展。"}</h2>
    <p class="release-meta"><span lang="zh-CN">${versionSentence("zh", release?.version)}</span>${en ? ` <span lang="en">${versionSentence("en", release?.version)}</span>` : ""}</p>
    <p>${en ? "Download the packaged extension from GitHub Releases and extract the ZIP to a folder you will keep. Chrome loads this folder directly." : "从 GitHub Releases 下载扩展安装包，将 ZIP 解压到一个保留的文件夹。Chrome 会直接从该文件夹加载扩展。"}</p>
    <div class="guide-download-actions" style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;"><a class="button" href="${escapeHtml(primaryDownloadUrl)}" rel="noopener noreferrer">${en ? "Download from GitHub Releases" : "从 GitHub Releases 下载"}${arrow}</a><a class="button button-secondary" href="${escapeHtml(GITHUB_RELEASES_URL)}" target="_blank" rel="noopener noreferrer">${en ? "All versions & changelog" : "全部版本与更新日志"}${arrow}</a>${mirrorDownloadUrl ? `<a class="text-link" href="${escapeHtml(mirrorDownloadUrl)}" download>${en ? "Mirror download" : "备用镜像下载"}${arrow}</a>` : ""}</div>
    <p class="release-meta">${downloadMeta}</p>
    ${release ? `<details class="guide-advanced"><summary>${en ? "Verify the download" : "核对下载文件"}</summary><p class="release-meta">SHA-256: <code>${escapeHtml(release.sha256)}</code></p>${release.buildId ? `<p class="release-meta">${en ? "Build ID" : "构建标识"}: <code>${escapeHtml(release.buildId)}</code>${release.sourceCommit ? ` · commit <code>${escapeHtml(release.sourceCommit)}</code>` : ""}</p>` : ""}</details>` : ""}
    <details class="guide-advanced"><summary>${en ? "Build from your local project source" : "从本地项目源码构建"}</summary><p>${en ? "Requires Node.js 22.18+ and pnpm 9.15.9. Run these commands from the project root." : "需要 Node.js 22.18+、pnpm 9.15.9。在项目根目录执行以下命令。"}</p><div class="code-block"><pre role="region" tabindex="0" aria-label="${en ? "Build commands" : "构建命令"}"><code>${escapeHtml(command)}</code></pre><button type="button" data-copy hidden>${en ? "Copy commands" : "复制命令"}</button><span data-copy-feedback role="status"></span></div><p class="release-meta build-output">${en ? "Build output:" : "构建产物："} <code>apps/extension/.output/chrome-mv3</code></p></details></section>
    <section class="guide-step" id="load"><h2><span>02</span>${en ? "Load it in Chrome." : "加载到 Chrome。"}</h2><ol>${(en ? ['Open Chrome and enter <code class="inline-code">chrome://extensions</code> in the address bar.', "Enable <strong>Developer mode</strong> in the upper-right corner.", "Choose <strong>Load unpacked</strong> and select the extracted extension folder, or the <code>chrome-mv3</code> build output folder.", `Pin ${PRODUCT_NAME} from Chrome’s extensions menu for easy access.`] : ['打开 Chrome，在地址栏输入 <code class="inline-code">chrome://extensions</code>。', "开启右上角的<strong>开发者模式</strong>。", "点击<strong>加载已解压的扩展程序</strong>，选择解压后的扩展文件夹，或构建产物 <code>chrome-mv3</code> 文件夹。", `在 Chrome 扩展菜单中固定 ${PRODUCT_NAME}，方便随时打开。`]).map((item) => `<li>${item}</li>`).join("")}</ol><div class="note">${en ? "<strong>Keep the extension folder.</strong> Moving or deleting it will prevent Chrome from loading the extension. To update, extract the new release into a folder and use Chrome’s reload or load-unpacked controls." : "<strong>请保留扩展文件夹。</strong>移动或删除它会导致 Chrome 无法加载扩展。更新时，解压新版安装包，再通过 Chrome 的重新加载或加载已解压功能更新。"}</div></section>
    <div class="note">${en ? `<strong>Chrome permission warnings.</strong> Chrome may say “Read and change all your data on all websites” because ${PRODUCT_NAME} needs page reading and actions across sites. “Read your browsing history” lets ${PRODUCT_NAME} identify tab URLs and titles to follow the current page; “Display notifications” reports task results. Debugging permission supports enhanced page control. These are broad permissions: continue only if you trust this extension. Wording varies by Chrome version and language.` : "<strong>Chrome 权限警告预告。</strong>Chrome 可能提示“读取和更改您在所有网站上的数据”，用于跨站读取网页和执行页面操作；“读取您的浏览记录”用于识别标签页地址与标题、跟随当前网页；“显示通知”用于提示任务结果。调试权限用于增强页面控制。这些权限范围较广，请仅在信任本扩展时继续。具体措辞随 Chrome 版本和语言变化。"}</div>
    <section class="guide-step" id="configure"><h2><span>03</span>${en ? "Choose your model." : "配置你的模型。"}</h2><p>${en ? "Open Settings → Models, then enter API Base, API Key and the model name under Models & API. Fields save automatically. For a native Anthropic or Gemini endpoint, expand Chrome Provider advanced settings and choose its Provider protocol; the default is OpenAI-compatible. Test the connection before starting a conversation." : "打开“设置 → 模型”，在“模型与 API”中填写 API Base、API Key 和模型名称；字段会自动保存。使用 Anthropic 或 Gemini 原生接口时，展开“Chrome Provider 高级设置”，在“Provider 协议”中选择对应协议，默认是 OpenAI-compatible。完成后测试连接，再开始对话。"}</p><div class="note">${en ? `<strong>Your provider, your account.</strong> ${PRODUCT_NAME} does not bundle a model subscription. Usage costs and data handling depend on the provider you configure. Configure web search separately if you need it.` : `<strong>使用你自己的模型账户。</strong>${PRODUCT_NAME} 不附带模型订阅。调用费用和数据处理取决于你配置的服务商；如需网页搜索，请另外配置搜索服务。`}</div></section>
    <section class="guide-step" id="start"><h2><span>04</span>${en ? "Start on a page." : "在页面中开始。"}</h2><p>${en ? "Open a normal HTTP(S) page, click the extension icon to open the side panel, and try: “Summarize the key points on this page.” You can also select text to work with a specific passage." : "打开普通 HTTP(S) 网页，点击扩展图标打开侧边栏，然后试着输入：“帮我总结当前页面的重点。”也可以选中文字，围绕具体段落提问、翻译或改写。"}</p><ul>${(en ? ["Review the conversation permissions beside the message input. Start with Read only or Ask as needed while learning the product.", "Chrome internal pages (chrome://), the extension store and Chrome’s PDF viewer block page reading and actions. Open a normal web page; to work with blocked content, copy its text into the conversation on a normal page. Local files require “Allow access to file URLs”.", "If the extension was loaded after a page opened, reload that page before using page features."] : ["在对话输入框旁检查会话权限。初次使用建议选择只读或按需确认模式。", "Chrome 内部页面（chrome://）、扩展商店和 Chrome PDF 阅读器不支持页面读取与操作。请打开普通网页；如需处理受限页面内容，请复制文字，在普通网页的对话中粘贴。本地文件需要开启“允许访问文件网址”。", "如果页面早于扩展安装或重新加载打开，请刷新页面，再使用页面能力。"]).map((item) => `<li>${item}</li>`).join("")}</ul></section>
    <section class="guide-step" id="optional"><h2><span>05</span>${en ? "Add capabilities when you need them." : "需要时，再扩展能力。"}</h2><p>${en ? `The extension runs on its own. A self-hosted ${PRODUCT_NAME} server adds optional remote tools and archives. Native Companion adds access to explicitly allowed local directories and tools. Each component needs its own setup and permissions.` : `扩展可独立运行。自托管 ${PRODUCT_NAME} 服务提供可选的远程工具和归档；Native Companion 连接明确允许的本地目录和工具。这些组件需要各自完成配置和授权。`}</p><div class="note">${en ? "<strong>Enable deliberately.</strong> Enhanced page control, user scripts, remote execution, monitoring and execution tracing need suitable settings or permissions. Inspect the scope before enabling them; a website visit does not enable these capabilities." : "<strong>按需要开启能力。</strong>增强页面控制、用户脚本、远程执行、监控与轨迹记录依赖相应设置或权限。启用前请检查范围；访问官网不会启用这些能力。"}</div><a class="text-link optional-link" href="${pathFor(locale, "privacy")}">${en ? "Understand data and permissions" : "了解数据与权限"}${arrow}</a></section>
    </div></div></main>${footer(locale)}`;
}
