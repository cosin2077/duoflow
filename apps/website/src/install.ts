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

interface CapabilityGuideRow {
  tier: string;
  tierTone: "required" | "recommended" | "optional";
  name: string;
  where: string;
  unlocks: string;
  withoutIt: string;
}

export function install(locale: Locale, release: ExtensionRelease | null): string {
  const en = locale === "en";
  const sections = en
    ? [
        ["download", "Get the extension"],
        ["load", "Load it in Chrome"],
        ["unlock", "Unlock full capabilities"],
        ["configure", "Choose your model"],
        ["start", "Start on a page"],
        ["optional", "Full-power checklist"],
      ]
    : [
        ["download", "获取扩展"],
        ["load", "加载到 Chrome"],
        ["unlock", "开启关键浏览器权限"],
        ["configure", "配置模型"],
        ["start", "在页面中开始"],
        ["optional", "满血能力对照表"],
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

  const capabilityRows: CapabilityGuideRow[] = en
    ? [
        {
          tier: "Essential",
          tierTone: "required",
          name: "Allow User Scripts",
          where: "Chrome → Extensions → DuoFlow Details",
          unlocks:
            "run_js execution, live JS page modifications, custom JS tools, page lifecycle hooks, and persistent site scripts",
          withoutIt:
            "Chrome blocks userScripts API completely; JS page redesigns, custom tools, and site hooks cannot run",
        },
        {
          tier: "Recommended",
          tierTone: "recommended",
          name: "Enhanced Page Control & Page Extensions",
          where: "DuoFlow Settings → Permissions & Capabilities",
          unlocks:
            "Controlled JavaScript execution on pages and reusable per-site modifications after Allow User Scripts is on",
          withoutIt:
            "Agent is limited to basic DOM clicks/CSS and cannot inject interactive JS features",
        },
        {
          tier: "Recommended",
          tierTone: "recommended",
          name: "Page Source & Browser Control",
          where: "Enabled on fresh install (toggle in Settings)",
          unlocks:
            "Structured CSS/HTML debugging, multi-tab comparison boards, tab switching, and cross-page extraction",
          withoutIt: "Cannot inspect page source deeply or orchestrate multiple tabs in one run",
        },
        {
          tier: "Recommended",
          tierTone: "recommended",
          name: "Web Search & Vision Model",
          where: "DuoFlow Settings → Models & API → Show advanced options → Web Search",
          unlocks:
            "Cited /research deep reports, multi-provider search routing with fallback, and visual understanding of charts, canvases, and screenshots",
          withoutIt:
            "/research cannot gather live external sources; visual-only targets cannot be read",
        },
        {
          tier: "Optional",
          tierTone: "optional",
          name: "Live Voice & Visual Stream (Gemini Live)",
          where: "DuoFlow Settings → Models & API / Side panel Live button",
          unlocks:
            "Continuous live screen viewing and duplex voice collaboration with seamless text-to-Live context handoff and sensitive pixel masking",
          withoutIt:
            "Standard turn-based text, screenshot, and tool workflows still work with zero extra setup",
        },
        {
          tier: "Optional",
          tierTone: "optional",
          name: "Allow access to file URLs",
          where: "Chrome → Extensions → DuoFlow Details",
          unlocks: "Reading and working with local HTML files opened directly via file:// URLs",
          withoutIt: "Chrome blocks extension access to local file:// tabs",
        },
        {
          tier: "Optional",
          tierTone: "optional",
          name: "Execution Mode (Ask as needed / Auto)",
          where: "Beside the chat input or Settings → Permissions",
          unlocks:
            "Default Ask as needed prompts before submits/scripts; switch to Auto on trusted workflows for uninterrupted runs",
          withoutIt: "Read-only mode disables all clicks, form fills, and page modifications",
        },
        {
          tier: "Optional",
          tierTone: "optional",
          name: "Server, Native Companion & Cloud Sync",
          where: "DuoFlow Settings → Services & Sync",
          unlocks:
            "Self-hosted remote tools/MCP, explicitly allowed local folders, and E2EE GitHub Gist config sync",
          withoutIt: "All core browser Agent features still run 100% locally without any server",
        },
      ]
    : [
        {
          tier: "强烈必开",
          tierTone: "required",
          name: "允许运行用户脚本（Allow User Scripts）",
          where: "Chrome 扩展详情页（chrome://extensions → 详情）",
          unlocks:
            "解锁 run_js、一句话 JS 改造网页、自定义 JS 工具、页面生命周期 Hook 与站点持久脚本",
          withoutIt:
            "Chrome 会拦截全部 userScripts 能力，JS 改造网页、高级脚本采集与自定义工具均无法使用",
        },
        {
          tier: "强烈推荐",
          tierTone: "recommended",
          name: "增强页面控制（run_js）与页面扩展",
          where: "DuoFlow 设置 → 权限与能力（开启用户脚本后启用）",
          unlocks: "允许在受控沙箱中执行页面脚本、为老旧系统原地添加导出/快捷按钮并持久化生效",
          withoutIt: "Agent 只能做常规点击与样式修改，无法动态增强网页交互功能",
        },
        {
          tier: "默认开启",
          tierTone: "recommended",
          name: "页面源码（Page Source）与浏览器跨页控制",
          where: "全新安装自动开启（可在设置随时调整）",
          unlocks: "结构化前端源码排障、跨标签页对比看板、自动开/切标签页协同提取",
          withoutIt: "无法深入检索样式/源码，也无法在单次任务中跨多个标签页协同",
        },
        {
          tier: "强烈推荐",
          tierTone: "recommended",
          name: "联网搜索与视觉模型",
          where: "DuoFlow 设置 → 模型与 API 引擎 → 显示高级选项 → 联网搜索",
          unlocks: "解锁 /research 多源证据链深度调研、多搜索源回退路由与页面图表/画布视觉理解",
          withoutIt: "深度调研无法检索最新外部来源，纯图像/Canvas 内容无法识别",
        },
        {
          tier: "按需开启",
          tierTone: "optional",
          name: "Live 实时语音与视觉流（Gemini Live）",
          where: "DuoFlow 设置 → 模型与 API 引擎 / 侧边栏 Live 入口",
          unlocks: "支持连续看屏与语音双工协作、常规对话与 Live 无缝交接及敏感字段像素遮罩",
          withoutIt: "不影响任何常规文本、截图与多标签 Agent 工作流",
        },
        {
          tier: "按需开启",
          tierTone: "optional",
          name: "允许访问文件网址（file://）",
          where: "Chrome 扩展详情页（chrome://extensions → 详情）",
          unlocks: "直接读取和分析本地打开的 HTML 报表或本地文档页",
          withoutIt: "浏览器会阻止扩展读取本地 file:// 页面",
        },
        {
          tier: "按需切换",
          tierTone: "optional",
          name: "会话执行模式（按需确认 / 自动执行）",
          where: "侧边栏输入框旁或设置 → 权限",
          unlocks: "默认「按需确认」在提交与脚本前把关；熟悉流程后可切「自动执行」减少中断",
          withoutIt: "若停留在「只读」模式，Agent 仅回答与阅读，不会执行点击或填表",
        },
        {
          tier: "进阶选配",
          tierTone: "optional",
          name: "自托管 Server / Native Companion / 加密云同步",
          where: "DuoFlow 设置 → 服务与同步",
          unlocks: "可选远程工具与 MCP、授权本地目录访问、GitHub Gist 端到端加密配置同步",
          withoutIt: "不影响任何核心浏览器能力，扩展本身 100% 本地独立运行",
        },
      ];

  const capabilityTable = `<div class="guide-matrix-wrap"><table class="guide-matrix"><thead><tr><th>${en ? "Priority" : "优先级"}</th><th>${en ? "Setting / Permission" : "开关与配置"}</th><th>${en ? "What it unlocks" : "开启后解锁的能力"}</th><th>${en ? "If left off" : "未开启时的限制"}</th></tr></thead><tbody>${capabilityRows
    .map(
      (row) =>
        `<tr><td><span class="guide-tier is-${row.tierTone}">${escapeHtml(row.tier)}</span></td><td><strong>${escapeHtml(row.name)}</strong><span class="guide-where">${escapeHtml(row.where)}</span></td><td>${escapeHtml(row.unlocks)}</td><td>${escapeHtml(row.withoutIt)}</td></tr>`,
    )
    .join("")}</tbody></table></div>`;

  return `${header(locale, "install")}<main id="main" class="container">
    <div class="page-head"><span class="eyebrow">${en ? "YOUR FIRST STEPS" : "从这里，开始你的第一步"}</span><h1>${en ? "Make yourself at home." : "准备好，就可以开始。"}</h1><p>${en ? "Download, load in Chrome, enable Allow User Scripts, add your model API key—unlock the full browser duo in 3 minutes." : "下载解压、加载到 Chrome、开启「允许运行用户脚本」并填入模型 API Key，三分钟解锁满血双人工作流。"}</p><p class="page-meta">${en ? "Development release · Chrome 138+ · Not listed in extension stores" : "开发版 · Chrome 138+ · 尚未上架扩展商店"}</p></div>
    <details class="mobile-toc"><summary>${en ? "On this page" : "本页目录"}</summary><ol>${toc}</ol></details>
    <div class="guide-layout"><aside class="page-toc" aria-label="${en ? "On this page" : "本页目录"}"><span>${en ? "GET STARTED" : "开始使用"}</span><ol>${toc}</ol></aside><div class="guide-content">
    <section class="guide-step" id="download"><h2><span>01</span>${en ? "Get the extension." : "获取扩展。"}</h2>
    <p class="release-meta">${en ? `<span lang="en">${versionSentence("en", release?.version)}</span>` : `<span lang="zh-CN">${versionSentence("zh", release?.version)}</span>`}</p>
    <p>${en ? "Download the packaged extension from GitHub Releases and extract the ZIP to a folder you will keep. Chrome loads this folder directly." : "从 GitHub Releases 下载扩展安装包，将 ZIP 解压到一个保留的文件夹。Chrome 会直接从该文件夹加载扩展。"}</p>
    <div class="guide-download-actions"><a class="button" href="${escapeHtml(primaryDownloadUrl)}" rel="noopener noreferrer">${en ? "Download from GitHub Releases" : "从 GitHub Releases 下载"}${arrow}</a><a class="button button-secondary" href="${escapeHtml(GITHUB_RELEASES_URL)}" target="_blank" rel="noopener noreferrer">${en ? "All versions & changelog" : "全部版本与更新日志"}${arrow}</a>${mirrorDownloadUrl ? `<a class="text-link" href="${escapeHtml(mirrorDownloadUrl)}" download>${en ? "Mirror download" : "备用镜像下载"}${arrow}</a>` : ""}</div>
    <p class="release-meta">${downloadMeta}</p>
    ${release ? `<details class="guide-advanced"><summary>${en ? "Verify the download" : "核对下载文件"}</summary><p class="release-meta">SHA-256: <code>${escapeHtml(release.sha256)}</code></p>${release.buildId ? `<p class="release-meta">${en ? "Build ID" : "构建标识"}: <code>${escapeHtml(release.buildId)}</code>${release.sourceCommit ? ` · commit <code>${escapeHtml(release.sourceCommit)}</code>` : ""}</p>` : ""}</details>` : ""}
    <details class="guide-advanced"><summary>${en ? "Build from your local project source" : "从本地项目源码构建"}</summary><p>${en ? "Requires Node.js 22.18+ and pnpm 9.15.9. Run these commands from the project root." : "需要 Node.js 22.18+、pnpm 9.15.9。在项目根目录执行以下命令。"}</p><div class="code-block"><pre role="region" tabindex="0" aria-label="${en ? "Build commands" : "构建命令"}"><code>${escapeHtml(command)}</code></pre><button type="button" data-copy hidden>${en ? "Copy commands" : "复制命令"}</button><span data-copy-feedback role="status"></span></div><p class="release-meta build-output">${en ? "Build output:" : "构建产物："} <code>apps/extension/.output/chrome-mv3</code></p></details></section>
    <section class="guide-step" id="load"><h2><span>02</span>${en ? "Load it in Chrome." : "加载到 Chrome。"}</h2><ol>${(en ? ['Open Chrome and enter <code class="inline-code">chrome://extensions</code> in the address bar.', "Enable <strong>Developer mode</strong> in the upper-right corner.", "Choose <strong>Load unpacked</strong> and select the extracted extension folder, or the <code>chrome-mv3</code> build output folder.", `Pin ${PRODUCT_NAME} from Chrome’s extensions menu for easy access.`] : ['打开 Chrome，在地址栏输入 <code class="inline-code">chrome://extensions</code>。', "开启右上角的<strong>开发者模式</strong>。", "点击<strong>加载已解压的扩展程序</strong>，选择解压后的扩展文件夹，或构建产物 <code>chrome-mv3</code> 文件夹。", `在 Chrome 扩展菜单中固定 ${PRODUCT_NAME}，方便随时打开。`]).map((item) => `<li>${item}</li>`).join("")}</ol><div class="note">${en ? "<strong>Keep the extension folder.</strong> Moving or deleting it will prevent Chrome from loading the extension. To update, extract the new release into a folder and use Chrome’s reload or load-unpacked controls." : "<strong>请保留扩展文件夹。</strong>移动或删除它会导致 Chrome 无法加载扩展。更新时，解压新版安装包，再通过 Chrome 的重新加载或加载已解压功能更新。"}</div></section>
    <section class="guide-step" id="unlock"><h2><span>03</span>${en ? "Unlock full capabilities in Chrome." : "开启关键浏览器权限（强烈推荐）。"}</h2><p>${en ? `Chrome 138+ keeps the browser-level <strong>Allow User Scripts</strong> toggle off by default and does not let extensions turn it on automatically. Without it, ${PRODUCT_NAME}’s JavaScript page modifications, custom JS tools, and page hooks will stay disabled.` : `Chrome 138+ 默认关闭浏览器级的<strong>「允许运行用户脚本」</strong>开关，且不允许扩展自行打开。若未开启，${PRODUCT_NAME} 的实时 JS 改造网页、自定义 JS 工具、页面钩子与站点持久脚本都将受限，体验会大打折扣。`}</p><ol>${(en ? [`Stay on <code class="inline-code">chrome://extensions</code> and click <strong>Details</strong> on the ${PRODUCT_NAME} card (or use the shortcut button on ${PRODUCT_NAME}’s Welcome / Permissions page).`, "Scroll down and turn on <strong>Allow User Scripts</strong>.", "(Optional) Turn on <strong>Allow access to file URLs</strong> if you want to read local HTML files directly in Chrome.", `Open ${PRODUCT_NAME} Welcome or Settings → Permissions and click <strong>Enable recommended capabilities</strong> so <code>run_js</code> and page extensions activate right away.`] : [`仍在 <code class="inline-code">chrome://extensions</code> 页面，点击 ${PRODUCT_NAME} 卡片上的<strong>「详情」</strong>按钮（装好后也可在欢迎页或设置页一键直达）。`, "向下滚动，开启<strong>「允许运行用户脚本」</strong>开关。", "（可选）如需直接读取本地 HTML 文件，顺手开启<strong>「允许访问文件网址」</strong>。", `回到 ${PRODUCT_NAME} 欢迎页或「设置 → 权限与能力」，点击<strong>「一键开启推荐权限」</strong>即可激活 <code>run_js</code> 与页面扩展脚本。`]).map((item) => `<li>${item}</li>`).join("")}</ol><div class="note note-highlight">${en ? `<strong>Safe by design even at full power.</strong> Fresh installs enable Page Source and Browser Control with <strong>Ask as needed</strong> mode active—ordinary reading and browsing run smoothly, while form submissions, script execution, and external writes still pause for your confirmation.` : "<strong>满血能力依然可控安全。</strong>全新安装会默认启用「页面源码」与「浏览器跨页控制」，并保持默认的<strong>「按需确认」</strong>护栏：常规浏览流畅执行，表单提交、脚本执行与对外写入仍会先经你确认。"}</div><div class="note">${en ? `<strong>Chrome permission warnings.</strong> Chrome may say “Read and change all your data on all websites” because ${PRODUCT_NAME} needs page reading and actions across sites. “Read your browsing history” lets ${PRODUCT_NAME} identify tab URLs and titles to follow the current page; “Display notifications” reports task results. Debugging permission supports enhanced page control. These are broad permissions: continue only if you trust this extension. Wording varies by Chrome version and language.` : "<strong>Chrome 权限警告预告。</strong>Chrome 可能提示“读取和更改您在所有网站上的数据”，用于跨站读取网页和执行页面操作；“读取您的浏览记录”用于识别标签页地址与标题、跟随当前网页；“显示通知”用于提示任务结果。调试权限用于增强页面控制。这些权限范围较广，请仅在信任本扩展时继续。具体措辞随 Chrome 版本和语言变化。"}</div></section>
    <section class="guide-step" id="configure"><h2><span>04</span>${en ? "Choose your model." : "配置你的模型。"}</h2><p>${en ? "Open Settings → Models, then enter API Base, API Key and the model name under Models & API. Fields save automatically. For a native Anthropic or Gemini endpoint, expand Chrome Provider advanced settings and choose its Provider protocol; the default is OpenAI-compatible. Test the connection before starting a conversation." : "打开“设置 → 模型”，在“模型与 API”中填写 API Base、API Key 和模型名称；字段会自动保存。使用 Anthropic 或 Gemini 原生接口时，展开“Chrome Provider 高级设置”，在“Provider 协议”中选择对应协议，默认是 OpenAI-compatible。完成后测试连接，再开始对话。"}</p><div class="note">${en ? `<strong>Your provider, your account.</strong> ${PRODUCT_NAME} does not bundle a model subscription. Usage costs and data handling depend on the provider you configure. Configure one or more web search providers under Settings → Models & API → Show advanced options → Web Search to unlock cited <code>/research</code> reports.` : `<strong>使用你自己的模型账户。</strong>${PRODUCT_NAME} 不附带模型订阅。调用费用和数据处理取决于你配置的服务商；建议同时在「设置 → 模型与 API 引擎 → 显示高级选项 → 联网搜索」配置联网搜索服务，解锁 <code>/research</code> 多源深度调研。`}</div></section>
    <section class="guide-step" id="start"><h2><span>05</span>${en ? "Start on a page." : "在页面中开始。"}</h2><p>${en ? "Open a normal HTTP(S) page, click the extension icon to open the side panel, and try: “Summarize the key points on this page.” You can also select text to work with a specific passage." : "打开普通 HTTP(S) 网页，点击扩展图标打开侧边栏，然后试着输入：“帮我总结当前页面的重点。”也可以选中文字，围绕具体段落提问、翻译或改写。"}</p><ul>${(en ? ["Review the conversation permissions beside the message input. Start with Ask as needed (default) while learning the product, or switch to Auto on trusted workflows.", "Chrome internal pages (chrome://), the extension store and Chrome’s PDF viewer block page reading and actions. Open a normal web page; to work with blocked content, copy its text into the conversation on a normal page. Local files require “Allow access to file URLs”.", "If the extension was loaded after a page opened, reload that page before using page features."] : ["在对话输入框旁随时切换会话权限：默认「按需确认」兼顾效率与安全，熟悉后可在常用流程切为「自动执行」。", "Chrome 内部页面（chrome://）、扩展商店和 Chrome PDF 阅读器不支持页面读取与操作。请打开普通网页；如需处理受限页面内容，请复制文字，在普通网页的对话中粘贴。本地文件需要开启“允许访问文件网址”。", "如果页面早于扩展安装或重新加载打开，请刷新页面，再使用页面能力。"]).map((item) => `<li>${item}</li>`).join("")}</ul></section>
    <section class="guide-step" id="optional"><h2><span>06</span>${en ? "Full-power capability checklist." : "如何最大化插件能力：配置对照表。"}</h2><p>${en ? `The extension runs completely locally on its own. Use the checklist below to see which browser toggle or setting unlocks each workflow, and what is restricted when left off.` : `扩展本身即可 100% 本地独立运行。对照下表检查浏览器开关与扩展设置，一眼看清每一项能解锁什么能力、不开启时有哪些限制：`}</p>${capabilityTable}<div class="note">${en ? "<strong>Enable deliberately.</strong> Enhanced page control, user scripts, remote execution, monitoring and execution tracing need suitable settings or permissions. Inspect the scope before enabling them; a website visit does not enable these capabilities." : "<strong>按需要开启能力。</strong>增强页面控制、用户脚本、远程执行、监控与轨迹记录依赖相应设置或权限。启用前请检查范围；访问官网不会启用这些能力。"}</div><a class="text-link optional-link" href="${pathFor(locale, "privacy")}">${en ? "Understand data and permissions" : "了解数据与权限"}${arrow}</a></section>
    </div></div></main>${footer(locale)}`;
}
