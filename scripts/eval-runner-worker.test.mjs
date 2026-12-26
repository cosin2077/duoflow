import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  loadExternalSuiteConfig,
  parseLiveCaseLine,
  parseWorkerArgs,
  redactSecrets,
  resolveApiBase,
  stripAnsi,
} from "./eval-runner-worker.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = path.join(__dirname, "eval-runner-worker.mjs");

test("resolveApiBase 规范化不同格式的 Server URL", () => {
  assert.equal(
    resolveApiBase("https://duoflow.example.com"),
    "https://duoflow.example.com/duoflow/api",
  );
  assert.equal(
    resolveApiBase("https://duoflow.example.com/duoflow"),
    "https://duoflow.example.com/duoflow/api",
  );
  assert.equal(
    resolveApiBase("https://duoflow.example.com/duoflow/console/"),
    "https://duoflow.example.com/duoflow/api",
  );
  assert.equal(
    resolveApiBase("https://duoflow.example.com/duoflow/api/"),
    "https://duoflow.example.com/duoflow/api",
  );
  assert.equal(resolveApiBase("http://127.0.0.1:8787/api"), "http://127.0.0.1:8787/api");
});

test("stripAnsi 与 redactSecrets 清理终端色码并脱敏敏感凭据", () => {
  assert.equal(stripAnsi("\u001b[32mPASS\u001b[0m task-1"), "PASS task-1");
  const redacted = redactSecrets(
    "Authorization: Bearer super-secret-token-123456 apiKey=sk-abc12345678901234567",
    ["super-secret-token-123456"],
  );
  assert.doesNotMatch(redacted, /super-secret-token-123456/);
  assert.doesNotMatch(redacted, /sk-abc12345678901234567/);
  assert.match(redacted, /\[REDACTED\]/);
});

test("parseLiveCaseLine 解析结构化 [EVAL_CASE]、Playwright 与 Vitest 行", () => {
  const c1 = parseLiveCaseLine(
    '[EVAL_CASE] {"taskId":"wa-31","status":"passed","durationSec":18.4,"turns":7}',
  );
  assert.deepEqual(c1, {
    taskId: "wa-31",
    status: "passed",
    durationSec: 18.4,
    turns: 7,
    error: null,
  });

  const c2 = parseLiveCaseLine("✓ 1 [chromium] › bench.spec.ts:12:5 › click-modal-btn (1.2s)");
  assert.equal(c2?.taskId, "click-modal-btn");
  assert.equal(c2?.status, "passed");
  assert.equal(c2?.durationSec, 1.2);

  const c3 = parseLiveCaseLine("× evals/agent-micro.bench.ts > retry-recovery 450ms");
  assert.equal(c3?.taskId, "retry-recovery");
  assert.equal(c3?.status, "failed");
  assert.equal(c3?.durationSec, 0.45);

  assert.equal(parseLiveCaseLine("Normal info log line"), null);
});

test("parseWorkerArgs 与 loadExternalSuiteConfig 解析 CLI 参数与外部配置", () => {
  const parsed = parseWorkerArgs(
    [
      "--server",
      "http://127.0.0.1:9000",
      "--token",
      "tok-xyz",
      "--id",
      "gpu-node-1",
      "--name",
      "GPU Node 1",
      "--suites",
      "agent-core-micro,webarena-verified",
      "--poll-ms",
      "5000",
      "--once",
    ],
    {},
  );
  assert.equal(parsed.server, "http://127.0.0.1:9000");
  assert.equal(parsed.token, "tok-xyz");
  assert.equal(parsed.runnerId, "gpu-node-1");
  assert.equal(parsed.runnerName, "GPU Node 1");
  assert.deepEqual(parsed.suites, ["agent-core-micro", "webarena-verified"]);
  assert.equal(parsed.pollMs, 5000);
  assert.equal(parsed.once, true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "df-worker-cfg-"));
  try {
    const cfgPath = path.join(tmpDir, "suites.json");
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        suites: {
          "custom-bench": {
            command: ["node", "runner.mjs"],
            args: ["--out", "{{outputFile}}"],
            taskIdsFlag: "--tasks",
            modelFlag: "--model",
          },
        },
      }),
    );
    const loaded = loadExternalSuiteConfig(cfgPath);
    assert.ok(loaded["custom-bench"]);
    assert.equal(loaded["custom-bench"].supportsTaskIds, true);
    assert.equal(loaded["custom-bench"].supportsModelOverride, true);
    const inv = loaded["custom-bench"].buildInvocation(
      {
        jobId: "job-1",
        suite: "custom-bench",
        options: { taskIds: ["31", "149"], model: "test-model" },
      },
      "/tmp/out.json",
    );
    assert.equal(inv.command, "node");
    assert.deepEqual(inv.args, [
      "runner.mjs",
      "--out",
      "/tmp/out.json",
      "--tasks",
      "31,149",
      "--model",
      "test-model",
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("eval-runner-worker --once 端到端领取任务、推送实时日志与用例、自动上传结果并完成任务", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "df-worker-e2e-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // 写入一个模拟评测脚本：输出 [EVAL_CASE] 并在 --out 路径生成评测报告 JSON（即使存在失败用例 exitCode=1 也应上传）
  const fakeSuiteScript = path.join(tmpDir, "fake-suite.mjs");
  fs.writeFileSync(
    fakeSuiteScript,
    `
import fs from "node:fs";
const outIdx = process.argv.indexOf("--out");
const outFile = outIdx >= 0 ? process.argv[outIdx + 1] : "";
console.log("Starting fake benchmark suite...");
console.log('[EVAL_CASE] {"taskId":"t-1","status":"passed","durationSec":1.2,"turns":3}');
console.log('[EVAL_CASE] {"taskId":"t-2","status":"failed","durationSec":2.5,"turns":5,"error":"assertion failed"}');
fs.writeFileSync(outFile, JSON.stringify({
  suite: "fake-bench",
  model: "mock-model-v1",
  cases: [
    { taskId: "t-1", passed: true, passAt1: true, durationSec: 1.2, turns: 3 },
    { taskId: "t-2", passed: false, passAt1: false, durationSec: 2.5, turns: 5, error: "assertion failed" }
  ]
}));
process.exit(1);
`,
  );

  const cfgPath = path.join(tmpDir, "runner.json");
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({
      suites: {
        "fake-bench": {
          command: [process.execPath, fakeSuiteScript],
          args: ["--out", "{{outputFile}}"],
          taskIdsFlag: "--tasks",
        },
      },
    }),
  );

  // 启动最小化本地 mock API 服务器记录 worker 交互
  const recorded = {
    pulls: [],
    progress: [],
    uploads: [],
    completes: [],
  };
  let claimedOnce = false;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    const url = req.url || "";

    assert.equal(req.headers.authorization, "Bearer mock-secret-token-xyz");

    if (req.method === "POST" && url === "/duoflow/api/evals/runners/pull") {
      recorded.pulls.push(body);
      if (!claimedOnce) {
        claimedOnce = true;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            job: {
              jobId: "evaljob-e2e-1",
              suite: "fake-bench",
              claimToken: "claim-tok-e2e",
              options: {
                taskIds: ["t-1", "t-2"],
                label: "e2e-smoke",
                verdict: "experiment",
              },
            },
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, job: null }));
      return;
    }

    if (req.method === "POST" && url === "/duoflow/api/evals/jobs/evaljob-e2e-1/progress") {
      recorded.progress.push(body);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, cancelRequested: false }));
      return;
    }

    if (req.method === "POST" && url === "/duoflow/api/evals/runs") {
      recorded.uploads.push(body);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, run: { runId: body.runId } }));
      return;
    }

    if (req.method === "POST" && url === "/duoflow/api/evals/jobs/evaljob-e2e-1/complete") {
      recorded.completes.push(body);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, job: { jobId: "evaljob-e2e-1", status: body.status } }));
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: `Unexpected route ${req.method} ${url}` }));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        WORKER_SCRIPT,
        "--server",
        baseUrl,
        "--token",
        "mock-secret-token-xyz",
        "--id",
        "test-runner",
        "--name",
        "Test Runner",
        "--suites",
        "fake-bench",
        "--config",
        cfgPath,
        "--poll-ms",
        "1000",
        "--once",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) {
        reject(new Error(`Worker exited with ${code}: ${stderr}`));
      } else {
        resolve(code);
      }
    });
  });

  assert.equal(exitCode, 0);
  assert.equal(recorded.pulls.length, 1);
  assert.deepEqual(recorded.pulls[0].suites, ["fake-bench"]);

  const allCases = recorded.progress.flatMap((p) => p.cases || []);
  assert.ok(allCases.some((c) => c.taskId === "t-1" && c.status === "passed"));
  assert.ok(allCases.some((c) => c.taskId === "t-2" && c.status === "failed"));

  assert.equal(recorded.uploads.length, 1);
  assert.equal(recorded.uploads[0].suite, "fake-bench");
  assert.equal(recorded.uploads[0].label, "e2e-smoke");
  assert.equal(recorded.uploads[0].cases.length, 2);

  assert.equal(recorded.completes.length, 1);
  assert.equal(recorded.completes[0].status, "completed");
  assert.equal(recorded.completes[0].resultRunId, recorded.uploads[0].runId);
  assert.equal(recorded.completes[0].progress.passed, 1);
  assert.equal(recorded.completes[0].progress.failed, 1);
});
