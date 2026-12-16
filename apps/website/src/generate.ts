import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PRODUCT_NAME } from "@duoflow/brand";
import { home } from "./home.ts";
import type { Locale, Page } from "./html.ts";
import {
  document,
  escapeHtml,
  footer,
  GITHUB_REPO_URL,
  header,
  pathFor,
  SITE_CONTACT,
  SITE_ORIGIN,
} from "./html.ts";
import type { ExtensionRelease } from "./install.ts";
import { install } from "./install.ts";
import { privacy } from "./privacy.ts";

const root = new URL("../", import.meta.url);
let release: ExtensionRelease | null = null;
const releaseFile = new URL("public/downloads/release.json", root);
const includeLocalDownload = process.env.WA_INCLUDE_LOCAL_DOWNLOAD === "1";
if (includeLocalDownload) {
  try {
    const parsed: unknown = JSON.parse(await readFile(releaseFile, "utf8"));
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !("version" in parsed) ||
      typeof parsed.version !== "string" ||
      !("filename" in parsed) ||
      typeof parsed.filename !== "string" ||
      !/^DuoFlow-\d+\.\d+\.\d+\.zip$/.test(parsed.filename) ||
      !("sha256" in parsed) ||
      typeof parsed.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(parsed.sha256) ||
      !("bytes" in parsed) ||
      typeof parsed.bytes !== "number" ||
      parsed.bytes <= 0 ||
      !("minimumChromeVersion" in parsed) ||
      typeof parsed.minimumChromeVersion !== "string"
    )
      throw new Error("Invalid extension release metadata. Run package:extension again.");
    const bytes = await readFile(new URL(`public/downloads/${parsed.filename}`, root));
    if (
      bytes.byteLength !== parsed.bytes ||
      createHash("sha256").update(bytes).digest("hex") !== parsed.sha256
    ) {
      throw new Error("Extension release checksum mismatch. Run package:extension again.");
    }
    release = parsed as ExtensionRelease;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    // Missing metadata is permitted; metadata referencing a missing ZIP is an error.
    try {
      await stat(releaseFile);
      throw new Error(
        "Release metadata exists but its ZIP is missing. Run package:extension again.",
      );
    } catch (metadataError) {
      if (
        !(metadataError instanceof Error) ||
        !("code" in metadataError) ||
        metadataError.code !== "ENOENT"
      )
        throw metadataError;
    }
  }
}

const pages: Page[] = [];
for (const locale of ["zh", "en"] as const) {
  const en = locale === "en";
  const alternative: Locale = en ? "zh" : "en";
  pages.push(
    {
      locale,
      path: pathFor(locale),
      alternative: pathFor(alternative),
      title: en
        ? `${PRODUCT_NAME} — Human + AI browser workflow`
        : `${PRODUCT_NAME} — Human + AI 的双人搭档工作流`,
      description: en
        ? `${PRODUCT_NAME} is an open-source native Chrome MV3 AI Agent. Teach skills by showing, restyle pages live, compare tabs, paginate to CSV, and run cited research.`
        : `${PRODUCT_NAME} 是住在 Chrome 侧栏里的开源原生 AI Agent。演示学技能、实时改网页、跨页对比看板、翻页导 CSV 与可溯源深研。`,
      body: home(locale),
    },
    {
      locale,
      path: pathFor(locale, "install"),
      alternative: pathFor(alternative, "install"),
      title: en ? `Get started — ${PRODUCT_NAME}` : `开始使用 — ${PRODUCT_NAME}`,
      description: en
        ? `Install ${PRODUCT_NAME} in Chrome, configure your model, and start your first browser task.`
        : `安装 ${PRODUCT_NAME} Chrome 扩展，配置自己的模型，开始第一个浏览器任务。`,
      body: install(locale, release),
    },
    {
      locale,
      path: pathFor(locale, "privacy"),
      alternative: pathFor(alternative, "privacy"),
      title: en ? `Privacy policy — ${PRODUCT_NAME}` : `隐私政策 — ${PRODUCT_NAME}`,
      description: en
        ? `Learn how ${PRODUCT_NAME} handles page content, local storage, connected services and browser permissions.`
        : `了解 ${PRODUCT_NAME} 的页面访问、本地存储、连接服务、数据处理与浏览器权限。`,
      body: privacy(locale),
    },
  );
}

const siteHost = new URL(SITE_ORIGIN).host;
const rawTerms = await readFile(new URL("legal/terms.html", import.meta.url), "utf8");
const terms = rawTerms
  .replaceAll("{{SITE_ORIGIN}}", escapeHtml(SITE_ORIGIN))
  .replaceAll("{{SITE_HOST}}", escapeHtml(siteHost))
  .replaceAll("{{SITE_CONTACT}}", escapeHtml(SITE_CONTACT))
  .replaceAll("{{GITHUB_REPO_URL}}", escapeHtml(GITHUB_REPO_URL));
const termHeadings = [...terms.matchAll(/<h2 id="([\w-]+)">\d+\. ([^<]+)<\/h2>/g)];
const termToc = termHeadings
  .map(
    (match) =>
      `<li><a href="#${escapeHtml(match[1] ?? "")}">${escapeHtml(match[2] ?? "")}</a></li>`,
  )
  .join("");
pages.push({
  locale: "en",
  path: "/tos/",
  title: `Terms of service — ${PRODUCT_NAME}`,
  description: `Open-source terms of use for ${PRODUCT_NAME} (MIT License).`,
  body: `${header("en", "tos")}<main id="main" class="container"><div class="page-head"><span class="eyebrow">OPEN-SOURCE · MIT LICENSE</span><h1>Terms of service.</h1><p class="page-meta">Updated December 2026 · Open-source edition</p><p>Simple, open-source-friendly terms for an exploratory project. Use it freely, review AI output, and stay in control of your own providers.</p></div><details class="mobile-toc"><summary>On this page</summary><ol>${termToc}</ol></details><div class="legal-layout"><aside class="page-toc" aria-label="Contents"><span>CONTENTS</span><ol>${termToc}</ol></aside><article class="legal-content">${terms}</article></div></main>${footer("en")}`,
});
pages.push({
  locale: "zh",
  path: "/404/",
  title: `页面未找到 — ${PRODUCT_NAME}`,
  description: `这个页面暂时不存在，返回 ${PRODUCT_NAME} 官网继续探索。`,
  noindex: true,
  body: `${header("zh")}<main id="main" class="container not-found"><span class="eyebrow">404 · PAGE NOT FOUND</span><h1>这个页面，<br>暂时不在这里。</h1><p>地址可能已变更，回到首页继续探索。</p><a class="button" href="/">返回首页 <span aria-hidden="true">↗</span></a></main>${footer("zh")}`,
});

const imageVersion = createHash("sha256")
  .update(await readFile(new URL("public/og-image.png", root)))
  .digest("hex")
  .slice(0, 12);
for (const page of pages) {
  const directory = new URL(`.pages${page.path}`, root);
  await mkdir(directory, { recursive: true });
  await writeFile(new URL("index.html", directory), document({ ...page, imageVersion }));
}
for (const filename of ["client.ts", "styles.css", "demo.css"]) {
  await copyFile(new URL(filename, import.meta.url), new URL(`.pages/${filename}`, root));
}
await writeFile(
  new URL("public/robots.txt", root),
  `User-agent: *\nAllow: /\nDisallow: /404/\n\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`,
);
const sitemapEntries = [
  ["/", "/en/"],
  ["/install/", "/en/install/"],
  ["/privacy/", "/en/privacy/"],
]
  .flatMap(([zhPath, enPath]) => [
    `  <url><loc>${SITE_ORIGIN}${zhPath}</loc><xhtml:link rel="alternate" hreflang="zh-CN" href="${SITE_ORIGIN}${zhPath}"/><xhtml:link rel="alternate" hreflang="en" href="${SITE_ORIGIN}${enPath}"/></url>`,
    `  <url><loc>${SITE_ORIGIN}${enPath}</loc><xhtml:link rel="alternate" hreflang="zh-CN" href="${SITE_ORIGIN}${zhPath}"/><xhtml:link rel="alternate" hreflang="en" href="${SITE_ORIGIN}${enPath}"/></url>`,
  ])
  .concat([`  <url><loc>${SITE_ORIGIN}/tos/</loc></url>`])
  .join("\n");
await writeFile(
  new URL("public/sitemap.xml", root),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${sitemapEntries}\n</urlset>\n`,
);
console.log(
  `Generated ${pages.length} static pages in ${fileURLToPath(new URL(".pages/", root))}${release ? `; extension v${release.version}` : "; without a download bundle"}.`,
);
