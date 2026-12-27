import { PRODUCT_NAME } from "@duoflow/brand";
export type Locale = "zh" | "en";

/**
 * 站点公开域名与联系邮箱默认指向 DuoFlow 官方公开地址，
 * 生成静态站点时（`src/generate.ts`）可通过 `WA_SITE_ORIGIN` / `WA_SITE_CONTACT` 覆盖（供 fork / 自部署定制）。
 */
export const SITE_ORIGIN = (process.env.WA_SITE_ORIGIN ?? "https://duoflow.baserun.link").replace(
  /\/+$/u,
  "",
);
export const SITE_CONTACT = process.env.WA_SITE_CONTACT ?? "cosinco2077@gmail.com";
export const GITHUB_REPO_URL = "https://github.com/cosin2077/duoflow";
export const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`;
export const GITHUB_LATEST_DOWNLOAD_URL = `${GITHUB_RELEASES_URL}/latest/download/DuoFlow-latest.zip`;
export const BLOG_ESSAY_URL =
  "https://github.com/cosin2077/blog/blob/main/posts/01-browser-computer-use-paradigm-shift/README.md";
export const DOWNLOAD_MIRROR_BASE_URL = (process.env.WA_DOWNLOAD_MIRROR_URL ?? "").replace(
  /\/+$/u,
  "",
);

export function githubReleaseDownloadUrl(version: string, filename: string): string {
  return `${GITHUB_RELEASES_URL}/download/v${version}/${filename}`;
}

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
export const logo = `<img class="brand-mark" src="/duoflow-logo.svg" alt="" width="36" height="36">`;
export const chevron = `<svg class="chevron" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="m4 6 4 4 4-4"/></svg>`;
export const sunIcon = `<svg class="icon-sun" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>`;
export const moonIcon = `<svg class="icon-moon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z"/></svg>`;
export const githubIcon = `<svg class="github-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" stroke="none" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"/></svg>`;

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
      <div class="container header-inner">
        <a class="brand" href="${home}" aria-label="${PRODUCT_NAME} ${en ? "home" : "首页"}">${logo}<span>${PRODUCT_NAME}</span></a>
        <button class="menu-toggle" type="button" aria-expanded="false" aria-controls="navigation" aria-label="${en ? "Open navigation" : "打开导航"}" data-open-label="${en ? "Open navigation" : "打开导航"}" data-close-label="${en ? "Close navigation" : "关闭导航"}" hidden><span></span><span></span></button>
        <nav class="navigation" id="navigation" aria-label="${en ? "Main navigation" : "主导航"}">
          <div class="nav-disclosure"><button class="nav-trigger" type="button" aria-expanded="false" aria-controls="product-menu" data-menu="product-menu">${en ? "Product" : "产品"}${chevron}</button><div class="nav-panel" id="product-menu" hidden><div class="nav-panel-main"><span class="nav-caption">${en ? "HUMAN + AI WORKFLOW" : "HUMAN + AI 双人搭档"}</span>${productLinks.map(([name, target, title, description]) => `<a class="nav-feature" href="${home}#${target}">${icon(name)}<span><strong>${title}</strong><small>${description}</small></span>${arrow}</a>`).join("")}</div><div class="nav-panel-aside"><span class="nav-caption">${en ? "MAKE IT YOURS" : "按你的方式工作"}</span><a href="${home}#control">${en ? "Models & permissions" : "模型与权限"}</a><a href="${home}#workflow">${en ? "Quick setup" : "三步上手"}</a><a href="${home}#demo">${en ? "Interactive demo" : "交互演示"}${arrow}</a></div></div></div>
          <div class="nav-disclosure"><button class="nav-trigger" type="button" aria-expanded="false" aria-controls="resources-menu" data-menu="resources-menu">${en ? "Resources" : "资源"}${chevron}</button><div class="nav-panel nav-resources" id="resources-menu" hidden><span class="nav-caption">${en ? "GET TO KNOW DUOFLOW" : "了解 DUOFLOW"}</span><a href="${pathFor(locale, "install")}">${en ? "Installation guide" : "安装指南"}${arrow}</a><a href="${home}#benchmarks">${en ? "Benchmarks" : "公开基准评测"}${arrow}</a><a href="${BLOG_ESSAY_URL}" target="_blank" rel="noopener noreferrer">${en ? "Engineering essay (ZH)" : "架构演进万字长文"}${arrow}</a><a href="${home}#faq">${en ? "Common questions" : "常见问题"}${arrow}</a><a href="${pathFor(locale, "privacy")}">${en ? "Privacy policy" : "隐私政策"}${arrow}</a><a href="/tos/">${en ? "Terms of service" : "服务条款（英文）"}${arrow}</a></div></div>
          <a href="${home}#control">${en ? "Your control" : "自主掌控"}</a>
          <a href="${home}#faq">${en ? "FAQ" : "常见问题"}</a>
          <div class="nav-actions">
            <a class="github-link" href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer" aria-label="${en ? "GitHub repository (MIT)" : "GitHub 开源仓库（MIT）"}">${githubIcon}<span>GitHub</span></a>
            <button type="button" class="theme-toggle" data-theme-toggle aria-label="${en ? "Toggle color theme" : "切换明暗主题"}" data-dark-label="${en ? "Switch to light mode" : "切换到浅色模式"}" data-light-label="${en ? "Switch to dark mode" : "切换到深色模式"}">${sunIcon}${moonIcon}</button>
            <a class="language-link" href="${alternative}" lang="${en ? "zh-CN" : "en"}" aria-label="${en ? "切换到中文" : "Switch to English"}">${en ? "中文" : "EN"}</a>
            <a class="button button-small" href="${pathFor(locale, "install")}">${en ? "Get started" : "开始使用"}</a>
          </div>
        </nav>
      </div>
    </header>`;
}

export function footer(locale: Locale): string {
  const en = locale === "en";
  const home = pathFor(locale);
  return `<footer class="site-footer"><div class="container">
    <div class="footer-top"><div><a class="brand" href="${home}">${logo}<span>${PRODUCT_NAME}</span></a><p>${en ? "Human + AI browser workflow.<br>Native Chrome MV3, open source under MIT." : "Human + AI 的双人搭档工作流。<br>Chrome 原生 MV3，MIT 开源。"}</p></div>
    <div class="footer-links"><div><span>${en ? "Explore" : "探索产品"}</span><a href="${home}#product">${en ? "Capabilities" : "产品能力"}</a><a href="${home}#demo">${en ? "Interactive demo" : "交互演示"}</a><a href="${home}#benchmarks">${en ? "Benchmarks" : "公开基准评测"}</a><a href="${pathFor(locale, "install")}">${en ? "Installation guide" : "安装指南"}</a></div>
    <div><span>${en ? "Resources" : "了解更多"}</span><a href="${home}#faq">${en ? "Common questions" : "常见问题"}</a><a href="${BLOG_ESSAY_URL}" target="_blank" rel="noopener noreferrer">${en ? "Engineering essay (ZH)" : "架构演进万字长文"}</a><a href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer">${en ? "GitHub (MIT)" : "GitHub 开源仓库（MIT）"}</a><a href="${pathFor(locale, "privacy")}">${en ? "Privacy policy" : "隐私政策"}</a><a href="/tos/">${en ? "Terms of service" : "服务条款（英文）"}</a></div>
    <div><span>${en ? "Community" : "社区与反馈"}</span><a href="${GITHUB_REPO_URL}/issues" target="_blank" rel="noopener noreferrer">${en ? "GitHub Issues" : "GitHub Issues"}${arrow}</a><a href="${GITHUB_REPO_URL}/discussions" target="_blank" rel="noopener noreferrer">${en ? "Discussions" : "社区讨论"}${arrow}</a>${SITE_CONTACT !== "hello@example.com" ? `<a href="mailto:${SITE_CONTACT}">${en ? "Email" : "邮件联系"}${arrow}</a><span class="footer-contact">${SITE_CONTACT}</span>` : ""}</div></div></div>
    <div class="footer-bottom"><span>© 2026 ${PRODUCT_NAME}</span><span>${en ? "Human + AI, side by side." : "Human + AI，并肩把事情做完。"}</span><a href="#top">${en ? "Back to top" : "返回顶部"}<span aria-hidden="true">↑</span></a></div>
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
<meta name="theme-color" content="#08090a"><meta name="color-scheme" content="dark light">
${page.noindex ? '<meta name="robots" content="noindex, follow">' : `<link rel="canonical" href="${origin}${page.path}">`}
${page.alternative ? `<link rel="alternate" hreflang="${page.locale === "zh" ? "en" : "zh-CN"}" href="${origin}${page.alternative}"><link rel="alternate" hreflang="${language}" href="${origin}${page.path}">` : ""}
<meta property="og:type" content="website"><meta property="og:locale" content="${page.locale === "en" ? "en_US" : "zh_CN"}"><meta property="og:site_name" content="${PRODUCT_NAME}"><meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:url" content="${origin}${page.path}"><meta property="og:image" content="${image}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${image}">
<link rel="preload" href="/fonts/inter-variable.woff2" as="font" type="font/woff2" crossorigin>
<link rel="icon" href="/duoflow-logo.svg" type="image/svg+xml">
<link rel="stylesheet" href="/styles.css"><script type="module" src="/client.ts"></script>
</head><body>${page.body}</body></html>`;
}
