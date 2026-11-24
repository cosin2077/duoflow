import { PRODUCT_NAME } from "@web-assist/brand";
export type Locale = "zh" | "en";

/**
 * 站点公开域名与联系邮箱由环境变量注入，源码里不留私有域名/邮箱。
 * 生成静态站点时（`src/generate.ts`，Node 直跑 TS）读取；缺省用占位值，
 * 正式发布时用 `WA_SITE_ORIGIN` / `WA_SITE_CONTACT` 覆盖。
 */
export const SITE_ORIGIN = (process.env.WA_SITE_ORIGIN ?? "https://example.com").replace(
  /\/+$/u,
  "",
);
export const SITE_CONTACT = process.env.WA_SITE_CONTACT ?? "hello@example.com";

export function escapeHtml(value: string | number): string {
  return String(value).replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character] ?? character;
  });
}

export function pathFor(locale: Locale, page = ""): string {
  return `${locale === "en" ? "/en" : ""}/${page ? `${page}/` : ""}`;
}

export const arrow = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>`;
export const check = `<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="m5 10 3 3 7-7"/></svg>`;
export const logo = `<img class="brand-mark" src="/web-assist-logo.svg" alt="" width="36" height="36">`;
export const chevron = `<svg class="chevron" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="m4 6 4 4 4-4"/></svg>`;

export function icon(name: "read" | "write" | "act" | "lock" | "sliders" | "server"): string {
  const paths = {
    read: '<path d="M4 5h6a3 3 0 0 1 3 3v12a4 4 0 0 0-4-2H4zm18 0h-6a3 3 0 0 0-3 3v12a4 4 0 0 1 4-2h5z"/>',
    write: '<path d="m15 5 4 4M5 19l4-1L21 6a2.8 2.8 0 0 0-4-4L5 14zm-1 4h18"/>',
    act: '<path d="m5 3 15 10-7 1-3 7zm8 11 5 7"/>',
    lock: '<rect x="5" y="10" width="16" height="12" rx="2"/><path d="M9 10V6a4 4 0 0 1 8 0v4m-4 5v3"/>',
    sliders:
      '<path d="M4 7h7m4 0h7M4 18h11m4 0h3"/><circle cx="13" cy="7" r="2"/><circle cx="17" cy="18" r="2"/>',
    server:
      '<rect x="4" y="3" width="18" height="8" rx="2"/><rect x="4" y="15" width="18" height="8" rx="2"/><path d="M8 7h.01M8 19h.01m5-12h5m-5 12h5"/>',
  };
  return `<svg viewBox="0 0 26 26" aria-hidden="true" focusable="false">${paths[name]}</svg>`;
}

export function header(locale: Locale, page = ""): string {
  const en = locale === "en";
  const home = pathFor(locale);
  const alternative = page === "tos" ? "/" : pathFor(en ? "zh" : "en", page);
  const productLinks = [
    [
      "read",
      "research",
      en ? "Cited research" : "深度调研与溯源",
      en ? "Multi-source reports with traceable links" : "多源核验，每条结论可点回原文",
    ],
    [
      "write",
      "writing",
      en ? "Restyle & compare" : "改造页面与跨页整合",
      en ? "Live page overlays and tab comparison boards" : "实时改造网页，或将多标签页聚合成看板",
    ],
    [
      "act",
      "actions",
      en ? "Teach & automate" : "演示学技能与采集",
      en ? "Record reusable skills and paginate to CSV" : "演示一遍学技能，或自动翻页导出 CSV",
    ],
  ] as const;
  return `<a class="skip-link" href="#main">${en ? "Skip to content" : "跳转到内容"}</a>
    <header class="site-header" id="top">
      <div class="announcement"><a href="${home}#demo">${en ? "Teach skills, restyle pages, compare tabs & export CSV — right in Chrome" : "演示学技能、改网页、跨页看板、翻页导 CSV — 就在 Chrome 侧栏"}${arrow}</a><button type="button" class="announcement-close" aria-label="${en ? "Dismiss announcement" : "关闭公告"}" data-dismiss-announcement hidden><span aria-hidden="true">×</span></button></div>
      <div class="container header-inner">
        <a class="brand" href="${home}" aria-label="${PRODUCT_NAME} ${en ? "home" : "首页"}">${logo}<span>${PRODUCT_NAME}</span></a>
        <button class="menu-toggle" type="button" aria-expanded="false" aria-controls="navigation" aria-label="${en ? "Open navigation" : "打开导航"}" data-open-label="${en ? "Open navigation" : "打开导航"}" data-close-label="${en ? "Close navigation" : "关闭导航"}" hidden><span></span><span></span></button>
        <nav class="navigation" id="navigation" aria-label="${en ? "Main navigation" : "主导航"}">
          <div class="nav-disclosure"><button class="nav-trigger" type="button" aria-expanded="false" aria-controls="product-menu" data-menu="product-menu">${en ? "Product" : "产品"}${chevron}</button><div class="nav-panel" id="product-menu" hidden><div class="nav-panel-main"><span class="nav-caption">${en ? "YOUR IN-PAGE AI ASSISTANT" : "页面旁的 AI 助手"}</span>${productLinks.map(([name, target, title, description]) => `<a class="nav-feature" href="${home}#${target}">${icon(name)}<span><strong>${title}</strong><small>${description}</small></span>${arrow}</a>`).join("")}</div><div class="nav-panel-aside"><span class="nav-caption">${en ? "MAKE IT YOURS" : "按你的方式工作"}</span><a href="${home}#control">${en ? "Models & permissions" : "模型与权限"}</a><a href="${home}#workflow">${en ? "First conversation" : "开始第一段对话"}</a><a href="${home}#demo">${en ? "Try the interface" : "体验交互演示"}${arrow}</a></div></div></div>
          <div class="nav-disclosure"><button class="nav-trigger" type="button" aria-expanded="false" aria-controls="resources-menu" data-menu="resources-menu">${en ? "Resources" : "资源"}${chevron}</button><div class="nav-panel nav-resources" id="resources-menu" hidden><span class="nav-caption">${en ? `GET TO KNOW ${PRODUCT_NAME.toUpperCase()}` : `了解 ${PRODUCT_NAME.toUpperCase()}`}</span><a href="${pathFor(locale, "install")}">${en ? "Installation guide" : "安装指南"}${arrow}</a><a href="${home}#faq">${en ? "Common questions" : "常见问题"}${arrow}</a><a href="${pathFor(locale, "privacy")}">${en ? "Privacy policy" : "隐私政策"}${arrow}</a><a href="/tos/">${en ? "Terms of service" : "服务条款（英文）"}${arrow}</a></div></div>
          <a href="${home}#control">${en ? "Your control" : "自主掌控"}</a>
          <a href="mailto:${SITE_CONTACT}">${en ? "Contact" : "联系我们"}</a>
          <div class="nav-actions"><a class="language-link" href="${alternative}" lang="${en ? "zh-CN" : "en"}" aria-label="${en ? "切换到中文" : "Switch to English"}">${en ? "中文" : "EN"}</a>
          <a class="button button-small" href="${pathFor(locale, "install")}">${en ? "Get started" : "开始使用"}</a></div>
        </nav>
      </div>
    </header>`;
}

export function footer(locale: Locale): string {
  const en = locale === "en";
  const home = pathFor(locale);
  return `<footer class="site-footer"><div class="container">
    <div class="footer-top"><div><a class="brand" href="${home}">${logo}<span>${PRODUCT_NAME}</span></a><p>${en ? "Your AI assistant.<br>Right beside the page." : "就在浏览器里。<br>和 AI 一起，把事情做完。"}</p></div>
    <div class="footer-links"><div><span>${en ? "Explore" : "探索产品"}</span><a href="${home}#product">${en ? "Capabilities" : "产品能力"}</a><a href="${home}#demo">${en ? "Interactive demo" : "交互演示"}</a><a href="${pathFor(locale, "install")}">${en ? "Installation guide" : "安装指南"}</a></div>
    <div><span>${en ? "Resources" : "了解更多"}</span><a href="${home}#faq">${en ? "Common questions" : "常见问题"}</a><a href="https://github.com/cosin2077/web-assist" target="_blank" rel="noopener noreferrer">${en ? "GitHub (MIT)" : "GitHub 开源仓库（MIT）"}</a><a href="${pathFor(locale, "privacy")}">${en ? "Privacy policy" : "隐私政策"}</a><a href="/tos/">${en ? "Terms of service" : "服务条款（英文）"}</a></div>
    <div><span>${en ? "Say hello" : "联系团队"}</span><a href="mailto:${SITE_CONTACT}">${en ? "Get in touch" : "邮件联系"}${arrow}</a><span class="footer-contact">${SITE_CONTACT}</span></div></div></div>
    <div class="footer-bottom"><span>© 2026 ${PRODUCT_NAME}</span><span>${en ? "Built for the way you work." : "为你的工作方式而生。"}</span><a href="#top">${en ? "Back to top" : "返回顶部"}<span aria-hidden="true">↑</span></a></div>
  </div></footer>`;
}

export interface Page {
  locale: Locale;
  path: string;
  title: string;
  description: string;
  body: string;
  noindex?: boolean;
  alternative?: string;
  imageVersion?: string;
}

export function document(page: Page): string {
  const origin = SITE_ORIGIN;
  const title = escapeHtml(page.title);
  const description = escapeHtml(page.description);
  const language = page.locale === "zh" ? "zh-CN" : "en";
  const image = `${origin}/og-image.png${page.imageVersion ? `?v=${escapeHtml(page.imageVersion)}` : ""}`;
  return `<!doctype html>
<html lang="${language}"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><meta name="description" content="${description}">
<meta name="theme-color" content="#ffffff"><meta name="color-scheme" content="light">
${page.noindex ? '<meta name="robots" content="noindex, follow">' : `<link rel="canonical" href="${origin}${page.path}">`}
${page.alternative ? `<link rel="alternate" hreflang="${page.locale === "zh" ? "en" : "zh-CN"}" href="${origin}${page.alternative}"><link rel="alternate" hreflang="${language}" href="${origin}${page.path}">` : ""}
<meta property="og:type" content="website"><meta property="og:locale" content="${page.locale === "en" ? "en_US" : "zh_CN"}"><meta property="og:site_name" content="${PRODUCT_NAME}"><meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:url" content="${origin}${page.path}"><meta property="og:image" content="${image}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${image}">
<link rel="preload" href="/fonts/inter-variable.woff2" as="font" type="font/woff2" crossorigin>
<link rel="icon" href="/web-assist-logo.svg" type="image/svg+xml">
<link rel="stylesheet" href="/styles.css"><script type="module" src="/client.ts"></script>
</head><body>${page.body}</body></html>`;
}
