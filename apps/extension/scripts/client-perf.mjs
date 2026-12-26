// Run from apps/extension after building. Uses only synthetic data and a loopback SSE provider.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "@playwright/test";

const out = await mkdtemp(join(tmpdir(), "duoflow-perf-"));
console.log(out);
const profile = join(out, "profile"),
  ext = resolve(".output/chrome-mv3");
const guard = (action, ...args) => {
  if (process.env.DF_GUARD)
    execFileSync("python3", [
      process.env.DF_GUARD,
      action,
      "duoflow-playwright-evals",
      "--session",
      process.env.DF_SESSION,
      ...args,
    ]);
};
let packets = [];
let requestAt = 0,
  marker = "",
  slow = false;
const server = createServer(async (req, res) => {
  if (req.method === "GET") {
    res.end("<title>DF benchmark</title>local perf");
    return;
  }
  let text = "";
  for await (const chunk of req) text += chunk;
  const main = slow && text.includes(marker) && text.length > 30000;
  if (main) requestAt = Date.now();
  const title = text.includes("conversation title generator");
  res.writeHead(200, { "Content-Type": "text/event-stream", "Access-Control-Allow-Origin": "*" });
  for (let i = 0; i < (main ? 36 : 1) && !res.destroyed; i++) {
    if (main) packets.push(Date.now());
    const content = main ? " STREAM" + i : title ? "Bench" : " READY";
    res.write(
      "data: " +
        JSON.stringify({
          id: "chatcmpl-fixture",
          object: "chat.completion.chunk",
          model: "e2e-agent",
          created: 123,
          choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
        }) +
        "\n\n",
    );
    if (main) await sleep(180);
  }
  res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
});
let ctx, p;
const results = { switches: [], flows: [], recovery: [] };
async function save() {
  await writeFile(join(out, "result.json"), JSON.stringify(results, null, 2));
}
try {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + server.address().port;
  ctx = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_BIN || "/usr/bin/google-chrome",
    headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    locale: "zh-CN",
    args: [
      "--headless=new",
      "--enable-unsafe-extension-debugging",
      "--disable-component-update",
      "--lang=zh-CN",
    ],
  });
  const tab = ctx.pages()[0],
    browser = await ctx.browser().newBrowserCDPSession();
  const pid = (await browser.send("SystemInfo.getProcessInfo")).processInfo.find(
    (x) => x.type === "browser",
  ).id;
  const tabId = (await (await ctx.newCDPSession(tab)).send("Target.getTargetInfo")).targetInfo
    .targetId;
  guard(
    "bind",
    "--backend",
    "playwright",
    "--browser-pid",
    String(pid),
    "--profile",
    profile,
    "--tab-id",
    tabId,
  );
  guard("check");
  const { id } = await browser.send("Extensions.loadUnpacked", { path: ext });
  const root = "chrome-extension://" + id + "/";
  await tab.goto(url);
  const opt = await ctx.newPage();
  await opt.goto(root + "options.html");
  results.chrome = ctx.browser().version();
  results.version = await opt.evaluate(() => chrome.runtime.getManifest().version);
  assert.equal(results.version, JSON.parse(await readFile("package.json", "utf8")).version);
  await opt.evaluate(async (url) => {
    const r = await chrome.runtime.sendMessage({
      version: 1,
      id: "request_" + crypto.randomUUID(),
      method: "settings.provider.save",
      params: {
        profile: {
          id: "e2e",
          name: "Local",
          kind: "openai-compatible",
          baseUrl: url + "/v1",
          model: "e2e-agent",
          apiKey: "local-fixture",
        },
      },
    });
    if (!r?.ok) throw Error("Local provider configuration failed");
  }, url);
  // The first-install welcome page can steal focus after the provider is configured.
  await ctx
    .waitForEvent("page", {
      predicate: (page) => page.url() === root + "welcome.html",
      timeout: 1200,
    })
    .catch(() => undefined);
  for (const page of ctx.pages()) if (page.url() === root + "welcome.html") await page.close();
  await tab.bringToFront();
  await tab.reload();
  const targetId = await opt.evaluate(async (url) => {
    const target = (await chrome.tabs.query({})).find((t) => t.url === url + "/");
    if (!target) throw Error("Missing benchmark tab");
    await chrome.tabs.update(target.id, { active: true });
    return target.id;
  }, url);
  results.surface = process.argv.includes("--visible-window") ? "visible-window" : "background-tab";
  if (results.surface === "background-tab")
    await opt.evaluate(
      (url) => chrome.tabs.create({ url, active: false }),
      root + "sidepanel.html",
    );
  else {
    // Keep the content tab active in its normal window while rendering the extension
    // page in a second visible window, without hiding it behind a different tab.
    await opt.evaluate(
      (url) =>
        chrome.windows.create({ url, type: "popup", focused: false, width: 420, height: 880 }),
      root + "sidepanel.html",
    );
    await tab.bringToFront();
  }
  for (let i = 0; i < 100 && !p; i++) {
    await sleep(100);
    p = ctx.pages().find((page) => page.url() === root + "sidepanel.html");
  }
  assert.ok(p, "Missing sidepanel");
  await p.setViewportSize({ width: 420, height: 880 });
  const pc = await ctx.newCDPSession(p);
  await pc.send("Performance.enable");
  await pc.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  const heap = async () => {
    await pc.send("HeapProfiler.collectGarbage");
    return Math.round(
      (await pc.send("Performance.getMetrics")).metrics.find((m) => m.name === "JSHeapUsedSize")
        .value / 1048576,
    );
  };
  const click = (label) =>
    p
      .locator('[aria-label="' + label + '"]')
      .first()
      .evaluate((b) => b.click());
  const send = async (tag) => {
    await p.locator(".wa-composer textarea").fill(tag);
    await click("发送指令");
  };
  if (results.surface === "background-tab") {
    await opt.evaluate((id) => chrome.tabs.update(id, { active: true }), targetId);
    await p.waitForFunction(
      () =>
        [...document.querySelectorAll("*")].some((x) =>
          x.shadowRoot?.textContent.includes("DF benchmark"),
        ),
      {},
      { polling: 100, timeout: 10000 },
    );
  }
  await send("PERF-BASE");
  await p.getByText("READY", { exact: true }).last().waitFor();
  await sleep(900);
  const sizes = [1000, 5000, 10000];
  await opt.evaluate(async (sizes) => {
    const db = await new Promise(
      (r) => (indexedDB.open("duoflow").onsuccess = (e) => r(e.target.result)),
    );
    const tx = db.transaction(["messages", "conversations", "runs"], "readwrite"),
      [m, c, r] = ["messages", "conversations", "runs"].map((x) => tx.objectStore(x));
    const read = (t) =>
      new Promise((res) => {
        t.getAll().onsuccess = (e) => res(e.target.result);
      });
    const [msgs, [base], [run]] = await Promise.all([read(m), read(c), read(r)]);
    for (const n of sizes) {
      const id = "conversation_" + crypto.randomUUID(),
        rid = "run_" + crypto.randomUUID(),
        ids = [],
        t = Date.now() - 200000 + n;
      for (let i = 0; i < n; i++) {
        const mid = "message_" + crypto.randomUUID(),
          template = msgs.find((x) => x.role === (i % 2 ? "assistant" : "user"));
        let x = {
          ...template,
          id: mid,
          conversationId: id,
          seq: i + 1,
          createdAt: t - n + i,
          updatedAt: t - n + i,
          content: "DF" + n + "-" + i + " " + "example content for long history. ".repeat(29),
        };
        if (i === n - 11)
          x = {
            ...x,
            role: "system",
            runOutcome: undefined,
            traceDurationMs: undefined,
            runDurationMs: undefined,
            collapsed: undefined,
            content: "Prior conversation on performance testing.",
            contextSummary: {
              mode: "normal",
              throughMessageId: ids[i - 1],
              originalMessageCount: i,
              estimatedTokens: 200000,
            },
          };
        if (i === n - 1) x.content = "END-" + n;
        ids.push(mid);
        m.add(x);
      }
      c.add({
        ...base,
        id,
        currentRunId: rid,
        title: "Perf " + n,
        titleSource: "manual",
        messageIds: ids,
        activeStartSeq: n - 10,
        createdAt: t - n,
        updatedAt: t,
        lastUserMessageAt: t - 2,
        stats: { turns: n / 2, totalTokens: 0 },
      });
      r.add({
        ...run,
        id: rid,
        conversationId: id,
        sessionId: "session_" + crypto.randomUUID(),
        createdAt: t - n,
        updatedAt: t,
      });
    }
    await new Promise((ok, no) => {
      tx.oncomplete = ok;
      tx.onabort = () => no(tx.error);
    });
    db.close();
  }, sizes);
  const snap = (name) => p.screenshot({ path: join(out, name + ".png") });
  const jump = async (n) => {
    guard("check");
    await click("打开历史会话");
    const ms = await p
      .locator('[aria-label="切换到 ' + (n ? "Perf " + n : "Bench") + '"]')
      .evaluate(
        (b, n) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error("Switch did not show the expected last message")),
              20000,
            );
            const root = b.getRootNode(),
              t = performance.now(),
              obs = new MutationObserver(() => {
                if (root.textContent.includes(n ? "END-" + n : "PERF-BASE")) {
                  clearTimeout(timer);
                  obs.disconnect();
                  resolve(Math.round(performance.now() - t));
                }
              });
            obs.observe(root, { childList: true, subtree: true, characterData: true });
            b.click();
          }),
        n,
      );
    await sleep(180);
    return ms;
  };
  for (let i = 0; i < 3; i++)
    for (const n of [1000, 5000, 10000, 0]) {
      const ms = await jump(n);
      const row = { n, ms, ...(i === 2 ? { heap: await heap() } : {}) };
      results.switches.push(row);
      console.log(row);
      if (i === 2 && n) await snap("open" + n);
    }
  await save();
  const state = (n) =>
    opt.evaluate(async (n) => {
      const db = await new Promise(
          (r) => (indexedDB.open("duoflow").onsuccess = (e) => r(e.target.result)),
        ),
        tx = db.transaction([
          "messages",
          "conversations",
          "runs",
          ...(db.objectStoreNames.contains("conversationOrder") ? ["conversationOrder"] : []),
        ]),
        get = (q) => new Promise((r) => (q.onsuccess = (e) => r(e.target.result))),
        c = (await get(tx.objectStore("conversations").getAll())).find(
          (c) => c.title === "Perf " + n,
        );
      const ids = c.messageIds ?? (await get(tx.objectStore("conversationOrder").get(c.id))).ids;
      const run = await get(tx.objectStore("runs").get(c.currentRunId)),
        m = await get(tx.objectStore("messages").get(ids.at(-1)));
      db.close();
      return {
        tabId: run.target?.tabId,
        target: run.target?.url,
        status: run.status,
        count: ids.length,
        tail: m.content.slice(-40),
        outcome: m.runOutcome,
        headerBytes: JSON.stringify(c).length,
      };
    }, n);
  const flow = async (n, stop) => {
    guard("check");
    const before = await state(n);
    const surface = await p.evaluate(async () => {
      const t = performance.now();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return {
        visibility: document.visibilityState,
        twoFramesMs: Math.round(performance.now() - t),
      };
    });

    const worker = ctx.serviceWorkers().find((w) => w.url() === root + "background.js");
    assert.ok(worker);
    await worker.evaluate(() => {
      if (!globalThis.perfReads) {
        for (const proto of [IDBObjectStore.prototype, IDBIndex.prototype]) {
          for (const method of ["get", "getAll"]) {
            const original = proto[method];
            proto[method] = function (...args) {
              const request = original.apply(this, args);
              if ((this.objectStore ?? this).name === "messages") {
                const log = globalThis.perfReads;
                if (method === "get") {
                  const bucket = Math.floor(Date.now() / 10) * 10;
                  log.get[bucket] = (log.get[bucket] ?? 0) + 1;
                } else {
                  const entry = { time: Date.now(), rows: 0 };
                  log.ranges.push(entry);
                  request.addEventListener(
                    "success",
                    () => {
                      entry.rows = request.result.length;
                    },
                    { once: true },
                  );
                }
              }
              return request;
            };
          }
        }
      }
      globalThis.perfReads = { get: {}, ranges: [] };
    });
    marker = "GO-" + n + "-" + Date.now();
    slow = true;
    packets = [];
    requestAt = 0;
    await p.locator(".wa-composer textarea").fill(marker);
    const t = await p.evaluate(
      ({ marker, stop }) => {
        const root = [...document.querySelectorAll("*")].find((x) =>
          x.shadowRoot?.querySelector("button"),
        ).shadowRoot;
        window.obs?.disconnect();
        window.events = [];
        if (!window.received) {
          const connect = chrome.runtime.connect.bind(chrome.runtime);
          chrome.runtime.connect = (...args) => {
            const port = connect(...args);
            if (port.name === "duoflow.assistant-progress")
              port.onMessage.addListener(() => window.received.push(Date.now()));
            return port;
          };
        }
        window.received = [];
        window.confirmAt = 0;
        let last = 0,
          clicked = false;
        window.obs = new MutationObserver(() => {
          if (stop && clicked && !window.confirmAt) {
            const confirm = [...root.querySelectorAll("button")].find(
              (b) => b.textContent.trim() === "确认停止",
            );
            if (confirm) {
              window.confirmAt = Date.now();
              confirm.click();
            }
          }
          if (!root.textContent.includes(marker)) return;
          const hits = root.textContent
            .split(marker)
            .at(-1)
            .match(/STREAM\d+/g);
          if (hits && hits.length > last) {
            last = hits.length;
            window.events.push([Date.now(), last]);
            if (stop && !clicked) {
              const b = root.querySelector(".wa-composer-stop");
              if (b) {
                clicked = true;
                b.click();
              }
            }
          }
        });
        window.obs.observe(root, { childList: true, subtree: true, characterData: true });
        const t = Date.now();
        root.querySelector('[aria-label="发送指令"]').click();
        return t;
      },
      { marker, stop },
    );
    let end, st;
    while (Date.now() - t < 45000) {
      await sleep(80);
      st = await state(n);
      if (st.count >= before.count + 2 && ["aborted", "completed", "failed"].includes(st.status)) {
        end ??= Date.now();
        if (st.outcome) break;
      }
    }
    await sleep(900);
    const [events, confirmed, received] = await p.evaluate(() => [
      window.events,
      window.confirmAt,
      window.received,
    ]);
    const reads = await worker.evaluate(
      ({ t, until }) => {
        const { get, ranges } = globalThis.perfReads;
        const selected = ranges.filter((r) => r.time >= t && r.time < until);
        return {
          get: Object.entries(get).reduce(
            (sum, [time, count]) => sum + (+time >= t - 9 && +time < until ? count : 0),
            0,
          ),
          getAll: selected.length,
          rows: selected.reduce((sum, r) => sum + r.rows, 0),
        };
      },
      { t, until: requestAt },
    );
    const row = {
      n,
      stop,
      reads,
      surface,
      packets: packets.map((time) => time - t),
      received: received.map((time) => time - t),
      dom: events.map(([time]) => time - t),
      requestMs: requestAt - t,
      firstMs: events[0]?.[0] - t,
      updates: events.length,
      gaps: events.slice(1).map(([time], i) => time - events[i][0]),
      stopMs: confirmed ? end - confirmed : null,
      st,
    };
    results.flows.push(row);
    console.log(JSON.stringify(row));
    await save();
    await snap("flow" + n + stop);
    if (results.surface === "background-tab") {
      assert.equal(st.tabId, targetId, "Unexpected target tab");
      assert.equal(st.target, url + "/", "Unexpected target document");
    }
    assert.ok(requestAt >= t && events.length > 0);
    if (stop) assert.ok(confirmed && end >= confirmed);
    else assert.equal(events.at(-1)[1], 36);
    assert.equal(st.outcome, stop ? "aborted" : "success");
    if (!stop) assert.ok(st.tail.endsWith("STREAM35"));
    return st;
  };
  const versions = [];
  pc.on("ServiceWorker.workerVersionUpdated", ({ versions: v }) =>
    versions.push(...v.filter((x) => x.scriptURL === root + "background.js")),
  );
  await pc.send("ServiceWorker.enable");
  for (const n of sizes) {
    await jump(n);
    await flow(n, false);
    const st = await flow(n, true);
    const idx = versions.length;
    await pc.send("ServiceWorker.stopWorker", { versionId: versions.at(-1).versionId });
    await sleep(500);
    const t = Date.now();
    await p.reload();
    await p.waitForFunction(
      (tail) =>
        [...document.querySelectorAll("*")].some((x) => x.shadowRoot?.textContent.includes(tail)),
      st.tail.trim(),
      { polling: 50, timeout: 20000 },
    );
    const after = await state(n);
    assert.equal(after.tail, st.tail);
    assert.equal(after.outcome, "aborted");
    assert.ok(versions.slice(idx).some((x) => x.runningStatus === "stopped"));
    results.recovery.push({ n, ms: Date.now() - t, heap: await heap() });
    await snap("recover" + n);
    await save();
  }
  const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
  results.budgets = sizes.map((n) => {
    const switchMs = median(results.switches.filter((row) => row.n === n).map((row) => row.ms));
    const { gaps, requestMs, reads } = results.flows.find((row) => row.n === n && !row.stop);
    const { stopMs } = results.flows.find((row) => row.n === n && row.stop);
    const maxGapMs = Math.max(...gaps);
    return {
      n,
      switchMs,
      requestMs,
      stopMs,
      maxGapMs,
      medianGapMs: median(gaps),
      pass:
        switchMs <= 300 &&
        requestMs <= 1000 &&
        stopMs <= 300 &&
        maxGapMs <= 250 &&
        gaps.length > 0 &&
        reads.get + reads.rows < 2 * n,
    };
  });
  await save();
  console.table(results.budgets);
  if (process.argv.includes("--strict") && results.budgets.some((row) => !row.pass))
    process.exitCode = 1;
} catch (e) {
  await p?.screenshot({ path: join(out, "failure.png"), timeout: 3000 }).catch(() => {});
  throw e;
} finally {
  await ctx?.close();
  server.closeAllConnections();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
