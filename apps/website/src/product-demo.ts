import { PRODUCT_NAME } from "@duoflow/brand";
import type { Locale } from "./html.ts";
import { arrow, check, escapeHtml, icon, logo } from "./html.ts";
import { buildXhsMoodboardCsv, renderXhsMockPage } from "./xhs-demo.ts";

const shieldIcon = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3 5 6v6c0 5 3.4 8.7 7 9.9 3.6-1.2 7-4.9 7-9.9V6z"/></svg>`;
const plusIcon = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14"/></svg>`;
const menuLinesIcon = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`;
const chevronDownSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6"/></svg>`;
const paperclipSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`;
const linkSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 17H7A5 5 0 0 1 7 7h2m6 0h2a5 5 0 1 1 0 10h-2M8 12h8"/></svg>`;
const teachDotSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/></svg>`;
const globeSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>`;
const sparklesSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></svg>`;
const boxSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/></svg>`;
const copyMiniSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
const editMiniSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;
const retryMiniSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5"/></svg>`;
const playMiniSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
const forkMiniSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V9m6 4v2"/></svg>`;
const xLogoSvg = `<svg class="x-logo" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" stroke="none" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>`;
const xVerifiedSvg = `<svg class="x-verified" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="#1d9bf0" stroke="none" d="M22.25 12c0-1.43-.88-2.67-2.19-3.34.46-1.39.2-2.9-.81-3.91s-2.52-1.27-3.91-.81c-.66-1.31-1.91-2.19-3.34-2.19s-2.67.88-3.33 2.19c-1.4-.46-2.91-.2-3.92.81s-1.26 2.52-.8 3.91c-1.31.67-2.2 1.91-2.2 3.34s.89 2.67 2.2 3.34c-.46 1.39-.21 2.9.8 3.91s2.52 1.26 3.91.81c.67 1.31 1.91 2.19 3.34 2.19s2.68-.88 3.34-2.19c1.39.45 2.9.2 3.91-.81s1.27-2.52.81-3.91c1.31-.67 2.19-1.91 2.19-3.34zm-11.71 4.2L6.8 12.46l1.41-1.42 2.26 2.26 4.8-5.23 1.47 1.36-6.2 6.77z"/></svg>`;
const xSearchSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`;
const xReplySvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 20c4.4 0 8-3.1 8-7s-3.6-7-8-7-8 3.1-8 7c0 1.6.6 3.1 1.7 4.3L4.5 21l3.9-1.3c1.1.2 2.3.3 3.6.3Z"/></svg>`;
const xRepostSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M17 2l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`;
const xLikeSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 20.5 4.9 13.8a4.8 4.8 0 0 1 0-6.8 4.7 4.7 0 0 1 6.7 0L12 7.5l.4-.5a4.7 4.7 0 0 1 6.7 0 4.8 4.8 0 0 1 0 6.8Z"/></svg>`;
const xViewsSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 20V10m6 10V4m6 16v-7m4 7v-4"/></svg>`;
const xBookmarkSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 4h12v17l-6-4-6 4z"/></svg>`;
const sendUpSvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>`;
const replaySvg = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5"/></svg>`;

function renderXMetrics(replies: string, reposts: string, likes: string, views: string): string {
  return `<div class="mock-x-metrics"><span>${xReplySvg}${replies}</span><span>${xRepostSvg}${reposts}</span><span>${xLikeSvg}${likes}</span><span>${xViewsSvg}${views}</span><span class="x-bm">${xBookmarkSvg}</span></div>`;
}

function renderTrace(
  steps: readonly { tool: string; label: string; ms: string; result?: string; stepKey?: string }[],
  summary: string,
  reasoning?: string,
): string {
  const reasoningRow = reasoning
    ? `<div class="demo-trace-reasoning" data-trace-reasoning data-full-text="${escapeHtml(reasoning)}"><span class="demo-trace-r-icon" aria-hidden="true">${sparklesSvg}</span><span class="demo-trace-r-text" data-reasoning-text>${escapeHtml(reasoning)}</span><time class="demo-trace-r-time" data-reasoning-time>1.2s</time></div>`
    : "";
  return `<div class="demo-trace" data-demo-trace aria-label="${escapeHtml(summary)}"><button type="button" class="demo-trace-head" data-trace-toggle aria-expanded="true"><span class="demo-trace-head-icon" aria-hidden="true"><span class="demo-trace-check">${check}</span><span class="demo-trace-spin"></span></span><strong data-trace-summary>${escapeHtml(summary)}</strong><span class="demo-trace-chev" aria-hidden="true">${chevronDownSvg}</span></button><div class="demo-trace-body" data-trace-body>${reasoningRow}<ul class="demo-trace-list">${steps
    .map(
      (step, idx) =>
        `<li data-trace-step="${step.stepKey ?? idx}" data-step-state="done"><span class="demo-trace-icon" aria-hidden="true"><span class="demo-trace-box">${boxSvg}</span><span class="demo-trace-spin"></span></span><code>${escapeHtml(step.tool)}</code><span class="demo-step-copy"><span data-step-label>${escapeHtml(step.label)}</span>${step.result ? `<span class="demo-trace-result" data-step-result> → ${escapeHtml(step.result)}</span>` : ""}</span><time data-step-time>${escapeHtml(step.ms)}</time></li>`,
    )
    .join("")}</ul></div></div>`;
}

function renderGhostCursor(label: string): string {
  return `<div class="ai-cursor" data-ai-cursor aria-hidden="true"><svg viewBox="0 0 24 24"><path fill="currentColor" stroke="#fff" stroke-width="1.5" d="M5 3l14 9-6.5 1.5L10 20z"/></svg><span>${escapeHtml(label)}</span></div><div class="ai-viewfinder" data-ai-viewfinder aria-hidden="true"><i></i><i></i><i></i><i></i></div>`;
}

// Pixel-faithful DuoFlow Side Panel + realistic complex web apps (flagship X.com 100-post live mission first).
export function productDemo(locale: Locale): string {
  const en = locale === "en";
  const t = (zh: string, english: string) => (en ? english : zh);
  const csvRows = en
    ? [
        "Title,Price,Date,Status,URL",
        "75% Tri-mode Mechanical Keyboard,$59,2026-11-20,In stock,https://shop.example.com/item/101",
        "Ergonomic Standing Desk,$189,2026-11-19,In stock,https://shop.example.com/item/102",
        "27-inch 4K IPS Monitor,$269,2026-11-18,Pre-order,https://shop.example.com/item/103",
        "USB-C 140W GaN Charger,$45,2026-11-18,In stock,https://shop.example.com/item/104",
        "Thunderbolt 4 Dock 12-in-1,$139,2026-11-17,In stock,https://shop.example.com/item/105",
        "Wireless Vertical Mouse,$39,2026-11-17,In stock,https://shop.example.com/item/106",
        "Monitor Light Bar Pro,$49,2026-11-16,In stock,https://shop.example.com/item/107",
        "Low-Profile Desk Mat XL,$24,2026-11-16,In stock,https://shop.example.com/item/108",
        "Noise-Cancelling Headset,$159,2026-11-15,Low stock,https://shop.example.com/item/109",
        "Aluminum Laptop Stand,$32,2026-11-15,In stock,https://shop.example.com/item/110",
        "NVMe 2TB External SSD,$129,2026-11-14,In stock,https://shop.example.com/item/111",
        "1080p Autofocus Webcam,$64,2026-11-14,In stock,https://shop.example.com/item/112",
      ].join("\n")
    : [
        "标题,价格,发布时间,状态,详情链接",
        "机械键盘 75% 三模,¥399,2026-11-20,现货,https://shop.example.com/item/101",
        "人体工学升降桌,¥1299,2026-11-19,现货,https://shop.example.com/item/102",
        "4K 27寸 IPS 显示器,¥1899,2026-11-18,预售,https://shop.example.com/item/103",
        "140W 氮化镓多口充电器,¥299,2026-11-18,现货,https://shop.example.com/item/104",
        "雷电 4 十二合一扩展坞,¥899,2026-11-17,现货,https://shop.example.com/item/105",
        "无线垂直人体工学鼠标,¥249,2026-11-17,现货,https://shop.example.com/item/106",
        "屏幕挂灯 Pro 无频闪,¥329,2026-11-16,现货,https://shop.example.com/item/107",
        "超大号细面桌垫,¥129,2026-11-16,现货,https://shop.example.com/item/108",
        "主动降噪头戴耳机,¥1099,2026-11-15,库存紧张,https://shop.example.com/item/109",
        "铝合金散热笔记本支架,¥189,2026-11-15,现货,https://shop.example.com/item/110",
        "2TB 移动固态硬盘,¥859,2026-11-14,现货,https://shop.example.com/item/111",
        "1080p 自动对焦摄像头,¥399,2026-11-14,现货,https://shop.example.com/item/112",
      ].join("\n");
  const csvContent = `${csvRows}\n`;
  const researchReport = t(
    "# 本地 LLM 推理引擎对比报告（官网示例）\n\n- **vLLM**：高吞吐在线服务首选，PagedAttention 显存利用率高 [来源 1]\n- **SGLang**：复杂多轮与结构化输出加速明显，RadixAttention 复用前缀 [来源 2]\n- **llama.cpp / Ollama**：单机桌面与跨平台部署门槛最低，支持量化模型开箱即用 [来源 3]\n\n这是本地预设示例报告。\n",
    "# Local LLM Inference Engines Comparison (Website Example)\n\n- **vLLM**: Top choice for high-throughput serving with PagedAttention [Source 1]\n- **SGLang**: Strong prefix caching via RadixAttention for multi-turn & structured output [Source 2]\n- **llama.cpp / Ollama**: Lowest setup barrier for desktop & quantized local models [Source 3]\n\nThis is a local preset example report.\n",
  );
  const cssDiff = t(
    "/* 最小页面改造样式（官网示例） */\n.sidebar-ads, .sticky-banner { display: none !important; }\n.article-main { max-width: 820px; margin: 0 auto; }",
    "/* Minimal page restyle CSS (website example) */\n.sidebar-ads, .sticky-banner { display: none !important; }\n.article-main { max-width: 820px; margin: 0 auto; }",
  );
  const tableMarkdown = t(
    "| 接口 | 套餐 | RPM | 突发上限 |\n| --- | --- | --- | --- |\n| `/v1/chat` | Free | 60 | 10/s |\n| `/v1/chat` | Pro | 1,200 | 80/s |\n| `/v1/batch` | Enterprise | 6,000 | 300/s |",
    "| Endpoint | Tier | RPM | Burst |\n| --- | --- | --- | --- |\n| `/v1/chat` | Free | 60 | 10/s |\n| `/v1/chat` | Pro | 1,200 | 80/s |\n| `/v1/batch` | Enterprise | 6,000 | 300/s |",
  );
  const compareSummary = t(
    "跨页对比结论（官网示例）：方案 B 综合性价比最高（¥199/月，含团队协作与 API），方案 A 适合个人轻量试用，方案 C 仅在需要私有部署时考虑。",
    "Cross-tab comparison summary (website example): Plan B offers the best overall value ($29/mo with team sync & API), Plan A fits solo light usage, and Plan C is only needed for private hosting.",
  );
  const demoXPostsCsv = [
    "Rank,Author,Timestamp,URL,Likes,Reposts,Views,Text",
    '1,@novaorbit,14h,https://x.com/novaorbit/status/1000000000000000001,"162K","14K","4.8M","Orbital flight telemetry confirms smooth guidance across all four booster grid fins."',
    '2,@novaorbit,14h,https://x.com/novaorbit/status/1000000000000000002,"52K","5.1K","2.7M","Sunrise shockwave capture from Pad B coastal tracking cameras."',
    '3,@novaorbit,16h,https://x.com/novaorbit/status/1000000000000000003,"52K","6.9K","3.8M","Public telemetry archive for Flight 8 is now open for independent verification."',
    '4,@novaorbit,Nov 16,https://x.com/novaorbit/status/1000000000000000004,"48K","6.3K","5.3M","Tower arms catch Booster 42 cleanly on final approach (Pinned)"',
    '5,@novaorbit,16h,https://x.com/novaorbit/status/1000000000000000005,"11K","1K","1.9M","Next static-fire window opens Thursday at 14:00 UTC."',
    '6,@novaorbit,3d,https://x.com/novaorbit/status/1000000000000000006,"286K","37K","24.1M","Autonomous robotics line completed 1,000 continuous battery-sorting cycles."',
    '7,@novaorbit,4d,https://x.com/novaorbit/status/1000000000000000007,"241K","29K","19.8M","All-weather vision navigation finished a 400 km coastal night trial with zero handoffs."',
    '8,@novaorbit,5d,https://x.com/novaorbit/status/1000000000000000008,"365K","49K","33.9M","Building open, reusable orbital transport makes deep-space science accessible."',
  ].join("\n");
  const demoXPostsCsvContent = `${demoXPostsCsv}\n`;

  const xhsMoodboardCsv = buildXhsMoodboardCsv(locale);

  const scenarios = [
    {
      key: "xhs",
      label: t("小红书精选情绪板", "REDnote moodboard"),
      badge: "HOT",
      symbol: "write" as const,
      address: "xiaohongshu.com / explore",
      tabBadge: "xiaohongshu.com/explore",
      permission: t("自动执行", "Automatic"),
      title: t("小红书视觉筛图与情绪板重构", "REDnote visual curation & moodboard"),
      activityPhase: t("已完成", "Completed"),
      activityDetail: t(
        "已精选 20 组灵感 · 过滤 14 条软广并重排情绪板",
        "Curated 20 looks · Filtered 14 ads & arranged moodboard",
      ),
      activityTime: "13s",
      reasoning: t(
        "任务拆解：① 接管当前小红书「发现」瀑布流并逐屏扫描封面构图与标题；② 剔除软广、促销赞助与低质水贴；③ 提取 20 组高质感极简穿搭与胶片人像，实时收纳并原地重排为情绪板画廊；④ 导出结构化清单 CSV。",
        "Plan: 1) Scan the Explore masonry feed for editorial minimalist & film portrait aesthetics; 2) Strip sponsored ads & off-topic noise; 3) Curate 20 top looks into an in-place FLIP moodboard; 4) Export structured CSV.",
      ),
      prompt: t(
        "帮我刷完小红书首页，筛出 20 组高质感极简穿搭与胶片人像灵感，去掉广告和水贴，现场拼成情绪板并导出清单。",
        "Scan this feed, curate 20 editorial minimalist fashion & film portrait looks, strip ads & noise, arrange a live moodboard, and export CSV.",
      ),
      page: renderXhsMockPage(locale, renderGhostCursor(PRODUCT_NAME)),
      answer: `${renderTrace(
        [
          {
            tool: "scan_feed",
            label: t("视觉扫描瀑布流封面构图与标签", "Visual-scan feed covers & metadata"),
            result: t("遍历 56 条笔记 · 识别 14 条广告/水贴", "56 notes scanned · 14 ads flagged"),
            ms: "4.6s",
          },
          {
            tool: "curate_looks",
            label: t("筛选高质感穿搭/胶片人像并收集", "Filter & collect top 20 looks"),
            result: t("20 / 20 组已收纳 · 均分 9.5", "20 / 20 curated · avg 9.5"),
            ms: "5.8s",
          },
          {
            tool: "arrange_moodboard",
            label: t("隐藏广告并原地 FLIP 重排精选画廊", "Hide ads & FLIP-arrange moodboard"),
            result: t("页面已重构为 3 列情绪板", "Live 3-column moodboard ready"),
            ms: "1.4s",
          },
        ],
        t("已执行 3 步 · 13s", "3 steps · 13s"),
        t(
          "任务拆解：① 接管当前小红书「发现」瀑布流并逐屏扫描封面构图与标题；② 剔除软广、促销赞助与低质水贴；③ 提取 20 组高质感极简穿搭与胶片人像，实时收纳并原地重排为情绪板画廊；④ 导出结构化清单 CSV。",
          "Plan: 1) Scan the Explore masonry feed for editorial minimalist & film portrait aesthetics; 2) Strip sponsored ads & off-topic noise; 3) Curate 20 top looks into an in-place FLIP moodboard; 4) Export structured CSV.",
        ),
      )}<div class="demo-final-answer" data-demo-final><h3>${t("已精选 20 组高质感灵感，并原地拼好情绪板。", "20 editorial looks curated into a live moodboard.")}</h3><ol><li>${t("<strong>极简穿搭（11 组）</strong>：燕麦大衣、Clean Fit 白衬衫、静奢羊绒针织，低饱和大地色系占比最高。", "<strong>Minimalist Fashion (11)</strong>: Oatmeal coats, Clean Fit layering, quiet-luxury cashmere palettes.")}</li><li>${t("<strong>胶片人像（9 组）</strong>：Portra 400 阴天海边、美术馆黑白光影、理光 GR3 蓝调扫街与百叶窗丁达尔光。", "<strong>Film Portraits (9)</strong>: Portra 400 coastal tones, gallery monochrome geometry, Ricoh GR3 blue hour.")}</li><li>${t("<strong>噪音清理</strong>：已自动识别并隐藏 14 条促销广告、赞助推广与无关水贴，可点击页面顶部按钮随时切回原瀑布流。", "<strong>Noise stripped</strong>: Auto-hid 14 sponsored ads & off-topic posts. Toggle original feed anytime on the page.")}</li></ol><p class="demo-grounding">${t("点击下方下载精选清单，或在左侧页面点击「看原瀑布流」体验原地 FLIP 重排切换。", "Download the curated list below, or click “Original feed” on the left to toggle the live FLIP layout.")}</p><button type="button" class="demo-file" data-download-checklist data-filename="duoflow-xhs-moodboard-20.csv" data-mime="text/csv;charset=utf-8" data-content="${escapeHtml(xhsMoodboardCsv)}">${icon("write")}<span>${t("下载 duoflow-xhs-moodboard-20.csv", "Download duoflow-xhs-moodboard-20.csv")}</span>${arrow}</button></div>`,
    },
    {
      key: "xcollect",
      label: t("X 刷推采集 100 条", "X.com 100-post scrape"),
      symbol: "act" as const,
      address: "x.com / home",
      tabBadge: "x.com/home",
      permission: t("按需确认", "Ask as needed"),
      title: t("X.com 自动搜索与滚动采集", "X.com search & scroll capture"),
      activityPhase: t("已完成", "Completed"),
      activityDetail: t(
        "已采集 100 / 100 条并导出 CSV",
        "Collected 100 / 100 posts & exported CSV",
      ),
      activityTime: "38s",
      reasoning: t(
        "任务拆解：① 在当前 X.com 首页定位搜索框并键入 @novaorbit；② 点击下拉结果跳转至主页；③ 持续自动滚动时间线、提取文本与互动指标并按帖子 ID 去重至 100 条；④ 聚类话题并生成 UTF-8 BOM CSV。",
        "Plan: 1) Locate Search on x.com/home and type @novaorbit; 2) Open profile; 3) Auto-scroll timeline and deduplicate 100 posts with engagement metrics; 4) Cluster themes & export UTF-8 BOM CSV.",
      ),
      prompt: t(
        "帮我搜集 Nova Orbit Labs（@novaorbit）最新的 100 条帖子，按互动量整理核心话题，并导出成 CSV 文件。",
        "Collect the latest 100 posts from Nova Orbit Labs (@novaorbit), summarize top themes by engagement, and export a CSV.",
      ),
      page: `<div class="mock-webapp mock-x-app" data-magic-stage="xcollect">
        ${renderGhostCursor(PRODUCT_NAME)}
        <div class="mock-x-layout">
          <aside class="mock-x-rail" aria-hidden="true">
            <span class="mock-x-brand">${xLogoSvg}</span>
            <span class="mock-x-nav is-active" data-x-nav="home"><svg viewBox="0 0 24 24"><path d="M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z"/></svg></span>
            <span class="mock-x-nav" data-x-nav="search">${xSearchSvg}</span>
            <span class="mock-x-nav has-badge"><svg viewBox="0 0 24 24"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9m-4.27 13a2 2 0 0 1-3.46 0"/></svg><i>3</i></span>
            <span class="mock-x-nav">${xBookmarkSvg}</span>
            <span class="mock-x-nav" data-x-nav="profile"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 20c1.5-4 5-6 8-6s6.5 2 8 6"/></svg></span>
            <span class="mock-x-post-fab">+</span>
          </aside>
          <div class="mock-x-center">
            <div class="mock-x-home-view" data-x-view="home">
              <div class="mock-x-tabs" aria-hidden="true"><span class="is-on">${t("为你推荐", "For you")}</span><span>${t("正在关注", "Following")}</span></div>
              <div class="mock-x-composer-strip" aria-hidden="true">
                <span class="mock-x-avatar av-me">ME</span>
                <span class="mock-x-composer-ph">${t("有什么新鲜事？！", "What is happening?!")}</span>
                <span class="mock-x-post-btn">${t("发布", "Post")}</span>
              </div>
              <div class="mock-x-feed">
                <article class="mock-x-tweet">
                  <span class="mock-x-avatar av-pg">HL</span>
                  <div class="mock-x-tweet-body">
                    <div class="mock-x-tweet-head"><strong>Hannah Lin</strong>${xVerifiedSvg}<span>@hannahlin_dev · 42m</span></div>
                    <p>${t("最好的开发者工具，不是替代你思考，而是把枯燥的机械点击与复制粘贴全部接走。", "The best developer tools don’t replace your thinking—they take over every tedious click and copy-paste.")}</p>
                    ${renderXMetrics("412", "1.8K", "14.2K", "1.1M")}
                  </div>
                </article>
                <article class="mock-x-tweet">
                  <span class="mock-x-avatar av-ak">MC</span>
                  <div class="mock-x-tweet-body">
                    <div class="mock-x-tweet-head"><strong>Marcus Chen</strong>${xVerifiedSvg}<span>@mchen_systems · 2h</span></div>
                    <p>${t("浏览器原生 Agent 正在成为新一代工作台：你的登录态、标签页与真实工作上下文全在里面。", "Browser-native agents are quietly becoming the new workspace—your auth, tabs, and real context are already there.")}</p>
                    ${renderXMetrics("928", "4.3K", "31.5K", "2.8M")}
                  </div>
                </article>
                <article class="mock-x-tweet">
                  <span class="mock-x-avatar av-dev">BP</span>
                  <div class="mock-x-tweet-body">
                    <div class="mock-x-tweet-head"><strong>Browser Platform Notes</strong>${xVerifiedSvg}<span>@BrowserPlatform · 4h</span></div>
                    <p>${t("Side Panel API + MV3 让扩展能够与网页同屏协作，同时保持清晰可控的本地权限边界。", "Side Panel API + MV3 lets extensions collaborate beside any web page with clean local boundaries.")}</p>
                    ${renderXMetrics("184", "690", "5.4K", "420K")}
                  </div>
                </article>
                <article class="mock-x-tweet">
                  <span class="mock-x-avatar av-pg">EP</span>
                  <div class="mock-x-tweet-body">
                    <div class="mock-x-tweet-head"><strong>Elena Park</strong>${xVerifiedSvg}<span>@elenapark_ai · 6h</span></div>
                    <p>${t("把可复用的浏览器操作沉淀成 Skill，比每次从零写爬虫脚本省心太多了，还能直接复用你自己的模型。", "Turning repetitive browser tasks into reusable Skills beats writing one-off scrapers—especially with BYOK models.")}</p>
                    ${renderXMetrics("246", "1.1K", "8.7K", "690K")}
                  </div>
                </article>
              </div>
            </div>
            <div class="mock-x-profile-view" data-x-view="profile" hidden>
              <div class="mock-x-hud" data-x-hud>
                <span class="mock-x-hud-dot" aria-hidden="true"></span>
                <strong data-x-hud-text>${t("正在滚动采集 · 0 / 100 条", "Scrolling & collecting · 0 / 100")}</strong>
                <span class="mock-x-hud-pct" data-x-hud-pct>0%</span>
              </div>
              <div class="mock-x-prof-topbar"><span>←</span><div><strong>Nova Orbit Labs ${xVerifiedSvg}</strong><small>12.4K ${t("帖子", "posts")}</small></div></div>
              <div class="mock-x-scroll-viewport">
                <div class="mock-x-feed-track" data-x-track>
                  <div class="mock-x-banner" aria-hidden="true"><img class="mock-x-banner-img" src="/assets/demo-x-banner.svg" alt="" width="600" height="200"></div>
                  <div class="mock-x-prof-meta">
                    <div class="mock-x-prof-row"><span class="mock-x-avatar av-elon is-lg"><img class="mock-x-avatar-img" src="/assets/demo-x-avatar.svg" alt="Nova Orbit Labs" width="56" height="56"></span><div class="mock-x-prof-btns"><span class="mock-x-icon-btn">⋯</span><span class="mock-x-follow-btn">${t("正在关注", "Following")}</span></div></div>
                    <div class="mock-x-prof-name"><strong>Nova Orbit Labs</strong>${xVerifiedSvg}<span class="x-mini-badge">${xLogoSvg}</span></div>
                    <span class="mock-x-handle">@novaorbit</span>
                    <p class="mock-x-bio"><span class="mock-x-link">novaorbit.example</span> · Joined June 2021</p>
                    <div class="mock-x-stats"><span><b>142</b> ${t("正在关注", "Following")}</span><span><b>4.8M</b> ${t("关注者", "Followers")}</span></div>
                  </div>
                  <div class="mock-x-tabs is-profile" aria-hidden="true"><span class="is-on">${t("帖子", "Posts")}</span><span>${t("回复", "Replies")}</span><span>${t("亮点", "Highlights")}</span><span>${t("媒体", "Media")}</span></div>
                  <article class="mock-x-tweet" data-x-post="0">
                    <span class="mock-x-avatar av-elon"><img class="mock-x-avatar-img" src="/assets/demo-x-avatar.svg" alt="" width="32" height="32"></span>
                    <div class="mock-x-tweet-body">
                      <span class="mock-x-pinned">${t("置顶帖子", "Pinned")}</span>
                      <div class="mock-x-tweet-head"><strong>Nova Orbit Labs</strong>${xVerifiedSvg}<span>@novaorbit · Nov 16</span><em class="x-cap-tag">#01 ✓</em></div>
                      <p>Tower arms catch Booster 42 cleanly on final approach</p>
                      <div class="mock-x-quote" aria-hidden="true"><strong>Flight Ops</strong><span>@NovaFlightOps · Nov 16</span><p>Onboard camera view — Booster 42 descending into the launch tower catch rails</p><div class="mock-x-video-thumb"><img src="/assets/demo-x-launch-thumb.svg" alt="" width="400" height="225"><span class="mock-x-play-pill">▶</span></div></div>
                      ${renderXMetrics("9K", "6.3K", "48K", "5.3M")}
                    </div>
                  </article>
                  <article class="mock-x-tweet" data-x-post="1">
                    <span class="mock-x-avatar av-elon"><img class="mock-x-avatar-img" src="/assets/demo-x-avatar.svg" alt="" width="32" height="32"></span>
                    <div class="mock-x-tweet-body">
                      <div class="mock-x-tweet-head"><strong>Nova Orbit Labs</strong>${xVerifiedSvg}<span>@novaorbit · 14h</span><em class="x-cap-tag">#14 ✓</em></div>
                      <p>Orbital flight telemetry confirms smooth guidance across all four booster grid fins.</p>
                      <div class="mock-x-quote" aria-hidden="true"><strong>Propulsion Team</strong><span>@NovaPropulsion · 15h</span><p>Thermal tiles held steady through peak re-entry heating with zero tile loss.</p></div>
                      ${renderXMetrics("4.7K", "14K", "162K", "4.8M")}
                    </div>
                  </article>
                  <article class="mock-x-tweet" data-x-post="2">
                    <span class="mock-x-avatar av-elon"><img class="mock-x-avatar-img" src="/assets/demo-x-avatar.svg" alt="" width="32" height="32"></span>
                    <div class="mock-x-tweet-body">
                      <div class="mock-x-tweet-head"><strong>Nova Orbit Labs</strong>${xVerifiedSvg}<span>@novaorbit · 14h</span><em class="x-cap-tag">#28 ✓</em></div>
                      <p>Sunrise shockwave capture from Pad B coastal tracking cameras.</p>
                      <div class="mock-x-quote" aria-hidden="true"><strong>Coastal Optics</strong><span>@CoastalOptics · 18h</span><p>High-speed telephoto frames from 12 km south of Pad B this morning.</p></div>
                      ${renderXMetrics("2.2K", "5.1K", "52K", "2.7M")}
                    </div>
                  </article>
                  <article class="mock-x-tweet" data-x-post="3">
                    <span class="mock-x-avatar av-elon"><img class="mock-x-avatar-img" src="/assets/demo-x-avatar.svg" alt="" width="32" height="32"></span>
                    <div class="mock-x-tweet-body">
                      <div class="mock-x-tweet-head"><strong>Nova Orbit Labs</strong>${xVerifiedSvg}<span>@novaorbit · 16h</span><em class="x-cap-tag">#43 ✓</em></div>
                      <p>Public telemetry archive for Flight 8 is now open for independent verification.</p>
                      <div class="mock-x-quote" aria-hidden="true"><strong>Open Telemetry</strong><span>@OpenTelemetryLab · 19h</span><p>Full CSV & Parquet sensor logs published under CC-BY-4.0 for university labs.</p></div>
                      ${renderXMetrics("3.4K", "6.9K", "52K", "3.8M")}
                    </div>
                  </article>
                  <article class="mock-x-tweet" data-x-post="4">
                    <span class="mock-x-avatar av-elon"><img class="mock-x-avatar-img" src="/assets/demo-x-avatar.svg" alt="" width="32" height="32"></span>
                    <div class="mock-x-tweet-body">
                      <div class="mock-x-tweet-head"><strong>Nova Orbit Labs</strong>${xVerifiedSvg}<span>@novaorbit · 16h</span><em class="x-cap-tag">#61 ✓</em></div>
                      <p>Next static-fire window opens Thursday at 14:00 UTC.</p>
                      <div class="mock-x-quote" aria-hidden="true"><strong>Range Control</strong><span>@RangeWeather · 16h</span><p>Coastal winds forecasted at 8 kt with clear visibility through 18:00 UTC.</p></div>
                      ${renderXMetrics("894", "1K", "11K", "1.9M")}
                    </div>
                  </article>
                  <article class="mock-x-tweet" data-x-post="5">
                    <span class="mock-x-avatar av-elon"><img class="mock-x-avatar-img" src="/assets/demo-x-avatar.svg" alt="" width="32" height="32"></span>
                    <div class="mock-x-tweet-body">
                      <div class="mock-x-tweet-head"><strong>Nova Orbit Labs</strong>${xVerifiedSvg}<span>@novaorbit · 3d</span><em class="x-cap-tag">#78 ✓</em></div>
                      <p>Autonomous robotics line completed 1,000 continuous battery-sorting cycles.</p>
                      ${renderXMetrics("11.4K", "37K", "286K", "24.1M")}
                    </div>
                  </article>
                  <article class="mock-x-tweet" data-x-post="6">
                    <span class="mock-x-avatar av-elon"><img class="mock-x-avatar-img" src="/assets/demo-x-avatar.svg" alt="" width="32" height="32"></span>
                    <div class="mock-x-tweet-body">
                      <div class="mock-x-tweet-head"><strong>Nova Orbit Labs</strong>${xVerifiedSvg}<span>@novaorbit · 4d</span><em class="x-cap-tag">#92 ✓</em></div>
                      <p>All-weather vision navigation finished a 400 km coastal night trial with zero handoffs.</p>
                      ${renderXMetrics("9.8K", "29K", "241K", "19.8M")}
                    </div>
                  </article>
                  <article class="mock-x-tweet" data-x-post="7">
                    <span class="mock-x-avatar av-elon"><img class="mock-x-avatar-img" src="/assets/demo-x-avatar.svg" alt="" width="32" height="32"></span>
                    <div class="mock-x-tweet-body">
                      <div class="mock-x-tweet-head"><strong>Nova Orbit Labs</strong>${xVerifiedSvg}<span>@novaorbit · 5d</span><em class="x-cap-tag">#100 ✓</em></div>
                      <p>Building open, reusable orbital transport makes deep-space science accessible.</p>
                      ${renderXMetrics("14.1K", "49K", "365K", "33.9M")}
                    </div>
                  </article>
                </div>
              </div>
            </div>
          </div>
          <aside class="mock-x-sidebar" aria-hidden="true">
            <div class="mock-x-search-wrap">
              <div class="mock-x-search-box" data-x-search>${xSearchSvg}<span data-x-search-text>${t("搜索", "Search")}</span><i class="x-caret" data-x-caret hidden></i></div>
              <div class="mock-x-dropdown" data-x-dropdown hidden>
                <div class="mock-x-result-item" data-x-result-item>
                  <span class="mock-x-avatar av-elon"><img class="mock-x-avatar-img" src="/assets/demo-x-avatar.svg" alt="" width="32" height="32"></span>
                  <div class="mock-x-result-meta"><strong>Nova Orbit Labs ${xVerifiedSvg}</strong><span>@novaorbit · 4.8M</span></div>
                  <span class="mock-x-enter-hint">↵</span>
                </div>
              </div>
            </div>
            <div class="mock-x-trend-card">
              <h4>${t("有什么新鲜事", "What’s happening")}</h4>
              <div><small>Aerospace · Trending</small><strong>Booster 42 Catch</strong><span>184K posts</span></div>
              <div><small>AI · Trending</small><strong>Open Telemetry</strong><span>92.4K posts</span></div>
              <div><small>Tech · Trending</small><strong>Browser Agents</strong><span>41.2K posts</span></div>
            </div>
          </aside>
        </div>
      </div>`,
      answer: `${renderTrace(
        [
          {
            stepKey: "search",
            tool: "search_x",
            label: t("在 X 搜索框输入 @novaorbit", "Type @novaorbit in Search"),
            result: t("已打开 @novaorbit 主页", "Opened @novaorbit profile"),
            ms: "4.8s",
          },
          {
            stepKey: "scroll",
            tool: "scroll_collect",
            label: t("持续滚动时间线提取帖子", "Auto-scroll & extract posts"),
            result: t("去重采集 100 / 100 条", "100 / 100 deduplicated"),
            ms: "27.8s",
          },
          {
            stepKey: "export",
            tool: "export_csv",
            label: t("聚类互动热点并写入 CSV", "Cluster themes & write CSV"),
            result: t("UTF-8 BOM 已生成", "UTF-8 BOM ready"),
            ms: "1.8s",
          },
        ],
        t("已执行 3 步 · 38s", "3 steps · 38s"),
        t(
          "先在 X.com 右侧搜索框定位 @novaorbit 并进入主页，再持续自动滚动提取互动指标、按帖子 ID 去重至 100 条，最后聚类高频话题并导出 CSV。",
          "Locate Search on x.com/home to open @novaorbit, auto-scroll to capture & deduplicate 100 posts with metrics, then cluster themes & export CSV.",
        ),
      )}<div class="demo-final-answer" data-demo-final><h3>${t("已完成 @novaorbit 最新 100 条帖子采集与归纳。", "Collected & analyzed @novaorbit’s latest 100 posts.")}</h3><ol><li>${t("高频话题：轨道回收与发射（34%）、遥测与视觉导航（31%）、自动化产线进展（25%）。", "Top themes: Booster Recovery & Launch (34%), Telemetry & Vision Nav (31%), Robotics Line (25%).")}</li><li>${t("近期高互动帖：Booster 42 发射塔捕获（5.3M 浏览）、飞行遥测数据公开（4.8M 浏览）。", "Top recent posts: Booster 42 tower catch (5.3M views), Flight 8 telemetry release (4.8M views).")}</li></ol><p class="demo-grounding">${t("点击下方按钮下载示例 CSV 文件（本地虚构演示数据，不发起网络请求）。", "Click below to download the sample CSV (fictional local demo data; no live network requests).")} </p><button type="button" class="demo-file" data-download-checklist data-filename="novaorbit-sample-posts.csv" data-mime="text/csv;charset=utf-8" data-content="${escapeHtml(demoXPostsCsvContent)}">${icon("write")}<span>${t("下载 novaorbit-sample-posts.csv", "Download novaorbit-sample-posts.csv")}</span>${arrow}</button></div>`,
    },
    {
      key: "teach",
      label: t("教我做一遍", "Teach me once"),
      symbol: "act" as const,
      address: "oa.example.com / erp / timesheet / 2026-w47",
      tabBadge: "oa.example.com",
      permission: t("按需确认", "Ask as needed"),
      title: t("演示学技能 · 工时提报", "Teach a skill · Timesheet"),
      activityPhase: t("等待确认", "Awaiting approval"),
      activityDetail: t("已填好工时，等待你确认提交", "Timesheet filled, waiting for approval"),
      activityTime: "4s",
      prompt: t(
        `用刚才学会的工时提报技能，帮我把这周工时填了：项目填 ${PRODUCT_NAME}，周一到周五每天 8 小时，填完先别点最终提交让我确认。`,
        `Use the timesheet skill I just taught you: set project to ${PRODUCT_NAME}, 8h/day Mon–Fri, and ask before final submit.`,
      ),
      page: `<div class="mock-webapp mock-erp" data-magic-stage="teach">
        ${renderGhostCursor(PRODUCT_NAME)}
        <div class="mock-webapp-bar"><strong>${t("Workday ERP · 工时分摊", "Workday ERP · Timesheet")}</strong><span class="mock-tag">RD-CORE</span><span class="mock-tag">2026 W47</span><span class="demo-page-state" data-demo-page-status>${t("尚未提交", "Not submitted")}</span></div>
        <div class="mock-erp-subbar" aria-hidden="true"><span>${t("项目编号", "Code")}: <code>PRJ-DF-09</code></span><span>${t("审批链", "Approver")}: <b>@TechLead</b></span><span class="mock-skill-pill">${t("技能匹配 100%", "Skill matched")}</span></div>
        <div class="mock-webapp-body">
          <div class="mock-form-header"><div><span class="demo-document-kicker">${t("已录制技能 · 4 个语义步骤 · 参数化回放", "LEARNED SKILL · 4 SEMANTIC STEPS")}</span><h3>${t("每周研发工时与成本分摊", "Weekly R&D timesheet")}</h3></div><div class="mock-total-badge"><small>${t("本周累计", "Total")}</small><strong data-live-hours>40h</strong></div></div>
          <div class="mock-week-grid" aria-hidden="true">
            <div data-day-cell="0"><span>${t("周一", "Mon")}</span><em class="mock-task-chip">${t("核心研发", "Core")}</em><strong>8h</strong></div>
            <div data-day-cell="1"><span>${t("周二", "Tue")}</span><em class="mock-task-chip">${t("核心研发", "Core")}</em><strong>8h</strong></div>
            <div data-day-cell="2"><span>${t("周三", "Wed")}</span><em class="mock-task-chip">${t("核心研发", "Core")}</em><strong>8h</strong></div>
            <div data-day-cell="3"><span>${t("周四", "Thu")}</span><em class="mock-task-chip">${t("核心研发", "Core")}</em><strong>8h</strong></div>
            <div data-day-cell="4"><span>${t("周五", "Fri")}</span><em class="mock-task-chip">${t("核心研发", "Core")}</em><strong>8h</strong></div>
          </div>
          <dl class="demo-page-fields"><div><dt>${t("归属项目", "Project")}</dt><dd>${PRODUCT_NAME} · PRJ-DF-09</dd></div><div><dt>${t("本周工时", "Weekly hours")}</dt><dd data-demo-field-state>${t("周一至周五 · 40 小时", "Mon–Fri · 40h")}</dd></div></dl>
          <div class="mock-form-footer"><span class="demo-selection-label">${t("表单示例，不连接真实系统", "Example form, disconnected from real systems")}</span><div class="mock-btn-group"><span class="mock-btn-muted">${t("保存草稿", "Draft")}</span><span class="mock-submit-ghost" data-target-submit>${t("确认提交", "Submit timesheet")}</span></div></div>
        </div>
      </div>`,
      answer: `${renderTrace(
        [
          {
            tool: "skill_match",
            label: t("检索已录制技能库", "Match learned skills"),
            result: t("命中 weekly-timesheet（4 步）", "Matched weekly-timesheet"),
            ms: "42ms",
          },
          {
            tool: "fill_fields",
            label: t("填入项目编码与周一至周五工时", "Fill project code & Mon–Fri 8h"),
            result: t("累计 40h 已校对", "40h verified"),
            ms: "185ms",
          },
          {
            tool: "click_commit",
            label: t("触发最终提交按钮", "Click Submit timesheet"),
            result: t("已拦截，等待人工批准", "Paused for approval"),
            ms: "—",
          },
        ],
        t("已执行 2 步 · 等待确认", "2 steps run · Awaiting approval"),
        t(
          "检测到当前位于 ERP 工时页，匹配到用户此前演示录制的「每周工时提报」技能；将按参数填好 5 天 × 8h，并在点击最终提交前暂停请求确认。",
          "Detected ERP timesheet page and matched the learned weekly-timesheet skill; filling 5×8h and pausing before final submit for user confirmation.",
        ),
      )}<div class="demo-final-answer" data-demo-final><p data-demo-action-description>${t("已按学会的技能填好本周工时。点击最终提交前，需要你的确认。", "Timesheet filled using your learned skill. Submitting needs your approval.")}</p><section class="demo-approval" data-demo-approval aria-labelledby="demo-approval-title-teach"><h3 id="demo-approval-title-teach">${shieldIcon}${t("Agent 请求权限", "Agent requests permission")}</h3><strong>${t("提交本周工时表", "Submit weekly timesheet")}</strong><dl><div><dt>${t("目标元素", "Target")}</dt><dd>${t("“确认提交”按钮", "“Submit timesheet” button")}</dd></div><div><dt>${t("填写内容", "Values")}</dt><dd>${PRODUCT_NAME} · ${t("40 小时", "40h")}</dd></div></dl><p>${t("拒绝后不会提交。此处只改变官网示例状态。", "Rejecting leaves it unsubmitted. These controls only update this website example.")}</p><div class="demo-approval-actions"><button type="button" data-demo-decision="reject">${t("拒绝", "Reject")}</button><button type="button" data-demo-decision="approve">${t("批准并继续", "Approve and continue")}</button></div></section><p class="demo-decision-result" data-demo-decision-result tabindex="-1" hidden></p></div>`,
    },
    {
      key: "overlay",
      label: t("改造当前页面", "Restyle this page"),
      symbol: "sliders" as const,
      address: "docs.example.com / enterprise / api-quotas",
      tabBadge: "docs.example.com",
      permission: t("按需确认", "Ask as needed"),
      title: t("实时重构网页界面", "Live page restyle"),
      activityPhase: t("已完成", "Completed"),
      activityDetail: t("已隐藏广告并注入功能按钮", "Clutter hidden & button injected"),
      activityTime: "1s",
      prompt: t(
        "帮我改造当前页面：隐藏右侧推荐栏和底部悬浮横幅，把正文区拉宽居中，并在表格右上角加一个「复制为 Markdown」按钮。",
        "Restyle this page: hide the right sidebar and sticky banner, widen and center the article, and add a 'Copy as Markdown' button to the table.",
      ),
      page: `<div class="mock-webapp mock-portal" data-magic-stage="overlay">
        ${renderGhostCursor(PRODUCT_NAME)}
        <div class="mock-webapp-bar"><strong>${t("企业开放平台文档", "Enterprise API Docs")}</strong><span class="mock-tag">v2.4</span><span class="mock-nav-pills" aria-hidden="true"><i>${t("指南", "Guides")}</i><i class="is-on">${t("配额", "Quotas")}</i><i>SDK</i></span></div>
        <div class="mock-webapp-body">
          <div data-demo-page-before>
            <div class="mock-portal-three">
              <aside class="mock-doc-tree" aria-hidden="true"><span>${t("目录", "DOCS")}</span><i>${t("快速开始", "Quickstart")}</i><i class="is-on">${t("限流配额", "Rate Quotas")}</i><i>Webhooks</i><i>OAuth 2.0</i></aside>
              <div class="mock-portal-main">
                <span class="demo-document-kicker">${t("改造前 · 正文被广告挤压", "BEFORE · SQUEEZED BY CLUTTER")}</span>
                <h3>${t("接口限流配额表", "API Rate Quotas")}</h3>
                <div class="mock-mini-grid is-four"><div><span>Endpoint</span><span>Tier</span><span>RPM</span><span>Burst</span></div><div><span>/v1/chat</span><span>Free</span><span>60</span><span>10/s</span></div><div><span>/v1/chat</span><span>Pro</span><span>1,200</span><span>80/s</span></div><div><span>/v1/batch</span><span>Ent</span><span>6,000</span><span>300/s</span></div></div>
              </div>
              <aside class="mock-ad-rail" aria-hidden="true"><span>AD</span><strong>${t("限时 3 折", "70% OFF")}</strong><small>${t("云服务器促销 & 扫码领资料", "Promo sidebar & QR clutter")}</small></aside>
            </div>
            <div class="mock-sticky-ad" aria-hidden="true">${t("🔥 底部悬浮广告横幅：立即升级年度会员（遮挡表格底部）", "🔥 Sticky promo banner blocking bottom of table")}</div>
            <span class="demo-selection-label">${t("发送右侧指令，看 DuoFlow 实时切除广告并注入功能按钮", "Send the prompt to watch DuoFlow strip clutter & inject a live button")}</span>
          </div>
          <div data-demo-page-after hidden>
            <div class="mock-portal-clean">
              <div class="mock-clean-head">
                <div><span class="demo-document-kicker">${t("已注入覆盖层 · 广告已清除 · 820px 居中", "LIVE OVERLAY · CLUTTER REMOVED · 820PX")}</span><h3>${t("接口限流配额表", "API Rate Quotas")}</h3></div>
                <button type="button" class="demo-mock-injected-btn" data-injected-md-copy data-md="${escapeHtml(tableMarkdown)}">${t("复制为 Markdown", "Copy as Markdown")}</button>
              </div>
              <div class="mock-mini-grid is-four is-clean"><div><span>Endpoint</span><span>Tier</span><span>RPM</span><span>Burst</span></div><div><span><code>/v1/chat</code></span><span>Free</span><span>60</span><span>10/s</span></div><div><span><code>/v1/chat</code></span><span>Pro</span><span>1,200</span><span>80/s</span></div><div><span><code>/v1/batch</code></span><span>Enterprise</span><span>6,000</span><span>300/s</span></div></div>
              <div class="mock-toast" data-injected-toast hidden>${t("✓ 已将上方 4 列配额表复制为 Markdown！", "✓ Copied 4-column table as Markdown!")}</div>
              <mark>${t("试试直接点击上方蓝色的「复制为 Markdown」按钮——注入的功能真实可用。", "Try clicking the injected 'Copy as Markdown' button above—it really works.")}</mark>
            </div>
          </div>
        </div>
      </div>`,
      answer: `${renderTrace(
        [
          {
            tool: "page_snapshot",
            label: t("扫描文档页 DOM 结构", "Inspect docs DOM tree"),
            result: t("定位 2 处广告与 4 列表格", "Found 2 ads & 4-col table"),
            ms: "96ms",
          },
          {
            tool: "inject_overlay",
            label: t("注入覆盖样式与导出按钮", "Inject CSS & export button"),
            result: t("已隐藏广告并挂载按钮", "Clutter hidden & mounted"),
            ms: "38ms",
          },
        ],
        t("已执行 2 步 · 134ms", "2 steps · 134ms"),
        t(
          "先读取当前文档页 DOM，识别挤压正文的右侧广告栏与底部横幅，再通过非破坏性覆盖层隐藏干扰项、拉宽正文至 820px 并挂载 Markdown 复制按钮。",
          "Inspect the docs DOM to isolate the ad rail and sticky banner, then apply a non-destructive overlay widening the article to 820px and mounting a Markdown copy button.",
        ),
      )}<div class="demo-final-answer" data-demo-final><h3>${t("已完成页面改造并实时预览。", "Page restyle applied for live preview.")}</h3><ol><li>${t("隐藏右侧推荐栏与底部悬浮横幅。", "Hid right recommendation sidebar and sticky bottom banner.")}</li><li>${t("正文宽度扩展至 820px 并居中排版。", "Widened and centered the main reading column to 820px.")}</li><li>${t("在表格右上角注入「复制为 Markdown」按钮。", "Injected a 'Copy as Markdown' action button on the table.")}</li></ol><p class="demo-grounding">${t("仅在当前页面预览；如需刷新后自动生效可保存为站点脚本。", "Previewed on this page; optionally save as a site script to persist across reloads.")}</p><button type="button" class="demo-text-button" data-copy-demo data-content="${escapeHtml(cssDiff)}">${t("复制最小 CSS Diff", "Copy minimal CSS diff")}${icon("write")}</button></div>`,
    },
    {
      key: "compare",
      label: t("跨页对比看板", "Cross-tab board"),
      symbol: "write" as const,
      address: t("3 个关联标签页 · 竞品选型", "3 linked tabs · plan comparison"),
      tabBadge: t("3 个关联标签页", "3 linked tabs"),
      permission: t("只读", "Read only"),
      title: t("交互式对比看板", "Interactive comparison board"),
      activityPhase: t("已完成", "Completed"),
      activityDetail: t("已聚合并生成可筛选对比看板", "Merged 3 tabs into filterable board"),
      activityTime: "3s",
      prompt: t(
        "读取我关联的这几个标签页，统一提取名称、价格、核心亮点和明显短板，生成一个可筛选、可排序的交互式对比看板。",
        "Read my linked tabs, extract name, price, highlights, and drawbacks, and generate a filterable comparison board.",
      ),
      page: `<div class="mock-webapp mock-multitab" data-magic-stage="compare">
        ${renderGhostCursor(PRODUCT_NAME)}
        <div class="mock-tabs-strip" data-mock-tabs>
          <button type="button" class="is-linked" data-mock-tab="a"><i></i>${t("Tab 1 · 方案 A", "Tab 1 · Plan A")}</button>
          <button type="button" class="is-linked is-active" data-mock-tab="b"><i></i>${t("Tab 2 · 方案 B", "Tab 2 · Plan B")}</button>
          <button type="button" class="is-linked" data-mock-tab="c"><i></i>${t("Tab 3 · 方案 C", "Tab 3 · Plan C")}</button>
        </div>
        <div class="mock-webapp-body">
          <div data-demo-page-before>
            <span class="demo-document-kicker">${t("点击上方标签可预览 3 个分散定价页", "CLICK TABS ABOVE TO INSPECT 3 PRICING PAGES")}</span>
            <div class="mock-tab-preview" data-mock-tab-panel="a" hidden>
              <div class="mock-price-head"><h3>CloudA Starter</h3><strong>${t("¥99 / 月", "$15 / mo")}</strong></div>
              <p>${t("面向个人开发者：1 个席位、基础工单支持、无团队空间与 REST API。", "Built for solo devs: 1 seat, email support, no team workspace or API.")}</p>
              <div class="mock-spec-tags"><span>1 Seat</span><span>No API</span><span>99.5% SLA</span></div>
            </div>
            <div class="mock-tab-preview" data-mock-tab-panel="b">
              <div class="mock-price-head"><h3>CloudB Team</h3><strong>${t("¥199 / 月", "$29 / mo")}</strong></div>
              <p>${t("面向中小研发团队：无限协作成员、完整 REST & Webhook API、SSO 单点登录。", "For product teams: unlimited members, full REST & Webhook API, SSO.")}</p>
              <div class="mock-spec-tags"><span>Team Sync</span><span>Full API</span><span>99.95% SLA</span></div>
            </div>
            <div class="mock-tab-preview" data-mock-tab-panel="c" hidden>
              <div class="mock-price-head"><h3>CloudC Enterprise</h3><strong>${t("¥599 / 月", "$89 / mo")}</strong></div>
              <p>${t("面向大型政企：私有化集群部署、审计日志、专属客户经理与定制 API 配额。", "For enterprise: self-hosted cluster, audit logs, custom API quotas.")}</p>
              <div class="mock-spec-tags"><span>Private Host</span><span>Full API</span><span>99.99% SLA</span></div>
            </div>
            <span class="demo-selection-label">${t("发送右侧指令，并发读取 3 页并聚合为可筛选看板", "Send the prompt to merge all 3 tabs into one filterable board")}</span>
          </div>
          <div data-demo-page-after hidden>
            <span class="demo-document-kicker">${t("跨页提取完成 · 已同步 3 个标签页", "MERGED FROM 3 LINKED TABS")}</span>
            <h3>${t("云服务方案横评矩阵", "SaaS comparison matrix")}</h3>
            <dl class="demo-page-fields"><div><dt>${t("方案 A · Starter", "Plan A · Starter")}</dt><dd>${t("¥99/月 · 个人轻量 · 无 API", "$15/mo · Solo · No API")}</dd></div><div><dt>${t("方案 B · 推荐", "Plan B · Best value")}</dt><dd>${t("¥199/月 · 团队 + API + SSO", "$29/mo · Team + API + SSO")}</dd></div><div><dt>${t("方案 C · Enterprise", "Plan C · Enterprise")}</dt><dd>${t("¥599/月 · 私有部署 + 审计", "$89/mo · Private + Audit")}</dd></div></dl>
            <span class="demo-selection-label">${t("右侧可直接点击筛选标签实时过滤", "Click filter pills on the right to slice live")}</span>
          </div>
        </div>
      </div>`,
      answer: `${renderTrace(
        [
          {
            tool: "read_tabs",
            label: t("并发读取 3 个关联定价页", "Read 3 linked pricing tabs"),
            result: t("提取 3 套方案全部字段", "Extracted all 3 plans"),
            ms: "210ms",
          },
          {
            tool: "normalize_schema",
            label: t("对齐价格、SLA 与 API 字段", "Normalize price, SLA & API"),
            result: t("已生成可筛选对比矩阵", "Filterable matrix ready"),
            ms: "85ms",
          },
        ],
        t("已执行 2 步 · 295ms", "2 steps · 295ms"),
        t(
          "用户关联了 3 个竞品定价标签页；我将并发抓取各页套餐名称、月费、SLA 与团队/API 能力，统一字段后生成可实时筛选的横评看板。",
          "3 pricing tabs are linked; reading all 3 in parallel to align plan names, pricing, SLA, and team/API features into one filterable board.",
        ),
      )}<div class="demo-final-answer" data-demo-final><h3>${t("已生成交互式对比看板（点击标签实时筛选）。", "Interactive comparison board ready (click to filter).")}</h3><div class="demo-filter-bar" data-demo-filter-group role="group" aria-label="${t("筛选对比方案", "Filter compared plans")}"><button type="button" data-filter-value="all" aria-pressed="true">${t("全部 (3)", "All (3)")}</button><button type="button" data-filter-value="team" aria-pressed="false">${t("含团队协作", "Team sync")}</button><button type="button" data-filter-value="api" aria-pressed="false">${t("含 API", "Includes API")}</button></div><table class="demo-mini-table"><thead><tr><th>${t("方案", "Plan")}</th><th>${t("价格", "Price")}</th><th>${t("核心特性", "Highlights")}</th></tr></thead><tbody><tr data-plan-tags="all"><td>${t("方案 A", "Plan A")}</td><td>${t("¥99/月", "$15/mo")}</td><td>${t("个人轻量试用", "Solo light usage")}</td></tr><tr data-plan-tags="all team api"><td><strong>${t("方案 B · 推荐", "Plan B · Pick")}</strong></td><td>${t("¥199/月", "$29/mo")}</td><td>${t("团队协作 + API", "Team sync + API")}</td></tr><tr data-plan-tags="all team api"><td>${t("方案 C", "Plan C")}</td><td>${t("¥599/月", "$89/mo")}</td><td>${t("私有部署 + API", "Private host + API")}</td></tr></tbody></table><p class="demo-grounding">${t("依据：已关联的 3 个标签页内容。", "Based on the 3 linked browser tabs.")}</p><button type="button" class="demo-text-button" data-copy-demo data-content="${escapeHtml(compareSummary)}">${t("复制对比结论", "Copy comparison summary")}${icon("write")}</button></div>`,
    },
    {
      key: "extract",
      label: t("翻页导出 CSV", "Paginate to CSV"),
      symbol: "server" as const,
      address: "shop.example.com / admin / catalog?page=1..5",
      tabBadge: "shop.example.com",
      permission: t("按需确认", "Ask as needed"),
      title: t("自动翻页流式采集", "Auto-paginate & export CSV"),
      activityPhase: t("已完成", "Completed"),
      activityDetail: t("已翻阅 5 页并导出去重 CSV", "Scanned 5 pages & exported CSV"),
      activityTime: "4s",
      prompt: t(
        "帮我自动翻阅当前列表的前 5 页，提取标题、价格、发布时间、状态和详情链接，自动去重后导出成 CSV 文件供我下载。",
        "Paginate through the first 5 pages of this list, extract title, price, date, status, and URL, deduplicate, and export a CSV.",
      ),
      page: `<div class="mock-webapp mock-catalog" data-magic-stage="extract">
        ${renderGhostCursor(PRODUCT_NAME)}
        <div class="mock-webapp-bar"><strong>${t("供应链商品监控后台", "Catalog Price Monitor")}</strong><span class="mock-tag">${t("桌面外设", "Desk Gear")}</span><span class="mock-tag is-warn">${t("无导出按钮", "No export")}</span></div>
        <div class="mock-webapp-body">
          <div data-demo-page-before>
            <div class="mock-catalog-meta"><span class="demo-document-kicker">${t("分页列表 · 共 5 页", "PAGINATED GRID · 5 PAGES")}</span><span class="mock-tag">${t("按上架时间降序", "Newest first")}</span></div>
            <div class="mock-mini-grid is-four">
              <div><span>SKU</span><span>${t("商品", "Item")}</span><span>${t("价格", "Price")}</span><span>${t("状态", "Status")}</span></div>
              <div><span><code>#101</code></span><span>${t("机械键盘 75%", "75% Keyboard")}</span><span>${t("¥399", "$59")}</span><span><b class="st-ok">${t("现货", "In stock")}</b></span></div>
              <div><span><code>#102</code></span><span>${t("人体工学升降桌", "Standing Desk")}</span><span>${t("¥1299", "$189")}</span><span><b class="st-ok">${t("现货", "In stock")}</b></span></div>
              <div><span><code>#103</code></span><span>${t("4K IPS 显示器", "4K IPS Monitor")}</span><span>${t("¥1899", "$269")}</span><span><b class="st-pre">${t("预售", "Pre-order")}</b></span></div>
            </div>
            <div class="mock-pagination" aria-hidden="true"><span class="is-current">1</span><span>2</span><span>3</span><span>4</span><span>5</span></div>
            <span class="demo-selection-label">${t("发送右侧指令，自动翻阅 1→5 页并去重打包 CSV", "Send the prompt to auto-paginate pages 1→5 into a clean CSV")}</span>
          </div>
          <div data-demo-page-after hidden>
            <div class="mock-catalog-meta"><span class="demo-document-kicker" data-live-page-label>${t("正在翻页采集 · 5 / 5 页", "AUTO-PAGINATING · 5 / 5 PAGES")}</span><span class="mock-skill-pill" data-live-row-count>${t("12 条已去重", "12 deduplicated")}</span></div>
            <div class="mock-progress-bar" aria-hidden="true"><span></span></div>
            <div class="mock-pagination" data-live-pager aria-hidden="true"><span>1</span><span>2</span><span>3</span><span>4</span><span class="is-current">5</span></div>
            <dl class="demo-page-fields"><div><dt>${t("已采集页数", "Pages scanned")}</dt><dd>${t("5 / 5 页", "5 / 5 pages")}</dd></div><div><dt>${t("导出格式", "Export format")}</dt><dd>${t("12 条示例记录 · UTF-8 BOM CSV", "12 sample rows · UTF-8 BOM CSV")}</dd></div></dl>
            <span class="demo-selection-label">${t("点击右侧按钮可直接下载 12 行真实 CSV", "Click on the right to download the 12-row sample CSV")}</span>
          </div>
        </div>
      </div>`,
      answer: `${renderTrace(
        [
          {
            tool: "paginate_scan",
            label: t("自动点击下一页遍历 1–5 页", "Auto-paginate pages 1–5"),
            result: t("采集 12 条完整 SKU", "12 SKUs extracted"),
            ms: "640ms",
          },
          {
            tool: "export_csv",
            label: t("按详情 URL 去重并编码", "Deduplicate by URL & encode"),
            result: t("UTF-8 BOM CSV 已就绪", "UTF-8 BOM CSV ready"),
            ms: "24ms",
          },
        ],
        t("已执行 2 步 · 664ms", "2 steps · 664ms"),
        t(
          "后台商品表缺少原生导出按钮；将依次点击 1→5 页分页控件提取标题、价格、发布时间与状态，按详情链接去重并输出 Excel 可直接打开的 UTF-8 BOM CSV。",
          "No native export button found; stepping through pages 1→5 to extract title, price, date, and status, deduplicating by URL, and writing UTF-8 BOM CSV.",
        ),
      )}<div class="demo-final-answer" data-demo-final><h3>${t("前 5 页采集完成（示例导出 12 条去重记录）。", "5 pages scanned (12 deduplicated sample rows).")}</h3><ol><li>${t("已按详情链接去重，并规范价格与日期列格式。", "Deduplicated by item URL with clean price and date columns.")}</li><li>${t("已添加 UTF-8 BOM，Excel 双击打开不乱码。", "Encoded with UTF-8 BOM so Excel opens cleanly.")}</li></ol><p class="demo-grounding">${t("点击下方按钮下载包含 12 条真实示例数据的 CSV 文件。", "Click below to download the 12-row sample CSV file.")}</p><button type="button" class="demo-file" data-download-checklist data-filename="duoflow-list-5pages.csv" data-mime="text/csv;charset=utf-8" data-content="${escapeHtml(csvContent)}">${icon("write")}<span>${t("下载 duoflow-list-5pages.csv", "Download duoflow-list-5pages.csv")}</span>${arrow}</button></div>`,
    },
    {
      key: "research",
      label: t("深度可溯源调研", "Cited research"),
      symbol: "read" as const,
      address: "research / local-llm-engines",
      tabBadge: "/research",
      permission: t("只读", "Read only"),
      title: t("/research 证据链报告", "/research evidence report"),
      activityPhase: t("已完成", "Completed"),
      activityDetail: t("已核验 12 份来源并生成报告", "Verified 12 sources & built report"),
      activityTime: "12s",
      prompt: t(
        "/research 对比当前主流本地 LLM 推理引擎（vLLM、SGLang、llama.cpp、Ollama）在吞吐量、显存占用和部署门槛上的差异，输出带可追溯来源的决策报告。",
        "/research Compare local LLM inference engines (vLLM, SGLang, llama.cpp, Ollama) on throughput, VRAM, and setup effort, with traceable citations.",
      ),
      page: `<div class="mock-webapp mock-research" data-magic-stage="research">
        ${renderGhostCursor(PRODUCT_NAME)}
        <div class="mock-webapp-bar"><strong>${t("多源深度调研工作区", "Multi-Source Research Desk")}</strong><span class="mock-tag">/research</span><span class="mock-skill-pill">${t("12 份来源", "12 sources")}</span></div>
        <div class="mock-webapp-body">
          <div data-demo-page-before>
            <span class="demo-document-kicker">${t("证据与论断分离 · 拒绝幻觉", "CLAIM-BY-CLAIM VERIFICATION")}</span>
            <h3>${t("本地 LLM 推理引擎横评", "Local LLM inference engines")}</h3>
            <p>${t("跨官方文档、论文与开源基准测试交叉核验，每条关键指标都绑定原始链接。", "Cross-checks primary docs, papers & benchmarks so every metric stays verifiable.")}</p>
            <div class="mock-source-grid" aria-hidden="true">
              <div><code>[1]</code><strong>vLLM Docs</strong><small>PagedAttention</small></div>
              <div><code>[2]</code><strong>SGLang Paper</strong><small>RadixAttention</small></div>
              <div><code>[3]</code><strong>llama.cpp</strong><small>GGUF Quant</small></div>
            </div>
            <span class="demo-selection-label">${t("发送右侧示例指令，查看带来源编号的对比报告", "Send the prompt to view the cited benchmark report")}</span>
          </div>
          <div data-demo-page-after hidden>
            <span class="demo-document-kicker">${t("已交叉核验 12 篇一手来源 · 3 项指标对比", "12 PRIMARY SOURCES VERIFIED")}</span>
            <h3>${t("高并发吞吐与部署门槛基准", "Throughput & Setup Benchmark")}</h3>
            <div class="mock-bars" aria-hidden="true">
              <div><div class="mock-bar-row"><span>vLLM <code>${t("[来源 1]", "[Source 1]")}</code></span><b>92%</b></div><div class="mock-bar"><i class="w-92"></i></div></div>
              <div><div class="mock-bar-row"><span>SGLang <code>${t("[来源 2]", "[Source 2]")}</code></span><b>88%</b></div><div class="mock-bar"><i class="w-88"></i></div></div>
              <div><div class="mock-bar-row"><span>Ollama / llama.cpp <code>${t("[来源 3]", "[Source 3]")}</code></span><b>64%</b></div><div class="mock-bar"><i class="w-64"></i></div></div>
            </div>
            <mark>${t("每条论断均绑定一手来源编号，支持直接导出带引用链接的 Markdown 报告。", "Every claim links back to a verified primary source, ready to export as Markdown.")}</mark>
          </div>
        </div>
      </div>`,
      answer: `${renderTrace(
        [
          {
            tool: "web_research",
            label: t("检索并交叉核验一手来源", "Cross-check primary sources"),
            result: t("已核验 12 份文档与基准", "12 docs & benchmarks verified"),
            ms: "1.4s",
          },
          {
            tool: "cite_claims",
            label: t("为每条结论绑定来源编号", "Bind claim-level citations"),
            result: t("证据链覆盖率 100%", "100% claim coverage"),
            ms: "110ms",
          },
        ],
        t("已执行 2 步 · 1.5s", "2 steps · 1.5s"),
        t(
          "已触发 /research 深度调研模式：将分别检索 vLLM、SGLang、llama.cpp 与 Ollama 的官方文档及公开吞吐基准，交叉核验指标并逐条绑定可回溯出处。",
          "Triggered /research mode: querying primary docs and benchmarks for vLLM, SGLang, llama.cpp, and Ollama to cross-check metrics with claim-level citations.",
        ),
      )}<div class="demo-final-answer" data-demo-final><h3>${t("已生成带证据链的对比决策报告。", "Evidence-backed comparison report ready.")}</h3><ol><li>${t("高并发在线服务优先 vLLM / SGLang，显存与前缀复用优势显著 [来源 1][来源 2]。", "Choose vLLM / SGLang for high-concurrency serving and prefix reuse [Source 1][Source 2].")}</li><li>${t("个人电脑与快速原型优先 Ollama / llama.cpp，部署门槛最低 [来源 3]。", "Choose Ollama / llama.cpp for local desktops and fastest setup [Source 3].")}</li></ol><p class="demo-grounding">${t("依据：12 份已核验公开文档与基准来源。", "Grounded in 12 verified public documentation & benchmark sources.")}</p><button type="button" class="demo-file" data-download-checklist data-filename="duoflow-research-report.md" data-content="${escapeHtml(researchReport)}">${icon("write")}<span>${t("下载 duoflow-research-report.md", "Download duoflow-research-report.md")}</span>${arrow}</button></div>`,
    },
  ] as const;

  return `<section class="browser-demo" id="demo" aria-labelledby="demo-heading" aria-describedby="demo-note">
    <div class="demo-intro"><h2 id="demo-heading">${t("7 个交互场景", "7 interactive demos")}</h2><span class="demo-intro-sep" aria-hidden="true">·</span><p id="demo-note">${t("本地预设，不调用模型或操作真实网页", "Local preset, no model calls or real page actions")}</p></div>
    <div class="demo-scenarios" role="tablist" aria-label="${t("选择官网示例场景", "Choose a website example")}" aria-orientation="horizontal" data-tab-group="scenario">${scenarios.map((s, i) => `<button type="button" role="tab" id="demo-tab-${s.key}" aria-controls="demo-panel-${s.key}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${icon(s.symbol)}${s.label}${"badge" in s && s.badge ? `<span class="demo-tab-hot" aria-hidden="true">${s.badge}</span>` : ""}</button>`).join("")}</div>
    ${scenarios
      .map(
        (
          s,
          i,
        ) => `<section class="demo-scenario" role="tabpanel" id="demo-panel-${s.key}" aria-labelledby="demo-tab-${s.key}" tabindex="0" data-demo-scenario="${s.key}" ${i ? "hidden" : ""}>
      <div class="demo-browser-bar"><span class="demo-browser-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="demo-address" data-demo-address>${icon("lock")}<span data-demo-address-text>${s.address}</span></span><div class="demo-bar-controls"><button type="button" class="demo-bar-btn" data-demo-skip>${t("直达结果", "Skip")}</button><button type="button" class="demo-bar-btn" data-demo-replay aria-label="${t("重播演示", "Replay demo")}">${replaySvg}<span>${t("重播", "Replay")}</span></button></div></div>
      <div class="demo-browser-body"><div class="demo-page">${s.page}<button type="button" class="demo-page-fab" data-demo-open aria-label="${t("重新打开示例对话", "Reopen example conversation")}" aria-controls="demo-chat-${s.key}" hidden>${logo}</button></div>
      <section class="demo-chat" id="demo-chat-${s.key}" aria-label="${t(`${PRODUCT_NAME} 对话示例`, `${PRODUCT_NAME} example conversation`)}">
        <header class="demo-chat-header">
          <div class="demo-chat-title"><strong>${s.title}</strong><span class="demo-title-chev" aria-hidden="true">${chevronDownSvg}</span></div>
          <div class="demo-chat-chrome">
            <span class="demo-run-state" data-run-state="ready" aria-hidden="true"><i class="demo-run-dot"></i><span data-run-state-text>${t("就绪", "Ready")}</span></span>
            <span class="demo-chrome-icon" aria-hidden="true">${plusIcon}</span>
            <span class="demo-chrome-icon has-unread" aria-hidden="true" data-bg-tip="${t("后台会话已完成：竞品定价调研 ✓", "Background run done: Competitor audit ✓")}">${menuLinesIcon}<i class="demo-unread-dot"></i></span>
            <button type="button" class="demo-close" data-demo-close aria-label="${t("关闭示例对话", "Close example conversation")}" aria-controls="demo-chat-${s.key}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M6 18 18 6"/></svg></button>
          </div>
        </header>
        <div class="demo-messages" data-demo-messages>
          <div class="demo-user-wrap" data-demo-user hidden>
            <div class="demo-user-message">${s.prompt}</div>
            <div class="demo-msg-actions is-user" aria-hidden="true"><span>${editMiniSvg}</span><span>${copyMiniSvg}</span><span>${retryMiniSvg}</span></div>
          </div>
          <div class="demo-assistant-message" tabindex="-1" data-demo-result hidden>
            <div class="demo-agent-label" aria-hidden="true"><i class="demo-agent-dot"></i><span>Agent</span></div>
            ${s.answer}
            <div class="demo-msg-actions is-assistant" data-demo-msg-actions aria-hidden="true"><span>${copyMiniSvg}</span><span>${playMiniSvg}</span><span>${retryMiniSvg}</span><span>${forkMiniSvg}</span></div>
          </div>
          <div class="demo-progress-row" data-demo-progress hidden aria-hidden="true"><span class="demo-progress-spinner"></span><span class="demo-progress-text" data-progress-text>${t("正在思考…", "Thinking…")}</span><time class="demo-progress-time" data-progress-time>0.0s</time></div>
          <div class="demo-empty" data-demo-empty>
            <strong class="demo-welcome-title">${t("我能帮什么忙？", "How can I help?")}</strong>
            <span class="demo-welcome-sub">${t("我可以阅读当前页面并协助操作。", "I can read and interact with the current page.")}</span>
            <div class="demo-welcome-head"><span>${t("快速开始", "Quick start")}</span><span>${t("编辑", "Edit")}</span></div>
            <div class="demo-welcome-cards" aria-hidden="true">
              <div><span class="demo-wc-ico">${icon("read")}</span><span><b>${t("用大白话解释", "Explain in plain terms")}</b><i>${t("把复杂概念拆解成直观说明", "Break down complex ideas simply")}</i></span></div>
              <div><span class="demo-wc-ico">${icon("write")}</span><span><b>${t("总结当前页面", "Summarize this page")}</b><i>${t("提炼核心观点与关键结论", "Distill core points and takeaways")}</i></span></div>
              <div><span class="demo-wc-ico">${icon("server")}</span><span><b>${t("提取关键信息", "Extract key info")}</b><i>${t("整理表格、列表或结构化数据", "Organize tables, lists, or key facts")}</i></span></div>
            </div>
          </div>
        </div>
        <div class="demo-composer-slot">
          <div class="demo-page-context" aria-hidden="true">
            <span class="demo-target-chip" data-target-chip><span class="demo-target-ico" data-target-dot>${globeSvg}</span><span data-target-chip-text>${s.tabBadge}</span></span>
            <span class="demo-activity-inline" data-activity-bar data-phase="idle" hidden><strong data-act-phase>${s.activityPhase}</strong><span data-act-detail>${s.activityDetail}</span><time data-act-time>${s.activityTime}</time></span>
          </div>
          <div class="demo-composer-area">
            <p class="demo-run-status sr-only" data-demo-status role="status"></p>
            <form class="demo-composer" data-demo-form data-running="false" data-prompt-text="${escapeHtml(s.prompt)}">
              <p class="demo-preset" id="demo-prompt-${s.key}" data-composer-input data-placeholder="${t("关于这个页面问点什么，或输入 / 使用指令", "Ask about this page, or type / for commands")}" data-running-placeholder="${t("运行中，可输入下一条指令排队或插话…", "Running — type to queue or steer…")}">${t("关于这个页面问点什么，或输入 / 使用指令", "Ask about this page, or type / for commands")}</p>
              <div class="demo-composer-tools">
                <div class="demo-composer-left" aria-hidden="true">
                  <span class="demo-tool-btn is-icon">${paperclipSvg}</span>
                  <span class="demo-tool-btn is-icon">${linkSvg}</span>
                  <span class="demo-tool-btn">${teachDotSvg}<span>${t("教我做", "Teach")}</span></span>
                  <span class="demo-tool-btn">${shieldIcon}<span>${s.permission}</span>${chevronDownSvg}</span>
                </div>
                <button type="submit" class="demo-send-circle" data-demo-send aria-label="${t("发送或重播", "Send or replay")}">${sendUpSvg}<span class="demo-stop-square" aria-hidden="true"></span></button>
              </div>
            </form>
          </div>
        </div>
      </section></div>
    </section>`,
      )
      .join("")}
    <div class="demo-caption"><span>${t("安装后打开侧栏，用自然语言或「快速开始」模板即可在任意真实网页里复现。", "Install DuoFlow and run these workflows—or everyday Quick Start prompts—on any real webpage.")}</span><a href="${en ? "/en/install/" : "/install/"}">${t("查看安装指南", "View install guide")}${arrow}</a></div>
  </section>`;
}

export function researchArtwork(locale: Locale): string {
  const en = locale === "en";
  return `<div class="detail-preview"><span class="detail-label">${en ? "/RESEARCH → TRACEABLE EVIDENCE" : "/RESEARCH → 证据链溯源报告"}</span><div class="detail-evidence-chips"><span>${en ? "12 primary sources" : "12 份一手来源"}</span><span>${en ? "Claim-by-claim citations" : "论断逐条绑定出处"}</span></div><div class="detail-reply">${logo}<p>${en ? "vLLM leads high-concurrency throughput via PagedAttention <code>[1]</code>; SGLang accelerates multi-turn prefix reuse via RadixAttention <code>[2]</code>; Ollama minimizes local setup <code>[3]</code>." : "高并发在线服务优先 vLLM（PagedAttention <code>[来源 1]</code>）；多轮前缀复用与结构化输出优先 SGLang（RadixAttention <code>[来源 2]</code>）；个人设备零门槛优先 Ollama <code>[来源 3]</code>。"}</p></div><p class="detail-footnote">${check}${en ? "Exportable as Markdown with every source link preserved." : "支持一键导出 Markdown，完整保留每条原始来源链接。"}</p><a href="#demo-panel-research" class="text-link">${en ? "Try the cited research demo" : "试试深度可溯源调研示例"}${arrow}</a></div>`;
}

export function writingArtwork(locale: Locale): string {
  const en = locale === "en";
  return `<div class="detail-preview"><span class="detail-label">${en ? "LIVE OVERLAY & MULTI-TAB BOARD" : "实时改造页面 · 跨标签页对比看板"}</span><div class="detail-evidence-chips"><span>${en ? "CSS / DOM injected live" : "CSS / 按钮实时注入"}</span><span>${en ? "3 linked tabs → 1 board" : "3 个标签页 → 1 张看板"}</span></div><div class="detail-compare-mini"><div><strong>${en ? "Plan A" : "方案 A"}</strong><span>${en ? "$15/mo · Solo" : "¥99/月 · 个人轻量"}</span></div><div class="is-highlighted"><strong>${en ? "Plan B · Pick" : "方案 B · 推荐"}</strong><span>${en ? "$29/mo · Team + API" : "¥199/月 · 团队 + API"}</span></div><div><strong>${en ? "Plan C" : "方案 C"}</strong><span>${en ? "$89/mo · Private host" : "¥599/月 · 私有部署"}</span></div></div><p class="detail-footnote">${check}${en ? "Revert page overlays anytime, or keep comparing across linked tabs." : "页面改造可随时撤销，跨页对比自动保留各方案原始链接。"}</p><a href="#demo-panel-compare" class="text-link">${en ? "Try the cross-tab board example" : "试试跨页对比看板示例"}${arrow}</a></div>`;
}

export function actionArtwork(locale: Locale): string {
  const en = locale === "en";
  return `<div class="detail-preview"><span class="detail-label">${en ? "ASK AS NEEDED → REVIEW THE ACTION" : "按需确认 → 审阅关键操作"}</span><div class="detail-permission">${icon("lock")}<strong>${en ? "Agent requests permission" : "Agent 请求权限"}</strong><p>${en ? "Submit weekly timesheet" : "提交本周工时表"}</p><dl><div><dt>${en ? "Target" : "目标元素"}</dt><dd>${en ? "“Submit timesheet” button" : "“确认提交”按钮"}</dd></div><div><dt>${en ? "Values" : "填写内容"}</dt><dd>${PRODUCT_NAME} · ${en ? "40h" : "40 小时"}</dd></div></dl></div><p class="detail-footnote">${en ? "In this mode, ordinary browsing proceeds directly. Submissions, writes and code need approval." : "此模式下，浏览与普通交互直接执行；提交、写入和代码需确认。"}</p><a href="#demo-panel-teach" class="text-link">${en ? "Try teach & approval" : "试试教我做一遍与确认"}${arrow}</a></div>`;
}
