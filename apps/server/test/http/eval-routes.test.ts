import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";

const API = "/duoflow/api";
const AUTH_HEADER = { authorization: "Bearer test-eval-token" };

test("Evals API 支持上传、幂等更新、筛选趋势、A/B 对比、任务矩阵、标注修改与删除", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-evals-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_TOKEN: "test-eval-token" },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  // 1. 未鉴权访问应被拒绝
  const unauth = await app.inject({
    method: "GET",
    url: `${API}/console/evals/runs`,
  });
  assert.equal(unauth.statusCode, 401);

  // 2. 上传 base 运行（自动根据 cases 推导 summary / dimensions / failureBuckets）
  const baseUpload = await app.inject({
    method: "POST",
    url: `${API}/evals/runs`,
    headers: AUTH_HEADER,
    payload: {
      runId: "wa-hard30-v0.99.71",
      suite: "webarena-verified",
      subset: "hard-30",
      label: "v0.99.71 Baseline",
      extensionVersion: "0.99.71",
      gitSha: "aaaa1111",
      model: "claude-opus-4-6",
      verdict: "baseline",
      createdAt: "2026-12-23T12:00:00.000Z",
      externalBaselines: [{ name: "OpenAI CUA", passRate: 0.581 }],
      cases: [
        {
          taskId: 101,
          site: "shopping",
          taskType: "retrieve",
          passed: true,
          passAt1: true,
          durationSec: 42.5,
          turns: 8,
          totalTokens: 20000,
          stopReason: "agent_exited",
          trajectoryId: "20261223T120000Z-abc101",
        },
        {
          taskId: 102,
          site: "reddit",
          taskType: "mutate",
          passed: false,
          passAt1: false,
          durationSec: 120.0,
          turns: 20,
          totalTokens: 55000,
          stopReason: "stream_timeout",
          failureBucket: "network_timeout",
        },
        {
          taskId: 103,
          site: "gitlab",
          taskType: "navigate",
          passed: true,
          passAt1: true,
          durationSec: 30.0,
          turns: 6,
          totalTokens: 15000,
          stopReason: "agent_exited",
        },
      ],
    },
  });
  assert.equal(baseUpload.statusCode, 201);
  const baseBody = baseUpload.json();
  assert.equal(baseBody.ok, true);
  assert.equal(baseBody.created, true);
  assert.equal(baseBody.run.summary.total, 3);
  assert.equal(baseBody.run.summary.passed, 2);
  assert.equal(baseBody.run.summary.failed, 1);
  assert.equal(baseBody.run.summary.passRate, 0.6667);
  assert.equal(baseBody.run.summary.passAt1Rate, 0.6667);
  assert.equal(baseBody.run.dimensions.bySite.shopping.passRate, 1);
  assert.equal(baseBody.run.failureBuckets.network_timeout, 1);

  // 3. 同一 runId 再次上传应幂等更新 (200, created: false)
  const idempotentUpload = await app.inject({
    method: "POST",
    url: `${API}/evals/runs`,
    headers: AUTH_HEADER,
    payload: {
      runId: "wa-hard30-v0.99.71",
      suite: "webarena-verified",
      subset: "hard-30",
      label: "v0.99.71 Baseline",
      extensionVersion: "0.99.71",
      gitSha: "aaaa1111",
      model: "claude-opus-4-6",
      verdict: "baseline",
      createdAt: "2026-12-23T12:00:00.000Z",
      externalBaselines: [{ name: "OpenAI CUA", passRate: 0.581 }],
      cases: [
        {
          taskId: 101,
          site: "shopping",
          taskType: "retrieve",
          passed: true,
          passAt1: true,
          durationSec: 42.5,
          turns: 8,
          totalTokens: 20000,
          stopReason: "agent_exited",
          trajectoryId: "20261223T120000Z-abc101",
        },
        {
          taskId: 102,
          site: "reddit",
          taskType: "mutate",
          passed: false,
          passAt1: false,
          durationSec: 120.0,
          turns: 20,
          totalTokens: 55000,
          stopReason: "stream_timeout",
          failureBucket: "network_timeout",
        },
        {
          taskId: 103,
          site: "gitlab",
          taskType: "navigate",
          passed: true,
          passAt1: true,
          durationSec: 30.0,
          turns: 6,
          totalTokens: 15000,
          stopReason: "agent_exited",
        },
      ],
    },
  });
  assert.equal(idempotentUpload.statusCode, 200);
  assert.equal(idempotentUpload.json().created, false);

  // 4. 上传 head 运行：102 修复（retry_passed），103 回归失败，101 保持通过
  const headUpload = await app.inject({
    method: "POST",
    url: `${API}/evals/runs`,
    headers: AUTH_HEADER,
    payload: {
      runId: "wa-hard30-v0.101.11",
      suite: "webarena-verified",
      subset: "hard-30",
      label: "v0.101.11 Final",
      extensionVersion: "0.101.11",
      gitSha: "bbbb2222",
      model: "claude-opus-4-6",
      verdict: "ship",
      createdAt: "2026-12-25T02:00:00.000Z",
      externalBaselines: [{ name: "OpenAI CUA", passRate: 0.581 }],
      cases: [
        {
          taskId: 101,
          site: "shopping",
          taskType: "retrieve",
          passed: true,
          passAt1: true,
          durationSec: 35.0,
          turns: 7,
          totalTokens: 18000,
          stopReason: "agent_exited",
        },
        {
          taskId: 102,
          site: "reddit",
          taskType: "mutate",
          passed: true,
          passAt1: false,
          retryPassed: true,
          durationSec: 65.0,
          retryDurationSec: 50.0,
          turns: 11,
          retryTurns: 9,
          totalTokens: 32000,
          stopReason: "agent_exited",
        },
        {
          taskId: 103,
          site: "gitlab",
          taskType: "navigate",
          passed: false,
          passAt1: false,
          durationSec: 90.0,
          turns: 15,
          totalTokens: 40000,
          stopReason: "agent_exited",
          failureBucket: "early_exit_loading",
        },
      ],
    },
  });
  assert.equal(headUpload.statusCode, 201);
  assert.equal(headUpload.json().run.summary.retryFlippedCount, 1);

  // 5. 列表与趋势查询
  const listRes = await app.inject({
    method: "GET",
    url: `${API}/console/evals/runs?suite=webarena-verified`,
    headers: AUTH_HEADER,
  });
  assert.equal(listRes.statusCode, 200);
  const listBody = listRes.json();
  assert.equal(listBody.total, 2);
  assert.equal(listBody.suites.length, 1);
  assert.equal(listBody.suites[0].trend.length, 2);
  assert.equal(listBody.suites[0].trend[0].runId, "wa-hard30-v0.99.71");
  assert.equal(listBody.suites[0].trend[1].runId, "wa-hard30-v0.101.11");

  // 6. 单次运行详情
  const detailRes = await app.inject({
    method: "GET",
    url: `${API}/console/evals/runs/wa-hard30-v0.101.11`,
    headers: AUTH_HEADER,
  });
  assert.equal(detailRes.statusCode, 200);
  assert.equal(detailRes.json().run.cases.length, 3);
  assert.equal(detailRes.json().run.cases[1].status, "retry_passed");

  // 7. A/B 对比
  const compareRes = await app.inject({
    method: "GET",
    url: `${API}/console/evals/compare?base=wa-hard30-v0.99.71&head=wa-hard30-v0.101.11`,
    headers: AUTH_HEADER,
  });
  assert.equal(compareRes.statusCode, 200);
  const cmp = compareRes.json();
  assert.equal(cmp.counts.fixed, 1);
  assert.equal(cmp.buckets.fixed[0].taskId, "102");
  assert.equal(cmp.buckets.fixed[0].baseFailureBucket, "network_timeout");
  assert.equal(cmp.buckets.fixed[0].baseStopReason, "stream_timeout");
  assert.equal(cmp.counts.regressed, 1);
  assert.equal(cmp.buckets.regressed[0].taskId, "103");
  assert.equal(cmp.counts.stillPassing, 1);
  assert.equal(cmp.metricDeltas.passRate, 0);
  assert.equal(cmp.metricDeltas.passAt1ReachableRate, -0.3334);

  // 8. 任务热力矩阵（全量 + verdict 过滤）
  const matrixRes = await app.inject({
    method: "GET",
    url: `${API}/console/evals/matrix?suite=webarena-verified&limit=10`,
    headers: AUTH_HEADER,
  });
  assert.equal(matrixRes.statusCode, 200);
  const matrix = matrixRes.json();
  assert.equal(matrix.columns.length, 2);
  assert.equal(matrix.rows.length, 3);
  // 失败任务应排在最前面
  assert.equal(matrix.rows[0].taskId, "103");
  assert.equal(matrix.rows[0].latestStatus, "failed");
  assert.equal(matrix.rows[0].flips, 1);
  assert.equal(matrix.latestFailureBuckets.early_exit_loading, 1);

  const shipMatrixRes = await app.inject({
    method: "GET",
    url: `${API}/console/evals/matrix?suite=webarena-verified&verdict=ship&limit=10`,
    headers: AUTH_HEADER,
  });
  assert.equal(shipMatrixRes.statusCode, 200);
  assert.equal(shipMatrixRes.json().columns.length, 1);
  assert.equal(shipMatrixRes.json().columns[0].runId, "wa-hard30-v0.101.11");

  // 9. Overview 应汇总 evals 信息与 capability
  const overviewRes = await app.inject({
    method: "GET",
    url: `${API}/console/overview`,
    headers: AUTH_HEADER,
  });
  assert.equal(overviewRes.statusCode, 200);
  const ov = overviewRes.json();
  assert.ok(ov.server.capabilities.includes("evals"));
  assert.equal(ov.evals.totalRuns, 2);
  assert.equal(ov.evals.suiteCount, 1);
  assert.equal(ov.evals.latestBySuite[0].runId, "wa-hard30-v0.101.11");

  // 10. PATCH 更新 verdict / notes
  const patchRes = await app.inject({
    method: "PATCH",
    url: `${API}/console/evals/runs/wa-hard30-v0.101.11`,
    headers: AUTH_HEADER,
    payload: { verdict: "baseline", notes: "Promoted to official baseline" },
  });
  assert.equal(patchRes.statusCode, 200);
  assert.equal(patchRes.json().run.verdict, "baseline");
  assert.equal(patchRes.json().run.notes, "Promoted to official baseline");

  // 11. 拒绝非法 runId
  const badIdRes = await app.inject({
    method: "GET",
    url: `${API}/console/evals/runs/..%2Fsecret`,
    headers: AUTH_HEADER,
  });
  assert.equal(badIdRes.statusCode, 400);

  // 12. Console 静态资源 view-evals.js 应可访问
  const assetRes = await app.inject({
    method: "GET",
    url: "/duoflow/console/assets/view-evals.js",
  });
  assert.equal(assetRes.statusCode, 200);
  assert.match(String(assetRes.headers["content-type"]), /^application\/javascript/);
  assert.match(assetRes.body, /renderEvalsView/);

  // 13. 删除运行记录
  const delRes = await app.inject({
    method: "DELETE",
    url: `${API}/console/evals/runs/wa-hard30-v0.99.71`,
    headers: AUTH_HEADER,
  });
  assert.equal(delRes.statusCode, 200);
  const afterDel = await app.inject({
    method: "GET",
    url: `${API}/console/evals/runs`,
    headers: AUTH_HEADER,
  });
  assert.equal(afterDel.json().total, 1);
});
