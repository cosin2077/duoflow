import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";
import { createEvalJobStore } from "../../src/evals/job-store.js";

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

test("Evals Phase 2 API 支持 Runner 长轮询认领、进度与 SSE 实时流、取消、完成及多租户隔离", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-evals-p2-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    {
      WA_ROOT: root,
      WA_AUTH_USERS: "alice|pass-a|alice-token\nbob|pass-b|bob-token",
    },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  const ALICE_AUTH = { authorization: "Bearer alice-token" };
  const BOB_AUTH = { authorization: "Bearer bob-token" };

  // 启动真实 HTTP 监听以便测试长轮询并发与 SSE 流式推送
  const address = await app.listen({ host: "127.0.0.1", port: 0 });

  // 1. Runner 启动长轮询等待（此时无任务）
  const pullPromise = fetch(`${address}${API}/evals/runners/pull`, {
    method: "POST",
    headers: { ...ALICE_AUTH, "content-type": "application/json" },
    body: JSON.stringify({
      runnerId: "runner-alpha",
      runnerName: "Alpha Linux Host",
      suites: ["agent-core-micro", "webarena-verified"],
      capabilities: {
        supportsTaskIds: ["agent-core-micro", "webarena-verified"],
        platform: "linux",
      },
      waitMs: 5000,
    }),
  }).then(
    (r) => r.json() as Promise<{ ok: boolean; job: { jobId: string; claimToken: string } | null }>,
  );

  // 稍等片刻让长轮询进入等待态
  await new Promise((r) => setTimeout(r, 60));

  // 检查在线 Runner 列表（Alice 可见，Bob 不可见）
  const aliceRunnersRes = await app.inject({
    method: "GET",
    url: `${API}/console/evals/runners`,
    headers: ALICE_AUTH,
  });
  assert.equal(aliceRunnersRes.statusCode, 200);
  assert.equal(aliceRunnersRes.json().runners.length, 1);
  assert.equal(aliceRunnersRes.json().runners[0].runnerId, "runner-alpha");
  assert.equal(aliceRunnersRes.json().runners[0].online, true);

  const bobRunnersRes = await app.inject({
    method: "GET",
    url: `${API}/console/evals/runners`,
    headers: BOB_AUTH,
  });
  assert.equal(bobRunnersRes.statusCode, 200);
  assert.equal(bobRunnersRes.json().runners.length, 0);

  // 2. Console 创建评测任务，应立即唤醒长轮询中的 Runner 并分配 claimToken
  const createRes = await app.inject({
    method: "POST",
    url: `${API}/console/evals/jobs`,
    headers: ALICE_AUTH,
    payload: {
      suite: "webarena-verified",
      options: {
        taskIds: ["31", "149"],
        label: "rerun-failed-smoke",
        verdict: "experiment",
      },
    },
  });
  assert.equal(createRes.statusCode, 201);
  const createdJob = createRes.json().job;
  assert.equal(createdJob.suite, "webarena-verified");

  const pullResult = await pullPromise;
  assert.equal(pullResult.ok, true);
  assert.ok(pullResult.job);
  assert.equal(pullResult.job.jobId, createdJob.jobId);
  assert.equal(typeof pullResult.job.claimToken, "string");
  assert.ok(pullResult.job.claimToken.length >= 16);
  const claimToken = pullResult.job.claimToken;

  // 多租户隔离：Bob 无法查看或取消 Alice 的任务
  const bobGet = await app.inject({
    method: "GET",
    url: `${API}/console/evals/jobs/${createdJob.jobId}`,
    headers: BOB_AUTH,
  });
  assert.equal(bobGet.statusCode, 404);
  const bobCancel = await app.inject({
    method: "POST",
    url: `${API}/console/evals/jobs/${createdJob.jobId}/cancel`,
    headers: BOB_AUTH,
  });
  assert.equal(bobCancel.statusCode, 404);

  // 3. 错误的 claimToken 必须被 403 拒绝
  const badProg = await app.inject({
    method: "POST",
    url: `${API}/evals/jobs/${createdJob.jobId}/progress`,
    headers: ALICE_AUTH,
    payload: { claimToken: "wrong-token", phase: "running" },
  });
  assert.equal(badProg.statusCode, 403);

  const badComplete = await app.inject({
    method: "POST",
    url: `${API}/evals/jobs/${createdJob.jobId}/complete`,
    headers: ALICE_AUTH,
    payload: { claimToken: "wrong-token", status: "completed" },
  });
  assert.equal(badComplete.statusCode, 403);

  // 4. 建立 SSE 实时流订阅，验证 job / log / case 事件并随完成自动关闭
  const sseRes = await fetch(`${address}${API}/console/evals/jobs/${createdJob.jobId}/stream`, {
    headers: ALICE_AUTH,
  });
  assert.equal(sseRes.status, 200);
  assert.match(String(sseRes.headers.get("content-type")), /text\/event-stream/);
  const sseTextPromise = sseRes.text();

  await new Promise((r) => setTimeout(r, 40));

  // Runner 推送实时进度、日志与用例
  const progRes = await app.inject({
    method: "POST",
    url: `${API}/evals/jobs/${createdJob.jobId}/progress`,
    headers: ALICE_AUTH,
    payload: {
      claimToken,
      phase: "running",
      currentTaskId: "31",
      logs: [{ level: "info", text: "Running task 31..." }],
      cases: [{ taskId: "31", status: "passed", durationSec: 12.5, turns: 4 }],
    },
  });
  assert.equal(progRes.statusCode, 200);
  assert.equal(progRes.json().cancelRequested, false);

  // Runner 汇报任务完成并附带 resultRunId
  const completeRes = await app.inject({
    method: "POST",
    url: `${API}/evals/jobs/${createdJob.jobId}/complete`,
    headers: ALICE_AUTH,
    payload: {
      claimToken,
      status: "completed",
      resultRunId: "wa-run-result-1",
      progress: { total: 2, completed: 2, passed: 2, failed: 0, blocked: 0 },
    },
  });
  assert.equal(completeRes.statusCode, 200);
  assert.equal(completeRes.json().job.status, "completed");
  assert.equal(completeRes.json().job.resultRunId, "wa-run-result-1");

  const sseBody = await sseTextPromise;
  assert.match(sseBody, /event: job\n/);
  assert.match(sseBody, /event: log\n/);
  assert.match(sseBody, /Running task 31/);
  assert.match(sseBody, /event: case\n/);
  assert.match(sseBody, /wa-run-result-1/);

  // 5. 队列中取消任务（立即变为 cancelled）以及运行中取消（cancelRequested=true 透传给 Runner）
  const queuedCreate = await app.inject({
    method: "POST",
    url: `${API}/console/evals/jobs`,
    headers: ALICE_AUTH,
    payload: { suite: "agent-core-micro" },
  });
  const queuedId = queuedCreate.json().job.jobId;
  const queuedCancel = await app.inject({
    method: "POST",
    url: `${API}/console/evals/jobs/${queuedId}/cancel`,
    headers: ALICE_AUTH,
  });
  assert.equal(queuedCancel.statusCode, 200);
  assert.equal(queuedCancel.json().job.status, "cancelled");

  // 创建并认领一个运行中任务，再发起取消
  const runCreate = await app.inject({
    method: "POST",
    url: `${API}/console/evals/jobs`,
    headers: ALICE_AUTH,
    payload: { suite: "agent-core-micro" },
  });
  const runJobId = runCreate.json().job.jobId;
  const claim2 = await app.inject({
    method: "POST",
    url: `${API}/evals/runners/pull`,
    headers: ALICE_AUTH,
    payload: {
      runnerId: "runner-alpha",
      runnerName: "Alpha Linux Host",
      suites: ["agent-core-micro"],
      waitMs: 500,
    },
  });
  assert.equal(claim2.json().job.jobId, runJobId);
  const runClaimToken = claim2.json().job.claimToken;

  const cancelRunning = await app.inject({
    method: "POST",
    url: `${API}/console/evals/jobs/${runJobId}/cancel`,
    headers: ALICE_AUTH,
  });
  assert.equal(cancelRunning.statusCode, 200);
  assert.equal(cancelRunning.json().job.cancelRequested, true);

  const progAfterCancel = await app.inject({
    method: "POST",
    url: `${API}/evals/jobs/${runJobId}/progress`,
    headers: ALICE_AUTH,
    payload: { claimToken: runClaimToken, phase: "stopping" },
  });
  assert.equal(progAfterCancel.statusCode, 200);
  assert.equal(progAfterCancel.json().cancelRequested, true);

  // Runner 汇报已取消
  await app.inject({
    method: "POST",
    url: `${API}/evals/jobs/${runJobId}/complete`,
    headers: ALICE_AUTH,
    payload: { claimToken: runClaimToken, status: "cancelled" },
  });

  // 列表接口应返回全部任务且 activeCount 为 0
  const listJobs = await app.inject({
    method: "GET",
    url: `${API}/console/evals/jobs`,
    headers: ALICE_AUTH,
  });
  assert.equal(listJobs.statusCode, 200);
  assert.equal(listJobs.json().jobs.length, 3);
  assert.equal(listJobs.json().activeCount, 0);
});

test("EvalJobStore 自动超时回收长期无人认领的 queued 任务且不被迟到 Runner 认领", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-evals-qtimeout-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const store = createEvalJobStore({
    root,
    jobQueueTimeoutMs: 40,
  });
  t.after(() => store.shutdown());

  const created = await store.createJob({ suite: "agent-core-micro" });
  assert.equal(created.status, "queued");

  await new Promise((r) => setTimeout(r, 70));

  // 迟到的 Runner 来拉取时应先触发超时回收，不会认领已过期的任务
  const pullRes = await store.pull(
    {
      runnerId: "runner-late",
      runnerName: "Late Runner",
      suites: ["agent-core-micro"],
    },
    0,
  );
  assert.equal(pullRes.job, null);

  const expired = await store.getJob(created.jobId);
  assert.ok(expired);
  assert.equal(expired.status, "failed");
  assert.equal(expired.progress.phase, "timeout");
  assert.match(String(expired.error || ""), /排队超时/);

  const listed = await store.listJobs();
  assert.equal(listed.activeCount, 0);
});
