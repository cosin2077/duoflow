import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { loadLocalEvalEnv, readExtensionBuildMeta } from "../eval-env.mjs";

const __dirname = resolve(fileURLToPath(new URL(".", import.meta.url)));
export const REPO_ROOT = resolve(__dirname, "..", "..");
export const DEFAULT_EXTENSION_PATH = resolve(REPO_ROOT, "apps/extension/.output/chrome-mv3");

export const VIEWPORT_PRESETS = {
  "desktop-1440": { width: 1440, height: 960, deviceScaleFactor: 2 },
  "desktop-1280": { width: 1280, height: 900, deviceScaleFactor: 2 },
  "narrow-860": { width: 860, height: 900, deviceScaleFactor: 2 },
  "narrow-600": { width: 600, height: 900, deviceScaleFactor: 2 },
  "sidepanel-420": { width: 420, height: 780, deviceScaleFactor: 2 },
  "sidepanel-short": { width: 420, height: 600, deviceScaleFactor: 2 },
  "sidepanel-320": { width: 320, height: 720, deviceScaleFactor: 2 },
};

export const SCENARIO_NAMES = [
  "sidepanel-fresh",
  "sidepanel-chat-flow",
  "sidepanel-narrow",
  "options-full-matrix",
  "options-narrow",
  "inpage-overlay",
];

/**
 * Resolves a usable Chromium binary path (prefers Playwright's cached binary if present,
 * otherwise falls back to system Chromium / Chrome).
 */
export function resolveChromiumExecutable() {
  if (process.env.DUOFLOW_CHROMIUM_PATH && existsSync(process.env.DUOFLOW_CHROMIUM_PATH)) {
    return process.env.DUOFLOW_CHROMIUM_PATH;
  }
  const candidates = [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function loadPlaywrightChromium() {
  const require = createRequire(resolve(REPO_ROOT, "apps/extension/package.json"));
  const { chromium } = require("@playwright/test");
  return chromium;
}

/**
 * Parses CLI flags shared by `ux-bigbang.mjs` and `func-bigbang.mjs`.
 * @param {string[]} argv
 */
export function parseBigBangArgs(argv) {
  const options = {
    real: false,
    single: false,
    filmstrip: false,
    scenario: null,
    viewport: null,
    steps: null,
    paceMs: 220,
    replay: null,
    outDir: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--real") options.real = true;
    else if (arg === "--single") options.single = true;
    else if (arg === "--filmstrip") options.filmstrip = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--scenario" && argv[i + 1]) {
      options.scenario = argv[++i];
      options.single = true;
    } else if (arg === "--viewport" && argv[i + 1]) {
      options.viewport = argv[++i];
    } else if (arg === "--steps" && argv[i + 1]) {
      options.steps = Math.max(1, Number.parseInt(argv[++i], 10) || 24);
    } else if (arg === "--pace-ms" && argv[i + 1]) {
      options.paceMs = Math.max(0, Number.parseInt(argv[++i], 10) || 220);
    } else if (arg === "--replay" && argv[i + 1]) {
      options.replay = argv[++i];
    } else if (arg === "--out-dir" && argv[i + 1]) {
      options.outDir = argv[++i];
    }
  }
  return options;
}

/**
 * Resolves viewport dimensions from preset name or custom `{ width, height }`.
 * @param {string | { width: number; height: number; deviceScaleFactor?: number }} viewport
 */
export function resolveViewport(viewport = "desktop-1280") {
  if (typeof viewport === "object" && viewport !== null) {
    return {
      width: viewport.width ?? 1280,
      height: viewport.height ?? 900,
      deviceScaleFactor: viewport.deviceScaleFactor ?? 2,
    };
  }
  return VIEWPORT_PRESETS[viewport] ?? VIEWPORT_PRESETS["desktop-1280"];
}

/**
 * Computes WCAG 2.1 contrast ratio between two RGB colors (`[r, g, b]` in 0..255).
 */
export function computeContrastRatio(rgbA, rgbB) {
  const luminance = ([r, g, b]) => {
    const channel = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const l1 = luminance(rgbA);
  const l2 = luminance(rgbB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

function createFixtureHtml(title, heading, bodyParagraphs) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 780px; margin: 40px auto; padding: 0 24px; line-height: 1.7; color: #18181b; background: #fafafa; }
    h1 { font-size: 28px; margin-bottom: 12px; }
    article p { margin: 16px 0; font-size: 16px; }
    .card { background: #fff; border: 1px solid #e4e4e7; border-radius: 12px; padding: 20px; margin-top: 24px; }
  </style>
</head>
<body>
  <main>
    <h1>${heading}</h1>
    <article>
      ${bodyParagraphs.map((p) => `<p>${p}</p>`).join("\n      ")}
    </article>
    <section class="card" id="interactive-card">
      <h2>Fixture Controls</h2>
      <p id="fixture-status">Ready for DuoFlow verification.</p>
      <button id="fixture-btn" type="button" onclick="document.getElementById('fixture-status').textContent='Button clicked'">Click Fixture Button</button>
    </section>
  </main>
</body>
</html>`;
}

/**
 * Starts a local zero-config HTTP server providing:
 * 1) Fixture web pages (`/article`, `/excluded`) for content-script / overlay / sidepanel binding
 * 2) An OpenAI-compatible mock LLM endpoint (`/v1/chat/completions`, `/v1/models`) returning
 *    deterministic streamed SSE or JSON replies (and recording every HTTP status for 5xx checks).
 */
export async function startFixtureServer() {
  const requests = [];
  const serverErrors = [];

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = req.method ?? "GET";
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString("utf8");

    const record = { method, pathname: url.pathname, status: 200 };
    requests.push(record);

    const finishJson = (status, payload) => {
      record.status = status;
      if (status >= 500) serverErrors.push(record);
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "*",
      });
      res.end(JSON.stringify(payload));
    };

    if (method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET,POST,OPTIONS",
        "access-control-allow-headers": "*",
      });
      res.end();
      return;
    }

    if (url.pathname === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (url.pathname === "/health") {
      finishJson(200, { ok: true });
      return;
    }

    if (url.pathname === "/article" || url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        createFixtureHtml("DuoFlow BigBang Fixture Article", "Browser Agent Architecture Notes", [
          "DuoFlow integrates a native Chrome Manifest V3 Side Panel, in-page selection tools, and an Options settings workbench.",
          "Selecting this sentence should activate the floating selection toolbar with Highlight, Translate, Explain, Annotate, and Ask Agent actions.",
          "The excluded sites allow users to block content script, floating status badge, and MAIN-world fetch/XHR hook injection on sensitive domains.",
        ]),
      );
      return;
    }

    if (url.pathname === "/excluded") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        createFixtureHtml("Sensitive Site Fixture", "Sensitive Banking Fixture", [
          "When this host is added to excludedSitePatterns, DuoFlow must not inject its floating badge or content-script overlay.",
        ]),
      );
      return;
    }

    if (url.pathname === "/v1/models") {
      finishJson(200, {
        object: "list",
        data: [{ id: "duoflow-mock-model", object: "model" }],
      });
      return;
    }

    if (url.pathname === "/v1/chat/completions") {
      let parsed = {};
      try {
        parsed = bodyText ? JSON.parse(bodyText) : {};
      } catch {
        parsed = {};
      }
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
      const lastUser = [...messages]
        .reverse()
        .find((m) => m?.role === "user" && typeof m?.content === "string");
      const promptSnippet = (lastUser?.content ?? "hello").slice(0, 80);
      const replyText = `Mock DuoFlow reply for: ${promptSnippet}\n\n- Verified page context and streaming rendering.\n- Zero external LLM credentials required.`;

      if (parsed.stream) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          "access-control-allow-origin": "*",
        });
        const id = `chatcmpl_bigbang_${Date.now()}`;
        const created = Math.floor(Date.now() / 1000);
        const parts = [replyText.slice(0, 36), replyText.slice(36)];
        for (const delta of parts) {
          res.write(
            `data: ${JSON.stringify({
              id,
              object: "chat.completion.chunk",
              created,
              model: parsed.model ?? "duoflow-mock-model",
              choices: [
                { index: 0, delta: { role: "assistant", content: delta }, finish_reason: null },
              ],
            })}\n\n`,
          );
        }
        res.write(
          `data: ${JSON.stringify({
            id,
            object: "chat.completion.chunk",
            created,
            model: parsed.model ?? "duoflow-mock-model",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 120, completion_tokens: 42, total_tokens: 162 },
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      finishJson(200, {
        id: `chatcmpl_bigbang_${Date.now()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: parsed.model ?? "duoflow-mock-model",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: replyText },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 42, total_tokens: 162 },
      });
      return;
    }

    finishJson(404, { error: "not_found", path: url.pathname });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    port,
    requests,
    serverErrors,
    async close() {
      await new Promise((resolveClose) => server.close(resolveClose));
    },
  };
}

/**
 * Ensures the built extension output exists; throws an actionable error otherwise.
 */
export function assertBuiltExtension(extensionPath = DEFAULT_EXTENSION_PATH) {
  const manifestPath = resolve(extensionPath, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(
      `Built extension missing at ${extensionPath}. Run \`pnpm --filter @duoflow/extension build\` first.`,
    );
  }
  return readExtensionBuildMeta({ extensionOutputPath: extensionPath });
}

/**
 * Calls DuoFlow's trusted background RPC from an extension page (`options.html` / `sidepanel.html`).
 */
export async function extensionRpc(page, method, params = {}) {
  return page.evaluate(
    async ({ methodName, methodParams }) => {
      const response = await chrome.runtime.sendMessage({
        version: 1,
        id: `request_${crypto.randomUUID()}`,
        method: methodName,
        params: methodParams,
      });
      if (!response?.ok) {
        throw new Error(response?.error?.message ?? `RPC ${methodName} failed`);
      }
      return response.value;
    },
    { methodName: method, methodParams: params },
  );
}

/**
 * Collects layout, vertical-text-crush, ghost-overlay, and offscreen-popover diagnostics
 * from the active document (piercing open ShadowRoots).
 */
export async function inspectPageLayout(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docOverflowX = Math.max(
      0,
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );

    const roots = [document];
    const seenRoots = new Set(roots);
    const collectShadowRoots = (root) => {
      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot && !seenRoots.has(el.shadowRoot)) {
          seenRoots.add(el.shadowRoot);
          roots.push(el.shadowRoot);
          collectShadowRoots(el.shadowRoot);
        }
      }
    };
    collectShadowRoots(document);

    let maxContainerOverflowX = docOverflowX;
    const crushedHeadings = [];
    const ghostOverlays = [];
    const offscreenPopovers = [];
    const fontSizes = new Set();

    for (const root of roots) {
      for (const el of root.querySelectorAll("*")) {
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") continue;
        if (el.closest?.("[hidden]")) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;

        if (
          el.classList?.contains("wa-opt-content") ||
          el.classList?.contains("wa-panel") ||
          el.classList?.contains("wa-settings-flow")
        ) {
          const ov = Math.max(0, el.scrollWidth - el.clientWidth);
          if (ov > maxContainerOverflowX) maxContainerOverflowX = ov;
        }

        if (
          el.childNodes.length === 1 &&
          el.childNodes[0].nodeType === 3 &&
          el.textContent?.trim()
        ) {
          fontSizes.add(style.fontSize);
        }

        const tag = el.tagName.toLowerCase();
        if (["h1", "h2", "h3", "strong", "button", "label"].includes(tag)) {
          const text = (el.textContent ?? "").replace(/\s+/gu, " ").trim();
          const fs = Number.parseFloat(style.fontSize) || 12;
          if (
            text.length >= 4 &&
            rect.width > 0 &&
            rect.width <= fs * 1.8 &&
            rect.height >= fs * 3.5 &&
            !el.classList?.contains("wa-sr-only")
          ) {
            crushedHeadings.push({
              tag,
              text: text.slice(0, 32),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            });
          }
        }

        if (
          (style.position === "fixed" || style.position === "absolute") &&
          Number.parseFloat(style.opacity) === 0 &&
          style.pointerEvents !== "none" &&
          rect.width > vw * 0.6 &&
          rect.height > vh * 0.6
        ) {
          ghostOverlays.push({
            tag,
            cls: typeof el.className === "string" ? el.className.slice(0, 60) : "",
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          });
        }

        const role = el.getAttribute?.("role");
        if (role === "menu" || role === "listbox" || role === "dialog" || role === "tooltip") {
          if (rect.right > vw + 4 || rect.left < -4 || rect.bottom > vh + 4 || rect.top < -4) {
            offscreenPopovers.push({
              role,
              left: Math.round(rect.left),
              right: Math.round(rect.right),
              top: Math.round(rect.top),
              bottom: Math.round(rect.bottom),
              vw,
              vh,
            });
          }
        }
      }
    }

    const bodyTextLen = (document.body?.innerText ?? "").trim().length;
    const shadowTextLen = roots
      .slice(1)
      .reduce((acc, r) => acc + (r.textContent ?? "").trim().length, 0);

    return {
      viewport: { width: vw, height: vh },
      overflowX: Math.round(maxContainerOverflowX),
      docOverflowX: Math.round(docOverflowX),
      blankCollapse: bodyTextLen + shadowTextLen < 12,
      crushedHeadings: crushedHeadings.slice(0, 8),
      ghostOverlays: ghostOverlays.slice(0, 5),
      offscreenPopovers: offscreenPopovers.slice(0, 5),
      fontSizeCount: fontSizes.size,
    };
  });
}

/**
 * Audits WCAG text contrast across visible text elements (piercing open ShadowRoots).
 * Returns elements failing 4.5:1 (normal) or 3.0:1 (large >= 18.66px bold / 24px regular).
 */
export async function inspectPageContrast(page, options = {}) {
  const maxIssues = options.maxIssues ?? 12;
  return page.evaluate((limit) => {
    const parseColor = (str) => {
      if (!str || str === "transparent") return null;
      const m = str.match(
        /rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i,
      );
      if (!m) return null;
      return {
        r: Number(m[1]),
        g: Number(m[2]),
        b: Number(m[3]),
        a: m[4] === undefined ? 1 : Number(m[4]),
      };
    };

    const blend = (fg, bg) => ({
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
      a: 1,
    });

    const luminance = ({ r, g, b }) => {
      const ch = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
    };

    const ratio = (c1, c2) => {
      const l1 = luminance(c1);
      const l2 = luminance(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const effectiveBg = (el) => {
      const stack = [];
      let cur = el;
      while (cur) {
        if (cur.nodeType === 1) {
          const bg = parseColor(getComputedStyle(cur).backgroundColor);
          if (bg && bg.a > 0) stack.push(bg);
          if (bg && bg.a >= 0.99) break;
        }
        cur = cur.parentElement ?? cur.getRootNode?.()?.host ?? null;
      }
      const isDark =
        document.documentElement.dataset.theme === "dark" ||
        getComputedStyle(document.documentElement).colorScheme === "dark";
      let base = isDark ? { r: 9, g: 9, b: 11, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        base = blend(stack[i], base);
      }
      return base;
    };

    const roots = [document];
    const seen = new Set(roots);
    const collect = (r) => {
      for (const el of r.querySelectorAll("*")) {
        if (el.shadowRoot && !seen.has(el.shadowRoot)) {
          seen.add(el.shadowRoot);
          roots.push(el.shadowRoot);
          collect(el.shadowRoot);
        }
      }
    };
    collect(document);

    const issues = [];
    const dedup = new Set();

    for (const root of roots) {
      for (const el of root.querySelectorAll("*")) {
        if (issues.length >= limit) break;
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") continue;
        if (Number.parseFloat(style.opacity) < 0.7) continue;
        if (el.closest?.("[hidden], :disabled, [aria-disabled='true']")) continue;
        if (el.classList?.contains("wa-sr-only")) continue;

        const hasDirectText = [...el.childNodes].some(
          (n) => n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0,
        );
        if (!hasDirectText) continue;

        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;

        const fgRaw = parseColor(style.color);
        if (!fgRaw || fgRaw.a < 0.5) continue;
        const bg = effectiveBg(el);
        const fg = fgRaw.a < 1 ? blend(fgRaw, bg) : fgRaw;

        const cr = ratio(fg, bg);
        const fs = Number.parseFloat(style.fontSize) || 12;
        const fw = Number.parseInt(style.fontWeight, 10) || 400;
        const isLarge = fs >= 24 || (fs >= 18.66 && fw >= 700);
        const threshold = isLarge ? 3.0 : 4.5;

        if (cr < threshold) {
          const text = (el.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 40);
          const key = `${text}::${style.color}`;
          if (dedup.has(key)) continue;
          dedup.add(key);
          issues.push({
            text,
            tag: el.tagName.toLowerCase(),
            ratio: Number(cr.toFixed(2)),
            threshold,
            color: style.color,
            bg: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
          });
        }
      }
    }

    return { issueCount: issues.length, issues };
  }, maxIssues);
}

/**
 * Samples CLS (via PerformanceObserver) and rAF frame jank over a short window.
 */
export async function measurePageMotion(page, durationMs = 450) {
  return page.evaluate(async (ms) => {
    let cls = 0;
    let observer;
    try {
      observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (!entry.hadRecentInput && typeof entry.value === "number") {
            cls += entry.value;
          }
        }
      });
      observer.observe({ type: "layout-shift", buffered: true });
    } catch {
      // layout-shift may be unsupported on some surfaces
    }

    const deltas = [];
    let prev = performance.now();
    const end = prev + ms;
    await new Promise((done) => {
      const tick = (now) => {
        deltas.push(now - prev);
        prev = now;
        if (now < end) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
    observer?.disconnect();

    const maxFrameMs = deltas.length ? Math.round(Math.max(...deltas)) : 0;
    const jankFrames = deltas.filter((d) => d > 50).length;
    return {
      cls: Number(cls.toFixed(4)),
      frames: deltas.length,
      maxFrameMs,
      jankFrames,
    };
  }, durationMs);
}

/**
 * Main Coding-Agent disposable probe session wrapper (mirrors Simio's `withProbeSession`).
 *
 * Launches an isolated Chromium profile with the built DuoFlow MV3 extension + local mock LLM/fixture server,
 * exposes ergonomic helpers (`openOptions`, `openSidepanel`, `openFixture`, `rpc`, `setTheme`, `setLocale`,
 * `setViewport`, `clickText`, `shot`, `inspectLayout`, `inspectContrast`, `measureMotion`, `findings`),
 * and writes `<name>-result.json` into `outDir`.
 */
export async function withProbeSession(config, runner) {
  const {
    name = "probe",
    outDir,
    scenario = "options-full-matrix",
    viewport = "desktop-1280",
    real = false,
    extensionPath = DEFAULT_EXTENSION_PATH,
    paceMs = 180,
  } = config;

  if (!outDir) {
    throw new Error(
      "withProbeSession requires `outDir` (e.g. path.dirname(fileURLToPath(import.meta.url))).",
    );
  }
  mkdirSync(outDir, { recursive: true });
  const buildMeta = assertBuiltExtension(extensionPath);
  const vp = resolveViewport(viewport);
  const fixtureServer = await startFixtureServer();
  const profileDir = mkdtempSync(join(tmpdir(), "duoflow-bigbang-"));

  const chromium = loadPlaywrightChromium();
  const executablePath = resolveChromiumExecutable();
  const context = await chromium.launchPersistentContext(profileDir, {
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: vp.deviceScaleFactor,
    locale: "zh-CN",
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      "--headless=new",
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      "--lang=zh-CN",
      "--no-sandbox",
      "--no-first-run",
      "--no-default-browser-check",
    ],
  });

  const findings = [];
  const screenshots = [];
  const consoleErrors = [];
  const pageErrors = [];
  let activePage = context.pages()[0] ?? (await context.newPage());

  const attachErrorListeners = (targetPage, label) => {
    targetPage.on("pageerror", (err) => {
      pageErrors.push({ surface: label, message: err.message });
    });
    targetPage.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (!text.includes("net::ERR_FILE_NOT_FOUND") && !text.includes("favicon.ico")) {
          consoleErrors.push({ surface: label, message: text });
        }
      }
    });
  };

  try {
    const workerPromise =
      context.serviceWorkers()[0] ?? context.waitForEvent("serviceworker", { timeout: 15_000 });
    const fixturePage = activePage;
    attachErrorListeners(fixturePage, "fixture");
    await fixturePage.goto(`${fixtureServer.baseUrl}/article`, { waitUntil: "domcontentloaded" });
    const worker = await workerPromise;
    const extId = new URL(worker.url()).host;
    await fixturePage.waitForTimeout(250);

    const openOptions = async (query = "") => {
      const p = await context.newPage();
      attachErrorListeners(p, "options");
      await p.setViewportSize({ width: vp.width, height: vp.height });
      await p.goto(`chrome-extension://${extId}/options.html${query}`, {
        waitUntil: "networkidle",
      });
      await p.waitForSelector(".wa-opt-nav-item, .wa-settings-view", { timeout: 15_000 });
      await p.waitForTimeout(paceMs);
      activePage = p;
      return p;
    };

    const openSidepanel = async (customViewport) => {
      const svp = customViewport ? resolveViewport(customViewport) : vp;
      await fixturePage.bringToFront();
      const url = `chrome-extension://${extId}/sidepanel.html`;
      const before = new Set(context.pages());
      const opened = new Promise((resolvePage, rejectPage) => {
        const timer = setTimeout(
          () => rejectPage(new Error("Timed out opening sidepanel.html")),
          15_000,
        );
        const onPage = (cand) => {
          if (before.has(cand)) return;
          const check = () => {
            if (cand.url() === url) {
              clearTimeout(timer);
              context.off("page", onPage);
              resolvePage(cand);
            }
          };
          cand.on("framenavigated", check);
          check();
        };
        context.on("page", onPage);
      });
      await worker.evaluate(async (targetUrl) => {
        await chrome.tabs.create({ url: targetUrl, active: false });
      }, url);
      const p = await opened;
      attachErrorListeners(p, "sidepanel");
      await p.waitForLoadState("load");
      await p.setViewportSize({ width: svp.width, height: svp.height });
      await p.waitForTimeout(Math.max(300, paceMs));
      activePage = p;
      return p;
    };

    const openFixture = async (pathname = "/article") => {
      await fixturePage.setViewportSize({ width: vp.width, height: vp.height });
      await fixturePage.goto(`${fixtureServer.baseUrl}${pathname}`, { waitUntil: "networkidle" });
      await fixturePage.bringToFront();
      await fixturePage.waitForTimeout(Math.max(300, paceMs));
      activePage = fixturePage;
      return fixturePage;
    };

    const rpc = async (method, params = {}) => {
      const currentUrl = activePage.url();
      if (currentUrl.startsWith(`chrome-extension://${extId}/`)) {
        return extensionRpc(activePage, method, params);
      }
      const helper = await context.newPage();
      try {
        await helper.goto(`chrome-extension://${extId}/options.html`, {
          waitUntil: "domcontentloaded",
        });
        return await extensionRpc(helper, method, params);
      } finally {
        await helper.close();
      }
    };

    const configureProvider = async () => {
      if (real) {
        loadLocalEvalEnv(REPO_ROOT);
        const baseUrl = process.env.DUOFLOW_EVAL_BASE_URL;
        const model = process.env.DUOFLOW_EVAL_MODEL;
        const apiKey = process.env.DUOFLOW_EVAL_API_KEY;
        if (!baseUrl || !model || !apiKey) {
          throw new Error(
            "--real mode requires DUOFLOW_EVAL_BASE_URL, DUOFLOW_EVAL_MODEL, and DUOFLOW_EVAL_API_KEY in .env or environment.",
          );
        }
        await rpc("settings.provider.save", {
          profile: {
            id: "bigbang-real",
            name: "BigBang Real",
            kind: "openai-compatible",
            baseUrl,
            model,
            apiKey,
          },
        });
        return;
      }
      await rpc("settings.provider.save", {
        profile: {
          id: "bigbang-mock",
          name: "BigBang Mock",
          kind: "openai-compatible",
          baseUrl: `${fixtureServer.baseUrl}/v1`,
          model: "duoflow-mock-model",
          apiKey: "bigbang-local-mock-key",
        },
      });
    };

    const setLocale = async (locale = "zh-CN") => {
      const normalized = locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
      const snap = await rpc("settings.get", {});
      await rpc("settings.agent.save", {
        settings: { ...snap.agent, uiLocale: normalized },
      });
      await activePage.waitForTimeout(250);
    };

    const setTheme = async (theme = "light") => {
      const normalized = theme === "dark" ? "dark" : "light";
      try {
        const snap = await rpc("settings.get", {});
        await rpc("settings.agent.save", {
          settings: { ...snap.agent, uiTheme: normalized },
        });
      } catch {
        // fallback to media/attribute emulation only
      }
      await activePage.emulateMedia({ colorScheme: normalized });
      await activePage.evaluate((mode) => {
        document.documentElement.setAttribute("data-wa-opt-theme", mode);
        document.documentElement.dataset.theme = mode;
        document.documentElement.style.colorScheme = mode;
        const root = document.querySelector(".wa-root");
        if (root) {
          root.dataset.theme = mode;
          root.style.colorScheme = mode;
        }
      }, normalized);
      await activePage.waitForTimeout(220);
    };

    const setViewport = async (nextViewport) => {
      const resolved = resolveViewport(nextViewport);
      await activePage.setViewportSize({ width: resolved.width, height: resolved.height });
      await activePage.waitForTimeout(180);
    };

    const clickText = async (labels, targetPage = activePage) => {
      const list = Array.isArray(labels) ? labels : [labels];
      for (const text of list) {
        const loc = targetPage.getByText(text, { exact: false }).first();
        if (await loc.count()) {
          try {
            await loc.click({ timeout: 3000 });
            await targetPage.waitForTimeout(paceMs);
            return true;
          } catch {
            // try next label
          }
        }
      }
      return false;
    };

    const shot = async (label, options = {}) => {
      const target = options.page ?? activePage;
      const safeLabel = label.replace(/[^a-zA-Z0-9_-]+/gu, "-");
      const filePath = resolve(outDir, `${name}-${safeLabel}.png`);
      await target.screenshot({ path: filePath, fullPage: options.fullPage === true });
      screenshots.push(filePath);
      return filePath;
    };

    await configureProvider();

    if (scenario === "options-full-matrix" || scenario === "options-narrow") {
      await openOptions();
    } else if (scenario === "inpage-overlay") {
      await openFixture("/article");
    } else {
      await openSidepanel(scenario === "sidepanel-narrow" ? "sidepanel-320" : "sidepanel-420");
    }

    await runner({
      context,
      extId,
      fixtureServer,
      fixturePage,
      get page() {
        return activePage;
      },
      openOptions,
      openSidepanel,
      openFixture,
      rpc,
      setLocale,
      setTheme,
      setViewport,
      clickText,
      shot,
      inspectLayout: (p = activePage) => inspectPageLayout(p),
      inspectContrast: (p = activePage, opts) => inspectPageContrast(p, opts),
      measureMotion: (ms = 450, p = activePage) => measurePageMotion(p, ms),
      findings,
      screenshots,
    });

    for (const err of consoleErrors) {
      findings.push({ kind: "console_error", detail: err });
    }
    for (const err of pageErrors) {
      findings.push({ kind: "page_error", detail: err });
    }
    for (const err of fixtureServer.serverErrors) {
      findings.push({ kind: "http_5xx", detail: err });
    }

    const result = {
      name,
      scenario,
      viewport: vp,
      real,
      build: buildMeta,
      timestamp: new Date().toISOString(),
      findingCount: findings.length,
      findings,
      screenshots,
      consoleErrorCount: consoleErrors.length,
      pageErrorCount: pageErrors.length,
      http5xxCount: fixtureServer.serverErrors.length,
    };

    const resultPath = resolve(outDir, `${name}-result.json`);
    writeFileSync(resultPath, JSON.stringify(result, null, 2));
    return result;
  } finally {
    await context.close().catch(() => undefined);
    await fixtureServer.close().catch(() => undefined);
    rmSync(profileDir, { recursive: true, force: true });
  }
}
