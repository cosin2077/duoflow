import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SITE_CONTACT } from "../src/html.ts";
import { install } from "../src/install.ts";
import { DISTRIBUTION_VERSION, versionSentence } from "../src/versions.ts";

const args = process.argv.slice(2);
const requireDownload = args.includes("--require-download");
const expectedLogoSha256 = args.find((arg) => arg.startsWith("--logo-sha256="))?.split("=")[1];
assert(
  args.every(
    (arg) =>
      !arg.startsWith("--") ||
      arg === "--require-download" ||
      /^--logo-sha256=[a-f0-9]{64}$/.test(arg),
  ),
  "Unknown verification option",
);
const base = new URL(args.find((arg) => !arg.startsWith("--")) ?? "http://127.0.0.1:8790");
assert(
  ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname),
  "Verification is for a local website instance.",
);
const routes = ["/", "/en/", "/install/", "/en/install/", "/privacy/", "/en/privacy/", "/tos/"];
const pageBodies = new Map();
const resources = new Set();
let assertions = 0;
function check(condition, message) {
  assert(condition, message);
  assertions += 1;
}
async function request(path, options) {
  return fetch(new URL(path, base), { signal: AbortSignal.timeout(5000), ...options });
}

for (const route of routes) {
  const response = await request(route);
  check(response.status === 200, `${route} must return 200`);
  check(response.headers.get("content-type")?.startsWith("text/html"), `${route} must be HTML`);
  check(
    response.headers.get("cache-control")?.includes("no-transform"),
    `${route} must disable edge HTML rewriting`,
  );
  check(
    response.headers.get("content-security-policy")?.includes("connect-src 'none'"),
    `${route} must have the site CSP`,
  );
  const html = await response.text();
  check(!/deepseek/i.test(html), `${route} must avoid vendor-promotional placeholders`);
  check((html.match(/<h1[\s>]/g) ?? []).length === 1, `${route} must have one main heading`);
  check(html.includes('<link rel="canonical"'), `${route} must have a canonical URL`);
  const ids = [...html.matchAll(/\bid="([^"\s]+)"/g)].map((match) => match[1]);
  check(ids.length === new Set(ids).size, `${route} must have unique element IDs`);
  pageBodies.set(route, html);
}
// Copy contracts use the built HTML; this HTTP verifier does not click pages.
const zhHome = pageBodies.get("/");
const enHome = pageBodies.get("/en/");
check(
  /<a[^>]+href="\/install\/"[^>]*>下载开发预览版<\/a>/.test(zhHome),
  "Chinese primary link must say 下载开发预览版",
);
check(
  enHome.includes(">Download the developer preview</a>"),
  "English primary link must name the developer preview",
);
for (const route of ["/", "/install/", "/privacy/"]) {
  const html = pageBodies.get(route);
  check(html.includes('href="/tos/">服务条款（英文）'), `${route} must label English terms`);
  check(
    !/智能保护|受保护模式|自主模式|full-access/.test(html),
    `${route} must avoid retired permission names`,
  );
}
check(
  zhHome.includes("Chrome 138+ · 开发预览 · 需自备模型 · 基础使用不需要 Server"),
  "Hero must state preview requirements",
);
for (const label of [
  "教我做一遍",
  "改造当前页面",
  "跨页对比看板",
  "翻页导出 CSV",
  "深度可溯源调研",
  "本地预设，不调用模型或操作真实网页",
]) {
  check(zhHome.includes(label), `Demo must include ${label}`);
}
for (const [key, attribute] of [
  ["teach", 'data-demo-decision="approve"'],
  ["overlay", "data-copy-demo"],
  ["compare", "data-copy-demo"],
  ["extract", "data-download-checklist"],
  ["research", "data-download-checklist"],
]) {
  const panel = zhHome
    .split(`data-demo-scenario="${key}"`)[1]
    ?.split('class="demo-caption"')[0]
    ?.split("data-demo-scenario=")[0];
  check(
    (panel?.match(new RegExp(`<button[^>]*${attribute}`, "g")) ?? []).length === 1,
    `${key} must have one primary result button`,
  );
}
check(
  !pageBodies.get("/privacy/").includes(">服务条款<"),
  "Chinese privacy must not contain unqualified terms link text",
);
check(
  pageBodies.get("/en/privacy/").includes('href="/tos/">Terms of service'),
  "English privacy must keep English terms text",
);
const chineseVersionSentence = versionSentence("zh");
const englishVersionSentence = versionSentence("en");
for (const route of ["/install/", "/en/install/"]) {
  if (route.startsWith("/en/")) {
    check(
      pageBodies.get(route).includes(englishVersionSentence),
      "English install must explain versions in English",
    );
    check(
      !pageBodies.get(route).includes(chineseVersionSentence),
      "English install must not mix in Chinese version sentence",
    );
  } else {
    check(
      pageBodies.get(route).includes(chineseVersionSentence),
      `${route} must show the Chinese version sentence`,
    );
  }
}
// Exercise both template branches without packaging or modifying the extension.
for (const locale of ["zh", "en"]) {
  for (const release of [
    null,
    {
      version: DISTRIBUTION_VERSION,
      filename: `DuoFlow-${DISTRIBUTION_VERSION}.zip`,
      sha256: "0".repeat(64),
      bytes: 1024,
      minimumChromeVersion: "138",
    },
  ]) {
    const html = install(locale, release);
    if (locale === "en") {
      check(
        html.includes(englishVersionSentence),
        `English install must explain versions with release=${Boolean(release)}`,
      );
    } else {
      check(
        html.includes(chineseVersionSentence),
        `${locale} install must show Chinese versions with release=${Boolean(release)}`,
      );
    }
  }
}
for (const [route, warning] of [
  ["/install/", "读取和更改您在所有网站上的数据"],
  ["/en/install/", "Read and change all your data on all websites"],
]) {
  check(
    pageBodies.get(route).includes(warning),
    `${route} must preview Chrome's site-data permission warning`,
  );
  check(
    pageBodies
      .get(route)
      .includes(route.startsWith("/en/") ? "page reading and actions" : "读取网页和执行页面操作"),
    `${route} must explain the permission`,
  );
}
for (const [route, phrase] of [
  ["/install/", "PDF 阅读器"],
  ["/en/install/", "PDF viewer"],
]) {
  check(pageBodies.get(route).includes(phrase), `${route} must explain PDF page restrictions`);
}
for (const [route, warnings] of [
  ["/install/", ["读取您的浏览记录", "显示通知"]],
  ["/en/install/", ["Read your browsing history", "Display notifications"]],
]) {
  for (const warning of warnings)
    check(pageBodies.get(route).includes(warning), `${route} must preview ${warning}`);
}
const installCopy = pageBodies.get("/install/");
check(
  installCopy.includes(chineseVersionSentence),
  "Install must distinguish distribution and upstream versions",
);
check(
  installCopy.includes("请保留扩展文件夹") && installCopy.includes("尚未上架扩展商店"),
  "Install must warn about keeping the extension folder and store status",
);
for (const [route, html] of pageBodies) {
  for (const match of html.matchAll(/\b(?:href|src)="([^"\s]+)"/g)) {
    if (match[1].startsWith("mailto:") || match[1].startsWith("https:")) continue;
    const target = new URL(match[1], new URL(route, base));
    check(target.origin === base.origin, "Interface assets must be self hosted");
    if (target.hash) {
      const destination = pageBodies.get(target.pathname);
      check(
        destination?.includes(`id="${target.hash.slice(1)}"`),
        `${route}: ${match[1]} anchor must exist`,
      );
    }
    resources.add(target.pathname);
  }
}
for (const resource of resources) {
  const response = await request(resource, { method: "HEAD" });
  check(response.status === 200, `${resource} must be reachable with HEAD`);
  if (resource.startsWith("/assets/")) {
    check(
      response.headers.get("cache-control")?.includes("immutable"),
      `${resource} must have immutable caching`,
    );
  }
}
const health = await request("/health");
check(health.status === 200 && (await health.json()).ok === true, "Health endpoint must succeed");
for (const [path, target] of [
  ["/privacy", "/privacy/"],
  ["/tos", "/tos/"],
  ["/privacy.html", "/privacy/"],
  ["/tos.html", "/tos/"],
  ["/en", "/en/"],
  ["/favicon.svg", "/duoflow-logo.svg"],
]) {
  const response = await request(path, { redirect: "manual" });
  check(
    response.status === 308 && response.headers.get("location") === target,
    `${path} must redirect to ${target}`,
  );
}
for (const path of [
  "/unknown",
  "/assets/missing.js",
  "/.env",
  "/package.json",
  "/scripts/serve.mjs",
  "/%2e%2e/%2e%2e/etc/passwd",
]) {
  const response = await request(path);
  check(response.status === 404, `${path} must return 404`);
  check((await response.text()).includes("PAGE NOT FOUND"), "404 must use the designed error page");
}
const unsupported = await request("/", { method: "POST" });
check(unsupported.status === 405, "Unsupported methods must return 405");
const index = await request("/", { headers: { "Accept-Encoding": "gzip" } });
check(
  index.headers.get("content-encoding") === "gzip",
  "HTML responses must support gzip compression",
);
check(
  index.headers.get("vary")?.toLowerCase().includes("accept-encoding"),
  "Compressed responses must declare Vary: Accept-Encoding",
);
const cached = await request("/", {
  headers: { "Accept-Encoding": "gzip", "If-None-Match": index.headers.get("etag") },
});
check(cached.status === 304, "ETag conditional requests must return 304");
const logo = await request("/duoflow-logo.png");
check(
  logo.status === 200 && logo.headers.get("content-type") === "image/png",
  "Canonical logo must be served as PNG",
);
check(
  !logo.headers.get("cache-control")?.includes("immutable"),
  "Unversioned branding must remain revalidatable",
);
const logoBytes = Buffer.from(await logo.arrayBuffer());
const logoSha256 = createHash("sha256").update(logoBytes).digest("hex");
check(
  logoBytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  "Logo must contain actual PNG bytes",
);
if (expectedLogoSha256)
  check(logoSha256 === expectedLogoSha256, "Served logo must match the expected canonical image");
const legacyLogo = await request("/favicon.svg");
const vectorLogo = await request("/duoflow-logo.svg");
check(
  vectorLogo.status === 200 && vectorLogo.headers.get("content-type") === "image/svg+xml",
  "The canonical viewfinder SVG must be available",
);
const vectorBytes = Buffer.from(await vectorLogo.arrayBuffer());
check(
  Buffer.from(await legacyLogo.arrayBuffer()).equals(vectorBytes),
  "Legacy favicon URL must resolve to the canonical SVG",
);
const vector = vectorBytes.toString("utf8");
check(
  (vector.match(/<path\b/g) ?? []).length === 4 &&
    vector.includes('cx="32" cy="32" r="6" fill="#FDE047"'),
  "The vector mark must be the four-corner viewfinder and yellow centre",
);
for (const [route, html] of pageBodies) {
  check(
    html.includes('<link rel="icon" href="/duoflow-logo.svg" type="image/svg+xml">'),
    `${route} must use the canonical favicon`,
  );
}
const metadata = await request("/downloads/release.json");
let release = null;
if (metadata.status === 200) {
  release = await metadata.json();
  check(
    release &&
      typeof release === "object" &&
      typeof release.version === "string" &&
      /^\d+\.\d+\.\d+$/.test(release.version) &&
      release.version === DISTRIBUTION_VERSION &&
      typeof release.filename === "string" &&
      /^DuoFlow-\d+\.\d+\.\d+\.zip$/.test(release.filename) &&
      typeof release.sha256 === "string" &&
      /^[a-f0-9]{64}$/.test(release.sha256) &&
      Number.isSafeInteger(release.bytes) &&
      release.bytes > 0 &&
      typeof release.minimumChromeVersion === "string" &&
      /^\d+(?:\.\d+)*$/.test(release.minimumChromeVersion),
    "Served extension release metadata must be valid",
  );
  for (const route of ["/install/", "/en/install/"]) {
    const html = pageBodies.get(route);
    check(
      html.includes(
        `href="https://github.com/cosin2077/duoflow/releases/download/v${release.version}/${release.filename}"`,
      ),
      `${route} must link primary download to GitHub Releases`,
    );
    check(
      html.includes(`href="/downloads/${release.filename}"`),
      `${route} must include the local mirror download link when bundled`,
    );
  }
  const download = await request(`/downloads/${release.filename}`);
  check(
    download.status === 200 && download.headers.get("content-type") === "application/zip",
    "Extension ZIP must be downloadable",
  );
  check(
    download.headers.get("content-disposition")?.includes("attachment"),
    "Download must have attachment disposition",
  );
  const bytes = Buffer.from(await download.arrayBuffer());
  check(
    bytes.byteLength === release.bytes &&
      createHash("sha256").update(bytes).digest("hex") === release.sha256,
    "Served extension ZIP must match its release checksum",
  );
} else {
  check(metadata.status === 404, "Missing metadata must return 404");
  check(!requireDownload, "Release verification requires an extension download bundle");
  for (const route of ["/install/", "/en/install/"]) {
    const html = pageBodies.get(route);
    check(
      !/href="\/downloads\/[^"]+\.zip"/.test(html),
      `${route} must not advertise a missing local ZIP`,
    );
    check(
      html.includes(
        'href="https://github.com/cosin2077/duoflow/releases/latest/download/DuoFlow-latest.zip"',
      ) &&
        html.includes('href="https://github.com/cosin2077/duoflow/releases"') &&
        html.includes("pnpm --filter @duoflow/extension build"),
      `${route} must link to GitHub Releases and source-build instructions`,
    );
  }
}
const image = await request("/og-image.png");
check(
  image.status === 200 && image.headers.get("content-type") === "image/png",
  "Social image must be available",
);
const imageVersion = createHash("sha256")
  .update(Buffer.from(await image.arrayBuffer()))
  .digest("hex")
  .slice(0, 12);
for (const [route, html] of pageBodies) {
  check(
    html.includes(`/og-image.png?v=${imageVersion}`),
    `${route} must version the social image by its actual content`,
  );
}
console.log(
  JSON.stringify(
    {
      ok: true,
      assertions,
      pages: routes.length,
      resources: resources.size,
      downloadBundle: release ? "verified" : "not bundled",
      extensionVersion: release?.version ?? null,
      logoSha256,
    },
    null,
    2,
  ),
);
