export type Locale = "zh" | "en";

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
export const logo = `<svg class="brand-mark" viewBox="0 0 36 36" aria-hidden="true" focusable="false"><rect width="36" height="36" rx="10"/><path d="m7 12 5 13 6-13 6 13 5-13"/></svg>`;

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
  return `<a class="skip-link" href="#main">${en ? "Skip to content" : "跳转到内容"}</a>
    <header class="site-header" id="top">
      <div class="container header-inner">
        <a class="brand" href="${home}" aria-label="Web Assist ${en ? "home" : "首页"}">${logo}<span>Web Assist<span class="brand-period">.</span></span></a>
        <button class="menu-toggle" type="button" aria-expanded="false" aria-controls="navigation" aria-label="${en ? "Open navigation" : "打开导航"}" data-open-label="${en ? "Open navigation" : "打开导航"}" data-close-label="${en ? "Close navigation" : "关闭导航"}" hidden><span></span><span></span></button>
        <nav class="navigation" id="navigation" aria-label="${en ? "Main navigation" : "主导航"}">
          <a href="${home}#product">${en ? "Product" : "产品能力"}</a>
          <a href="${home}#workflow">${en ? "How it works" : "使用方式"}</a>
          <a href="${home}#control">${en ? "Your control" : "自主掌控"}</a>
          <a href="${home}#faq">${en ? "FAQ" : "常见问题"}</a>
          <div class="nav-actions"><a class="language-link" href="${alternative}" lang="${en ? "zh-CN" : "en"}" aria-label="${en ? "切换到中文" : "Switch to English"}">${en ? "中文" : "EN"}</a>
          <a class="button button-small" href="${pathFor(locale, "install")}">${en ? "Get started" : "开始使用"}${arrow}</a></div>
        </nav>
      </div>
    </header>`;
}

export function footer(locale: Locale): string {
  const en = locale === "en";
  const home = pathFor(locale);
  return `<footer class="site-footer"><div class="container">
    <div class="footer-top"><div><a class="brand" href="${home}">${logo}<span>Web Assist<span class="brand-period">.</span></span></a><p>${en ? "A little less friction.<br>A lot more possibility." : "让工作流畅一点。<br>让可能更多一点。"}</p></div>
    <div class="footer-links"><div><span>${en ? "Explore" : "探索产品"}</span><a href="${home}#product">${en ? "Capabilities" : "产品能力"}</a><a href="${home}#demo">${en ? "Interactive demo" : "交互演示"}</a><a href="${pathFor(locale, "install")}">${en ? "Installation guide" : "安装指南"}</a></div>
    <div><span>${en ? "Resources" : "了解更多"}</span><a href="${home}#faq">${en ? "Common questions" : "常见问题"}</a><a href="${pathFor(locale, "privacy")}">${en ? "Privacy policy" : "隐私政策"}</a><a href="/tos/">${en ? "Terms of service" : "服务条款"}</a></div>
    <div><span>${en ? "Say hello" : "联系团队"}</span><a href="mailto:swiftmatrixo2@example.test">${en ? "Get in touch" : "邮件联系"}${arrow}</a><span class="footer-contact">swiftmatrixo2@example.test</span></div></div></div>
    <div class="footer-bottom"><span>© 2026 Web Assist</span><span>${en ? "Built for the way you work." : "为你的工作方式而生。"}</span><a href="#top">${en ? "Back to top" : "返回顶部"}<span aria-hidden="true">↑</span></a></div>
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
}

export function document(page: Page): string {
  const origin = "https://wa.example.test";
  const title = escapeHtml(page.title);
  const description = escapeHtml(page.description);
  const language = page.locale === "zh" ? "zh-CN" : "en";
  return `<!doctype html>
<html lang="${language}"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><meta name="description" content="${description}">
<meta name="theme-color" content="#f7f8f2"><meta name="color-scheme" content="light">
${page.noindex ? '<meta name="robots" content="noindex, follow">' : `<link rel="canonical" href="${origin}${page.path}">`}
${page.alternative ? `<link rel="alternate" hreflang="${page.locale === "zh" ? "en" : "zh-CN"}" href="${origin}${page.alternative}"><link rel="alternate" hreflang="${language}" href="${origin}${page.path}">` : ""}
<meta property="og:type" content="website"><meta property="og:site_name" content="Web Assist"><meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:url" content="${origin}${page.path}"><meta property="og:image" content="${origin}/og-image.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/styles.css"><script type="module" src="/client.ts"></script>
</head><body>${page.body}</body></html>`;
}
