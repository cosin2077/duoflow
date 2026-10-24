import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const args = process.argv.slice(2);
const requireDownload = args.includes("--require-download");
assert(
  args.every((arg) => !arg.startsWith("--") || arg === "--require-download"),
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
  check((html.match(/<h1[\s>]/g) ?? []).length === 1, `${route} must have one main heading`);
  check(html.includes('<link rel="canonical"'), `${route} must have a canonical URL`);
  const ids = [...html.matchAll(/\bid="([^"\s]+)"/g)].map((match) => match[1]);
  check(ids.length === new Set(ids).size, `${route} must have unique element IDs`);
  pageBodies.set(route, html);
}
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
const index = await request("/");
const cached = await request("/", { headers: { "If-None-Match": index.headers.get("etag") } });
check(cached.status === 304, "ETag conditional requests must return 304");
const metadata = await request("/downloads/release.json");
let release = null;
if (metadata.status === 200) {
  release = await metadata.json();
  check(
    release &&
      typeof release === "object" &&
      typeof release.version === "string" &&
      /^\d+\.\d+\.\d+$/.test(release.version) &&
      typeof release.filename === "string" &&
      /^Web-Assist-\d+\.\d+\.\d+\.zip$/.test(release.filename) &&
      typeof release.sha256 === "string" &&
      /^[a-f0-9]{64}$/.test(release.sha256) &&
      Number.isSafeInteger(release.bytes) &&
      release.bytes > 0 &&
      typeof release.minimumChromeVersion === "string" &&
      /^\d+(?:\.\d+)*$/.test(release.minimumChromeVersion),
    "Served extension release metadata must be valid",
  );
  for (const route of ["/install/", "/en/install/"]) {
    check(
      pageBodies.get(route).includes(`href="/downloads/${release.filename}"`),
      `${route} must link to the served release`,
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
      `${route} must not advertise a missing ZIP`,
    );
    check(
      html.includes('href="mailto:swiftmatrixo2@example.test"') &&
        html.includes("pnpm --filter @web-assist/extension build"),
      `${route} must offer contact and source-build alternatives`,
    );
  }
}
const image = await request("/og-image.png");
check(
  image.status === 200 && image.headers.get("content-type") === "image/png",
  "Social image must be available",
);
console.log(
  JSON.stringify(
    {
      ok: true,
      assertions,
      pages: routes.length,
      resources: resources.size,
      downloadBundle: release ? "verified" : "not bundled",
      extensionVersion: release?.version ?? null,
    },
    null,
    2,
  ),
);
