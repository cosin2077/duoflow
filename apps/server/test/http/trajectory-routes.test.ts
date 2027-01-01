import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";
import { MAX_TRAJECTORY_BODY_BYTES } from "../../src/http/routes/trajectory-routes.js";

function sampleTrajectory(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    format: "duoflow-trajectory-report",
    version: 1,
    taskOutcome: "completed",
    runs: [
      {
        runId: "run_test_001",
        traceId: "trace_conv_001",
        scriptVersion: "0.99.43",
        origin: "https://example.com",
        mode: "guarded",
        source: "user",
        input: { prompt: "Summarize the page" },
        startedAt: 1_764_000_000_000,
        endedAt: 1_764_000_002_500,
        durationMs: 2500,
        outcome: "completed",
        taskOutcome: "completed",
        taskOutcomes: [],
        recordingComplete: true,
        calls: [
          {
            requestId: "req_1",
            ordinal: 1,
            model: "gpt-4o-mini",
            status: "completed",
            startedAt: 1_764_000_000_100,
            endedAt: 1_764_000_001_200,
            durationMs: 1100,
            request: { messages: [{ role: "user", content: "Summarize the page" }] },
            response: {
              text: "Page summary",
              reasoning: "",
              toolCalls: [],
              usage: { prompt_tokens: 42, completion_tokens: 18, total_tokens: 60 },
              finishReason: "stop",
              truncated: false,
            },
            errors: [],
          },
        ],
        tools: [
          {
            callId: "call_1",
            name: "read_page",
            status: "completed",
            arguments: { maxChars: 4000 },
            result: { ok: true, title: "Example" },
            startedAt: 1_764_000_000_500,
            endedAt: 1_764_000_000_800,
            durationMs: 300,
            errors: [],
          },
        ],
        errors: [],
        metrics: {
          durationMs: 2500,
          modelWorkMs: 1100,
          modelCalls: 1,
          toolCalls: 1,
          inputTokens: 42,
          outputTokens: 18,
          totalTokens: 60,
        },
      },
    ],
    meta: {
      runId: "run_test_001",
      traceId: "trace_conv_001",
      conversationId: "conv_001",
      title: "Summarize the page",
      origin: "https://example.com",
      clientName: "Dev Chrome",
      extensionVersion: "0.99.43",
    },
    ...overrides,
  };
}

test("trajectory routes support ingest, listing, filtering, raw JSON fetch, tenant isolation, fallback rebuild and delete", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoflow-trajectories-"));
  const authFile = path.join(root, "users.env");
  fs.writeFileSync(
    authFile,
    "alice|pass-a|token-alice-1234567890\nbob|pass-b|token-bob-1234567890\n",
    "utf8",
  );
  const config = loadConfig(["--root", root, "--auth-file", authFile], {
    WA_ROOT_API_ALIAS: "true",
  });
  const app = await buildApp({ config, logger: false });

  try {
    // Health exposes trajectories capability
    const healthRes = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(healthRes.statusCode, 200);
    assert.ok(healthRes.json().capabilities.includes("trajectories"));

    // Unauthenticated request rejected
    const unauthRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories",
    });
    assert.equal(unauthRes.statusCode, 401);

    // Initially empty
    const emptyRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(emptyRes.statusCode, 200);
    assert.deepEqual(emptyRes.json(), { ok: true, total: 0, items: [] });

    // Upload first trajectory for Alice
    const upload1 = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload: sampleTrajectory(),
    });
    assert.equal(upload1.statusCode, 200);
    const body1 = upload1.json();
    assert.equal(body1.ok, true);
    assert.equal(body1.runId, "run_test_001");
    assert.equal(body1.traceId, "trace_conv_001");
    assert.ok(body1.sizeBytes > 100);

    // Upload second trajectory via bare /api/trajectories alias with different runId & outcome
    const secondPayload = sampleTrajectory({
      taskOutcome: "failed",
      runs: [
        {
          ...sampleTrajectory().runs[0],
          runId: "run_test_002",
          outcome: "failed",
          taskOutcome: "failed",
        },
      ],
      meta: {
        runId: "run_test_002",
        traceId: "trace_conv_002",
        conversationId: "conv_002",
        title: "Failed task",
        origin: "https://other.example",
        extensionVersion: "0.99.43",
      },
    });
    const upload2 = await app.inject({
      method: "POST",
      url: "/api/trajectories",
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload: secondPayload,
    });
    assert.equal(upload2.statusCode, 200);
    const body2 = upload2.json();

    // List all for Alice (newest first)
    const listAll = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(listAll.statusCode, 200);
    const listBody = listAll.json();
    assert.equal(listBody.total, 2);
    assert.equal(listBody.items.length, 2);
    assert.equal(listBody.items[0].id, body2.id);
    assert.equal(listBody.items[1].id, body1.id);
    assert.equal(listBody.items[1].modelCalls, 1);
    assert.equal(listBody.items[1].toolCalls, 1);

    // Filter by runId / outcome
    const filtered = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories?outcome=failed",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(filtered.statusCode, 200);
    assert.equal(filtered.json().total, 1);
    assert.equal(filtered.json().items[0].runId, "run_test_002");

    // Fetch raw trajectory JSON directly (compatible with duoflow-trajectory-report)
    const getRes = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${body1.id}`,
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(getRes.statusCode, 200);
    const fetched = getRes.json();
    assert.equal(fetched.format, "duoflow-trajectory-report");
    assert.equal(fetched.version, 1);
    assert.equal(fetched.runs.length, 1);
    assert.equal(fetched.runs[0].calls[0].response.text, "Page summary");
    assert.equal(fetched.meta.id, body1.id);
    assert.equal(fetched.meta.clientName, "Dev Chrome");

    // Tenant isolation: Bob sees empty list and 404 on Alice's trajectory
    const bobList = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories",
      headers: { authorization: "Bearer token-bob-1234567890" },
    });
    assert.equal(bobList.statusCode, 200);
    assert.deepEqual(bobList.json(), { ok: true, total: 0, items: [] });

    const bobGet = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${body1.id}`,
      headers: { authorization: "Bearer token-bob-1234567890" },
    });
    assert.equal(bobGet.statusCode, 404);

    // Path traversal / invalid ID rejected
    const badIdRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories/not-a-valid-id",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(badIdRes.statusCode, 400);

    // Delete index.json to verify disk scan fallback still lists saved files
    const usersDir = path.join(root, "duoflow-data", "users");
    const aliceDir = fs.readdirSync(usersDir).find((name) => name.startsWith("alice--"));
    assert.ok(aliceDir);
    const indexPath = path.join(usersDir, aliceDir, "trajectories", ".index.json");
    fs.unlinkSync(indexPath);

    const rebuiltList = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(rebuiltList.statusCode, 200);
    assert.equal(rebuiltList.json().total, 2);

    // Delete first trajectory
    const deleteRes = await app.inject({
      method: "DELETE",
      url: `/duoflow/api/trajectories/${body1.id}`,
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(deleteRes.statusCode, 200);
    assert.deepEqual(deleteRes.json(), { ok: true, deleted: true });

    const afterDelete = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${body1.id}`,
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(afterDelete.statusCode, 404);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("trajectory routes overwrite by conversationId, preserve deduplicated contextDefinitions, clean superseded legacy files, and filter hasIssues", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoflow-trajectories-overwrite-"));
  const authFile = path.join(root, "users.env");
  fs.writeFileSync(authFile, "alice|pass-a|token-alice-1234567890\n", "utf8");
  const config = loadConfig(["--root", root, "--auth-file", authFile], {
    WA_ROOT_API_ALIAS: "true",
  });
  const app = await buildApp({ config, logger: false });

  try {
    const convId = "conversation_multi_turn_01";

    // 0. Legacy per-run upload for the same conversation should be superseded cleanly
    const legacyUpload = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload: sampleTrajectory({
        meta: {
          runId: "run_legacy_000",
          traceId: `trace_${convId}`,
          conversationId: convId,
          title: "Legacy turn 0",
          origin: "https://example.com",
          extensionVersion: "0.99.51",
        },
      }),
    });
    assert.equal(legacyUpload.statusCode, 200);
    const legacyId = legacyUpload.json().id;

    // 1. Turn 1 full-conversation overwrite upload
    const turn1Payload = sampleTrajectory({
      contextDefinitions: {
        systemPrompts: {
          sys_abc: { hash: "sys_abc", chars: 24, text: "You are DuoFlow browser." },
        },
        toolDefinitions: {
          tools_xyz: {
            hash: "tools_xyz",
            count: 1,
            chars: 64,
            names: ["read_page"],
            tools: [{ type: "function", function: { name: "read_page" } }],
          },
        },
      },
      diagnostics: {
        turnCount: 1,
        runCount: 1,
        messageCount: 2,
        modelCalls: 1,
        toolCalls: 1,
        totalTokens: 1200,
        peakInputTokens: 1000,
        toolFailureCount: 0,
        compactionCount: 0,
        signals: [],
        hasIssues: false,
      },
      meta: {
        uploadMode: "conversation-overwrite",
        schemaVersion: 2,
        runId: "run_turn_001",
        traceId: `trace_${convId}`,
        conversationId: convId,
        title: "Multi-turn Session",
        origin: "https://example.com",
        extensionVersion: "0.99.58",
        provider: { model: "gpt-4o-mini", kind: "openai-compatible" },
      },
    });
    const res1 = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload: turn1Payload,
    });
    assert.equal(res1.statusCode, 200);
    const body1 = res1.json();
    assert.equal(body1.id, `conv-${convId}`);
    assert.equal(body1.overwritten, true);
    assert.equal(body1.runCount, 1);

    // Legacy per-run file for the same conversation was cleaned up
    const legacyGone = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${legacyId}`,
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(legacyGone.statusCode, 404);

    // 2. Turn 2 full-conversation overwrite upload (now 2 runs + tool failure signal)
    const turn2Payload = {
      ...turn1Payload,
      runs: [
        turn1Payload.runs[0],
        {
          ...turn1Payload.runs[0],
          runId: "run_turn_002",
          source: "server-remote",
          outcome: "completed",
        },
      ],
      diagnostics: {
        turnCount: 2,
        runCount: 2,
        messageCount: 5,
        modelCalls: 3,
        toolCalls: 2,
        totalTokens: 85000,
        peakInputTokens: 66000,
        toolFailureCount: 1,
        compactionCount: 1,
        signals: ["tool_failures", "compaction_triggered", "high_input_tokens"],
        hasIssues: true,
      },
      meta: {
        ...turn1Payload.meta,
        runId: "run_turn_002",
        title: "Multi-turn Session (Updated)",
      },
    };
    const res2 = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload: turn2Payload,
    });
    assert.equal(res2.statusCode, 200);
    assert.equal(res2.json().id, `conv-${convId}`);
    assert.equal(res2.json().overwritten, true);
    assert.equal(res2.json().runCount, 2);

    // Only ONE index item exists for this conversation
    const listAll = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(listAll.statusCode, 200);
    assert.equal(listAll.json().total, 1);
    const summary = listAll.json().items[0];
    assert.equal(summary.id, `conv-${convId}`);
    assert.equal(summary.uploadMode, "conversation-overwrite");
    assert.equal(summary.runCount, 2);
    assert.ok(summary.runSources.includes("server-remote"));
    assert.equal(summary.turnCount, 2);
    assert.equal(summary.totalTokens, 85000);
    assert.equal(summary.hasIssues, true);
    assert.deepEqual(summary.signals, [
      "tool_failures",
      "compaction_triggered",
      "high_input_tokens",
    ]);

    // Filter by hasIssues=true / hasIssues=false
    const issueList = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories?hasIssues=true",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(issueList.json().total, 1);
    const cleanList = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories?hasIssues=false",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(cleanList.json().total, 0);

    // Fetch raw JSON and confirm both runs and deduplicated contextDefinitions are preserved
    const rawRes = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/conv-${convId}`,
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(rawRes.statusCode, 200);
    const raw = rawRes.json();
    assert.equal(raw.runs.length, 2);
    assert.equal(raw.contextDefinitions.systemPrompts.sys_abc.text, "You are DuoFlow browser.");
    assert.deepEqual(raw.contextDefinitions.toolDefinitions.tools_xyz.names, ["read_page"]);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("trajectory annotations, enriched v2 index, analytics aggregation, and new console assets", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoflow-traj-analytics-"));
  const authFile = path.join(root, "users.env");
  fs.writeFileSync(
    authFile,
    "alice|pass-a|token-alice-1234567890\nbob|pass-b|token-bob-1234567890\n",
    "utf8",
  );
  const config = loadConfig(["--root", root, "--auth-file", authFile]);
  const app = await buildApp({ config, logger: false });
  const aliceHeaders = { authorization: "Bearer token-alice-1234567890" };
  const bobHeaders = { authorization: "Bearer token-bob-1234567890" };

  try {
    // Verify new static console modules are served with JS MIME type
    for (const asset of ["traj-diagnostics.js", "traj-analytics.js"]) {
      const res = await app.inject({ method: "GET", url: `/duoflow/console/assets/${asset}` });
      assert.equal(res.statusCode, 200);
      assert.match(String(res.headers["content-type"]), /^application\/javascript/);
    }

    // Upload trajectory A (healthy, gpt-4o, v0.99.55)
    const upA = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: aliceHeaders,
      payload: sampleTrajectory({
        diagnostics: {
          runCount: 1,
          modelCalls: 2,
          toolCalls: 2,
          totalInputTokens: 4000,
          totalOutputTokens: 600,
          totalTokens: 4600,
          totalCacheReadTokens: 2800,
          peakInputTokens: 2400,
          avgCacheHitRatio: 0.7,
          totalDurationMs: 2500,
          totalModelWorkMs: 1800,
          toolFailureCount: 0,
          repeatedToolCallCount: 0,
          signals: [],
          hasIssues: false,
        },
        meta: {
          uploadMode: "conversation-overwrite",
          conversationId: "conv_an_a",
          runId: "run_a",
          traceId: "trace_a",
          title: "Healthy Trace",
          origin: "https://docs.example.com",
          extensionVersion: "0.99.55",
          provider: { model: "gpt-4o", kind: "openai-compatible" },
        },
      }),
    });
    assert.equal(upA.statusCode, 200);
    const idA = upA.json().id;
    assert.ok(idA);

    // Upload trajectory B (failed tool, claude-3-7, v0.99.56)
    const upB = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: aliceHeaders,
      payload: sampleTrajectory({
        taskOutcome: "failed",
        runs: [
          {
            ...sampleTrajectory().runs[0],
            runId: "run_b",
            outcome: "failed",
            durationMs: 9200,
            tools: [
              {
                callId: "c_ok",
                name: "read_page",
                status: "completed",
                arguments: {},
                result: { ok: true },
                durationMs: 220,
                errors: [],
              },
              {
                callId: "c_fail",
                name: "click_element",
                status: "failed",
                arguments: { selector: "#buy" },
                result: { ok: false, error: "Element not found" },
                durationMs: 410,
                errors: ["Element not found"],
              },
            ],
          },
        ],
        diagnostics: {
          runCount: 1,
          modelCalls: 4,
          toolCalls: 2,
          totalInputTokens: 18000,
          totalOutputTokens: 1500,
          totalTokens: 19500,
          totalCacheReadTokens: 2000,
          peakInputTokens: 12000,
          avgCacheHitRatio: 0.11,
          totalDurationMs: 9200,
          totalModelWorkMs: 6500,
          toolFailureCount: 1,
          repeatedToolCallCount: 2,
          compactionCount: 1,
          signals: ["tool_failures", "repeated_tool_calls", "low_cache_hit"],
          hasIssues: true,
        },
        meta: {
          uploadMode: "conversation-overwrite",
          conversationId: "conv_an_b",
          runId: "run_b",
          traceId: "trace_b",
          title: "Failing Click Trace",
          origin: "https://shop.example.com",
          extensionVersion: "0.99.56",
          provider: { model: "claude-3-7", kind: "anthropic" },
        },
      }),
    });
    assert.equal(upB.statusCode, 200);
    const idB = upB.json().id;

    // Annotate trajectory B
    const annRes = await app.inject({
      method: "PUT",
      url: `/duoflow/api/trajectories/${idB}/annotation`,
      headers: aliceHeaders,
      payload: {
        triageStatus: "identified",
        tags: ["tool_bug", "site_compat", "tool_bug"],
        note: "Button inside shadow DOM needs deep selector",
      },
    });
    assert.equal(annRes.statusCode, 200);
    assert.equal(annRes.json().annotation.triageStatus, "identified");
    assert.deepEqual(annRes.json().annotation.tags, ["tool_bug", "site_compat"]);
    assert.equal(annRes.json().annotation.updatedBy, "alice");

    // Bob cannot annotate Alice's trajectory
    const bobAnn = await app.inject({
      method: "PUT",
      url: `/duoflow/api/trajectories/${idB}/annotation`,
      headers: bobHeaders,
      payload: { triageStatus: "resolved" },
    });
    assert.equal(bobAnn.statusCode, 404);

    // Filter trajectories by triageStatus, model, signal
    const byTriage = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories?triageStatus=identified&model=claude-3-7&signal=tool_failures",
      headers: aliceHeaders,
    });
    assert.equal(byTriage.statusCode, 200);
    assert.equal(byTriage.json().total, 1);
    assert.equal(byTriage.json().items[0].id, idB);
    assert.equal(byTriage.json().items[0].triageStatus, "identified");
    assert.equal(byTriage.json().items[0].toolStats.length, 2);

    // Fetch analytics endpoint
    const anRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/console/trajectories/analytics",
      headers: aliceHeaders,
    });
    assert.equal(anRes.statusCode, 200);
    const an = anRes.json();
    assert.equal(an.ok, true);
    assert.equal(an.summary.total, 2);
    assert.equal(an.summary.completedCount, 1);
    assert.equal(an.summary.failedCount, 1);
    assert.equal(an.summary.untriagedIssues, 0);
    assert.equal(an.summary.triageEligibleCount, 1);
    assert.equal(an.summary.totalRepeatedToolCalls, 2);
    assert.equal(an.summary.totalCompactions, 1);
    assert.equal(an.triageBreakdown.identified, 1);
    assert.equal(an.triageBreakdown.untriaged, 0);
    assert.equal(an.toolBreakdown[0].name, "click_element");
    assert.equal(an.toolBreakdown[0].failures, 1);
    assert.equal(an.modelBreakdown.length, 2);
    assert.equal(an.versionBreakdown.length, 2);
    assert.equal(an.originBreakdown.length, 2);
    assert.ok(an.trend.length >= 1);

    // Manually triaging a healthy trajectory brings it into the triage queue (silent-failure QA fallback)
    const annHealthy = await app.inject({
      method: "PUT",
      url: `/duoflow/api/trajectories/${idA}/annotation`,
      headers: aliceHeaders,
      payload: { triageStatus: "resolved", note: "Checked manually" },
    });
    assert.equal(annHealthy.statusCode, 200);
    const anWithHealthyTriaged = await app.inject({
      method: "GET",
      url: "/duoflow/api/console/trajectories/analytics",
      headers: aliceHeaders,
    });
    assert.equal(anWithHealthyTriaged.json().summary.triageEligibleCount, 2);
    assert.equal(anWithHealthyTriaged.json().triageBreakdown.resolved, 1);
    assert.equal(anWithHealthyTriaged.json().triageBreakdown.identified, 1);
    assert.equal(anWithHealthyTriaged.json().triageBreakdown.untriaged, 0);

    // Deleting trajectory B also removes its annotation cleanly
    const delB = await app.inject({
      method: "DELETE",
      url: `/duoflow/api/trajectories/${idB}`,
      headers: aliceHeaders,
    });
    assert.equal(delB.statusCode, 200);
    const anAfterDel = await app.inject({
      method: "GET",
      url: "/duoflow/api/console/trajectories/analytics",
      headers: aliceHeaders,
    });
    assert.equal(anAfterDel.json().summary.total, 1);
    assert.equal(anAfterDel.json().triageBreakdown.identified, 0);
    assert.equal(anAfterDel.json().triageBreakdown.resolved, 1);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("trajectory routes index clientId, support client/clientId filters, and return clientBreakdown analytics", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoflow-trajectories-clients-"));
  const authFile = path.join(root, "users.env");
  fs.writeFileSync(authFile, "alice|pass-a|token-alice-1234567890\n", "utf8");
  const config = loadConfig(["--root", root, "--auth-file", authFile], {
    WA_ROOT_API_ALIAS: "true",
  });
  const app = await buildApp({ config, logger: false });
  const headers = {
    authorization: "Bearer token-alice-1234567890",
    "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0",
  };

  try {
    // 1. Trajectory with explicit clientId
    const up1 = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers,
      payload: sampleTrajectory({
        meta: {
          runId: "run_c1",
          traceId: "trace_c1",
          conversationId: "conv_c1",
          title: "Mac Run",
          origin: "https://mac.example",
          clientId: "ext:mac-001",
          clientName: "Mac Chrome",
          extensionVersion: "0.100.6",
        },
      }),
    });
    assert.equal(up1.statusCode, 200);

    // 2. Legacy trajectory without clientId (name-only)
    const up2 = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers,
      payload: sampleTrajectory({
        taskOutcome: "failed",
        runs: [
          {
            ...sampleTrajectory().runs[0],
            runId: "run_c2",
            outcome: "failed",
            taskOutcome: "failed",
          },
        ],
        meta: {
          runId: "run_c2",
          traceId: "trace_c2",
          conversationId: "conv_c2",
          title: "Legacy Helium Run",
          origin: "https://helium.example",
          clientName: "DuoFlow Browser helium",
          extensionVersion: "0.100.4",
        },
      }),
    });
    assert.equal(up2.statusCode, 200);

    // Filter by clientId
    const byClientId = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories?clientId=ext:mac-001",
      headers,
    });
    assert.equal(byClientId.statusCode, 200);
    assert.equal(byClientId.json().total, 1);
    assert.equal(byClientId.json().items[0].clientId, "ext:mac-001");
    assert.equal(byClientId.json().items[0].clientName, "Mac Chrome");

    // Filter by synthetic name: key via ?client=
    const bySynthetic = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories?client=${encodeURIComponent("name:DuoFlow Browser helium")}`,
      headers,
    });
    assert.equal(bySynthetic.statusCode, 200);
    assert.equal(bySynthetic.json().total, 1);
    assert.equal(bySynthetic.json().items[0].clientName, "DuoFlow Browser helium");

    // Analytics includes clientBreakdown and supports ?client= filter
    const anAll = await app.inject({
      method: "GET",
      url: "/duoflow/api/console/trajectories/analytics",
      headers,
    });
    assert.equal(anAll.statusCode, 200);
    const breakdown = anAll.json().clientBreakdown as Array<{
      clientKey: string;
      clientId: string | null;
      clientName: string;
      count: number;
      completedCount: number;
      issueCount: number;
    }>;
    assert.equal(breakdown.length, 2);
    const macRow = breakdown.find((r) => r.clientKey === "ext:mac-001");
    const heliumRow = breakdown.find((r) => r.clientKey === "name:DuoFlow Browser helium");
    assert.ok(macRow);
    assert.equal(macRow.clientId, "ext:mac-001");
    assert.equal(macRow.clientName, "Mac Chrome");
    assert.equal(macRow.count, 1);
    assert.equal(macRow.completedCount, 1);
    assert.equal(macRow.issueCount, 0);
    assert.ok(heliumRow);
    assert.equal(heliumRow.clientId, null);
    assert.equal(heliumRow.count, 1);
    assert.equal(heliumRow.completedCount, 0);
    assert.equal(heliumRow.issueCount, 1);

    const anFiltered = await app.inject({
      method: "GET",
      url: `/duoflow/api/console/trajectories/analytics?client=${encodeURIComponent("ext:mac-001")}`,
      headers,
    });
    assert.equal(anFiltered.statusCode, 200);
    assert.equal(anFiltered.json().summary.total, 2);
    assert.equal(anFiltered.json().summary.filtered, 1);
    assert.equal(anFiltered.json().summary.completedCount, 1);
    assert.equal(anFiltered.json().summary.failedCount, 0);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("GET /trajectories/:id supports ETag/304 conditional cache, br/gzip compression, and corrupted JSON detection", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoflow-traj-perf-"));
  const authFile = path.join(root, "users.env");
  fs.writeFileSync(authFile, "alice|pass-a|token-alice-1234567890\n", "utf8");
  const config = loadConfig(["--root", root, "--auth-file", authFile]);
  const app = await buildApp({ config, logger: false });
  const aliceHeaders = { authorization: "Bearer token-alice-1234567890" };

  try {
    // Upload a payload large enough (> 1 KB) to trigger compression
    const largeText = "DuoFlow trajectory performance test content. ".repeat(120);
    const up = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: aliceHeaders,
      payload: sampleTrajectory({
        messages: [
          { role: "user", content: "Analyze large page" },
          { role: "assistant", content: largeText },
        ],
      }),
    });
    assert.equal(up.statusCode, 200);
    const id = up.json().id;

    // 1. Plain fetch returns ETag, Cache-Control, Vary, and exact JSON
    const plainRes = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${id}`,
      headers: { ...aliceHeaders, "accept-encoding": "identity" },
    });
    assert.equal(plainRes.statusCode, 200);
    const etag = String(plainRes.headers.etag || "");
    assert.match(etag, /^"traj-[0-9a-z]+-[0-9a-z]+"$/);
    assert.equal(plainRes.headers["cache-control"], "private, no-cache");
    assert.equal(plainRes.headers.vary, "Accept-Encoding");
    assert.equal(plainRes.headers["content-encoding"], undefined);
    const plainJson = plainRes.json();
    assert.equal(plainJson.messages[1].content, largeText);

    // 2. Conditional GET with matching If-None-Match returns 304 Not Modified
    const notModRes = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${id}`,
      headers: { ...aliceHeaders, "if-none-match": etag },
    });
    assert.equal(notModRes.statusCode, 304);
    assert.equal(notModRes.headers.etag, etag);
    assert.equal(notModRes.rawPayload.byteLength, 0);

    // 3. Brotli compression when Accept-Encoding includes br
    const brRes = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${id}`,
      headers: { ...aliceHeaders, "accept-encoding": "gzip, deflate, br" },
    });
    assert.equal(brRes.statusCode, 200);
    assert.equal(brRes.headers["content-encoding"], "br");
    assert.ok(brRes.rawPayload.byteLength < plainRes.rawPayload.byteLength);
    const brParsed = JSON.parse(zlib.brotliDecompressSync(brRes.rawPayload).toString("utf8"));
    assert.equal(brParsed.messages[1].content, largeText);

    // 4. Gzip compression when Accept-Encoding only allows gzip
    const gzRes = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${id}`,
      headers: { ...aliceHeaders, "accept-encoding": "gzip" },
    });
    assert.equal(gzRes.statusCode, 200);
    assert.equal(gzRes.headers["content-encoding"], "gzip");
    assert.ok(gzRes.rawPayload.byteLength < plainRes.rawPayload.byteLength);
    const gzParsed = JSON.parse(zlib.gunzipSync(gzRes.rawPayload).toString("utf8"));
    assert.equal(gzParsed.messages[1].content, largeText);

    // 5. Corrupted non-JSON file on disk returns 500 TRAJECTORY_CORRUPTED
    const usersDir = path.join(root, "duoflow-data", "users");
    const aliceDir = fs.readdirSync(usersDir).find((name) => name.startsWith("alice--"));
    assert.ok(aliceDir);
    const trajFile = path.join(usersDir, aliceDir, "trajectories", `${id}.json`);
    fs.writeFileSync(trajFile, "not-json-at-all", "utf8");

    const corruptRes = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${id}`,
      headers: aliceHeaders,
    });
    assert.equal(corruptRes.statusCode, 500);
    assert.equal(corruptRes.json().code, "TRAJECTORY_CORRUPTED");
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("canonical parent conversation-overwrite supersedes duplicate sub-agent snapshots sharing traceId", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoflow-traj-subagent-dedup-"));
  const authFile = path.join(root, "users.env");
  fs.writeFileSync(authFile, "alice|pass-a|token-alice-1234567890\n", "utf8");

  const config = loadConfig(["--root", root, "--auth-file", authFile]);
  const app = await buildApp({ config, logger: false });
  const aliceHeaders = { authorization: "Bearer token-alice-1234567890" };

  try {
    const parentConvId = "conversation_parent_001";
    const parentTraceId = `trace_${parentConvId}`;

    // Legacy extension uploads two ephemeral sub-agent snapshots that inherited parentTraceId
    for (const [idx, childConvId] of [
      "conversation_subagent_a",
      "conversation_subagent_b",
    ].entries()) {
      const childRes = await app.inject({
        method: "POST",
        url: "/duoflow/api/trajectories",
        headers: aliceHeaders,
        payload: sampleTrajectory({
          meta: {
            uploadMode: "conversation-overwrite",
            runId: `run_sub_${idx + 1}`,
            traceId: parentTraceId,
            conversationId: childConvId,
            title: "Original prompt",
            origin: "https://example.com",
            extensionVersion: "0.101.3",
          },
        }),
      });
      assert.equal(childRes.statusCode, 200);
    }

    // Unrelated conversation must remain untouched
    const otherRes = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: aliceHeaders,
      payload: sampleTrajectory({
        meta: {
          uploadMode: "conversation-overwrite",
          runId: "run_other_1",
          traceId: "trace_conversation_other_999",
          conversationId: "conversation_other_999",
          title: "Unrelated task",
          origin: "https://other.example",
          extensionVersion: "0.101.3",
        },
      }),
    });
    assert.equal(otherRes.statusCode, 200);

    // Parent run finishes and uploads with canonical conversationId matching traceId
    const parentRes = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: aliceHeaders,
      payload: sampleTrajectory({
        meta: {
          uploadMode: "conversation-overwrite",
          runId: "run_parent_final",
          traceId: parentTraceId,
          conversationId: parentConvId,
          title: "Final parent title",
          origin: "https://example.com",
          extensionVersion: "0.101.8",
        },
      }),
    });
    assert.equal(parentRes.statusCode, 200);
    assert.equal(parentRes.json().overwritten, true);
    assert.equal(parentRes.json().id, `conv-${parentConvId}`);

    // Only the canonical parent trajectory and the unrelated conversation remain
    const listRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories",
      headers: aliceHeaders,
    });
    assert.equal(listRes.statusCode, 200);
    const items = listRes.json().items as Array<{ id: string }>;
    assert.deepEqual(
      items.map((item) => item.id),
      [`conv-${parentConvId}`, "conv-conversation_other_999"],
    );

    // Evicted sub-agent files are removed from disk
    const usersDir = path.join(root, "duoflow-data", "users");
    const aliceDir = fs.readdirSync(usersDir).find((name) => name.startsWith("alice--"));
    assert.ok(aliceDir);
    const trajFiles = fs
      .readdirSync(path.join(usersDir, aliceDir, "trajectories"))
      .filter((name) => name.endsWith(".json") && !name.startsWith("."))
      .sort();
    assert.deepEqual(trajFiles, ["conv-conversation_other_999.json", `conv-${parentConvId}.json`]);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("trajectory summary falls back to body.taskOutcome when latestRun.outcome is omitted", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoflow-trajectories-outcome-"));
  const authFile = path.join(root, "users.env");
  fs.writeFileSync(authFile, "alice|pass-a|token-alice-1234567890\n", "utf8");
  const config = loadConfig(["--root", root, "--auth-file", authFile]);
  const app = await buildApp({ config, logger: false });

  try {
    const baseRun = { ...sampleTrajectory().runs[0] } as Record<string, unknown>;
    delete baseRun.outcome;
    delete baseRun.taskOutcome;
    const upload = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload: sampleTrajectory({
        taskOutcome: "completed",
        runs: [baseRun],
      }),
    });
    assert.equal(upload.statusCode, 200);

    const listRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(listRes.statusCode, 200);
    assert.equal(listRes.json().items[0].outcome, "completed");
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("trajectory ingest and legacy v2 index rebuild reconcile preflight-failed tool messages without fabricating durationMs", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoflow-trajectories-preflight-"));
  const authFile = path.join(root, "users.env");
  fs.writeFileSync(authFile, "alice|pass-a|token-alice-1234567890\n", "utf8");
  const config = loadConfig(["--root", root, "--auth-file", authFile]);
  const app = await buildApp({ config, logger: false });

  try {
    const templateRun = sampleTrajectory().runs[0]!;
    const baseRun = {
      ...templateRun,
      tools: [],
      metrics: {
        ...templateRun.metrics,
        toolCalls: 0,
      },
    };
    const payload = sampleTrajectory({
      runs: [baseRun],
      toolCallRecords: [
        {
          id: "call_preflight_99",
          runId: "run_test_001",
          name: "read_page",
          status: "failed",
        },
      ],
      messages: [
        {
          id: "msg_tool_1",
          role: "tool",
          runId: "run_test_001",
          toolResult: { toolCallId: "call_preflight_99", name: "read_page", isError: false },
          content: JSON.stringify({ ok: false, error: { code: "RESTRICTED_PAGE" } }),
        },
      ],
      diagnostics: {
        toolCalls: 0,
        toolFailureCount: 0,
        signals: [],
        hasIssues: false,
      },
    });

    const upload = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload,
    });
    assert.equal(upload.statusCode, 200);

    const listRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(listRes.statusCode, 200);
    const item = listRes.json().items[0];
    assert.equal(item.toolCalls, 1);
    assert.equal(item.toolFailures, 1);
    assert.equal(item.hasIssues, true);
    assert.ok(item.signals.includes("tool_failures"));
    assert.deepEqual(item.toolStats, [
      { name: "read_page", calls: 1, failures: 1, totalDurationMs: 0, timedCalls: 0 },
    ]);

    // Simulate legacy v2 .index.json with stale 0 counts -> server upgrades to v4 from disk JSON
    const usersDir = path.join(root, "duoflow-data", "users");
    const aliceDir = fs.readdirSync(usersDir).find((name) => name.startsWith("alice--"));
    assert.ok(aliceDir);
    const indexPath = path.join(usersDir, aliceDir, "trajectories", ".index.json");
    fs.writeFileSync(
      indexPath,
      JSON.stringify({
        version: 2,
        items: [{ ...item, toolCalls: 0, toolFailures: 0, hasIssues: false, signals: [] }],
      }),
      "utf8",
    );

    const rebuiltList = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(rebuiltList.statusCode, 200);
    const rebuiltItem = rebuiltList.json().items[0];
    assert.equal(rebuiltItem.toolCalls, 1);
    assert.equal(rebuiltItem.toolFailures, 1);
    assert.equal(rebuiltItem.hasIssues, true);
    assert.ok(rebuiltItem.signals.includes("tool_failures"));
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("trajectory reconciliation handles real internal/external IDs, outer complete + inner failed, cross-run reused IDs, later ok:false, missing-duration avgDurationMs, distinct internal IDs with shared external alias, legacy unlinked multi-call, and v4->v5 index rebuild", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoflow-trajectories-reconcile-"));
  const authFile = path.join(root, "users.env");
  fs.writeFileSync(authFile, "alice|pass-a|token-alice-1234567890\n", "utf8");
  const config = loadConfig(["--root", root, "--auth-file", authFile]);
  const app = await buildApp({ config, logger: false });
  const headers = { authorization: "Bearer token-alice-1234567890" };

  try {
    const templateRun = sampleTrajectory().runs[0]!;

    // 1. Real DuoFlow ID mapping (tool_int vs call_ext) + missing duration on second call
    //    Should yield 2 read_page calls (1 timed 100ms, 1 untimed), 1 failure, avgDurationMs === 100
    const upReal = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers,
      payload: sampleTrajectory({
        meta: {
          uploadMode: "conversation-overwrite",
          runId: "run_real_1",
          traceId: "trace_real_1",
          conversationId: "conv_real_1",
          title: "Real IDs & untimed failure",
          origin: "https://example.com",
        },
        runs: [
          {
            ...templateRun,
            runId: "run_real_1",
            tools: [
              { callId: "tool_int_1", name: "read_page", status: "completed", durationMs: 100 },
            ],
          },
        ],
        toolCallRecords: [
          {
            id: "tool_int_1",
            idempotencyKey: "call_ext_1",
            runId: "run_real_1",
            name: "read_page",
            status: "completed",
            durationMs: 100,
          },
          {
            id: "tool_int_2",
            idempotencyKey: "call_ext_2",
            runId: "run_real_1",
            name: "read_page",
            status: "failed",
          },
        ],
        messages: [
          {
            id: "msg_ok",
            role: "tool",
            status: "complete",
            toolCallIds: ["tool_int_1"],
            toolResult: { toolCallId: "call_ext_1", name: "read_page", status: "completed" },
            content: JSON.stringify({ ok: true }),
          },
          {
            id: "msg_inner_fail",
            role: "tool",
            status: "complete",
            toolCallIds: ["tool_int_2"],
            toolResult: { toolCallId: "call_ext_2", name: "read_page", status: "failed" },
            content: "blocked by preflight",
          },
        ],
        diagnostics: {
          toolCalls: 4, // intentionally stale inflated count from old client
          toolFailureCount: 2,
          signals: ["tool_failures"],
          hasIssues: true,
        },
      }),
    });
    assert.equal(upReal.statusCode, 200);

    // 2. Cross-run reused callId + later ok:false payload + untimed-only tool ("guard_check")
    const upMulti = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers,
      payload: sampleTrajectory({
        meta: {
          uploadMode: "conversation-overwrite",
          runId: "run_b",
          traceId: "trace_multi",
          conversationId: "conv_multi",
          title: "Cross-run reused ID and later failure",
          origin: "https://example.com",
        },
        runs: [
          {
            ...templateRun,
            runId: "run_a",
            tools: [
              { callId: "shared_1", name: "click_element", status: "completed", durationMs: 200 },
              { callId: "later_1", name: "type_text", status: "completed", durationMs: 120 },
            ],
          },
          {
            ...templateRun,
            runId: "run_b",
            tools: [
              { callId: "shared_1", name: "click_element", status: "failed", durationMs: 100 },
            ],
          },
        ],
        messages: [
          {
            id: "msg_later_fail",
            role: "tool",
            runId: "run_a",
            status: "complete",
            toolCallIds: ["later_1"],
            toolResult: { toolCallId: "later_1", name: "type_text", status: "completed" },
            content: JSON.stringify({ ok: false, error: { code: "STALE_NODE" } }),
          },
          {
            id: "msg_untimed_only",
            role: "tool",
            runId: "run_b",
            status: "complete",
            toolCallIds: ["tool_guard_1"],
            toolResult: { toolCallId: "call_guard_1", name: "guard_check", status: "failed" },
            content: "denied",
          },
        ],
      }),
    });
    assert.equal(upMulti.statusCode, 200);

    const listRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories",
      headers,
    });
    assert.equal(listRes.statusCode, 200);
    const items = listRes.json().items as Array<Record<string, unknown>>;
    const realItem = items.find((it) => it.id === "conv-conv_real_1");
    const multiItem = items.find((it) => it.id === "conv-conv_multi");
    assert.ok(realItem);
    assert.ok(multiItem);

    assert.equal(realItem.toolCalls, 2);
    assert.equal(realItem.toolFailures, 1);
    assert.deepEqual(realItem.toolStats, [
      { name: "read_page", calls: 2, failures: 1, totalDurationMs: 100, timedCalls: 1 },
    ]);

    assert.equal(multiItem.toolCalls, 4);
    assert.equal(multiItem.toolFailures, 3);

    // Analytics avgDurationMs must divide ONLY by timedCalls (missing duration does NOT dilute mean; 0 timedCalls => null)
    const anRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/console/trajectories/analytics",
      headers,
    });
    assert.equal(anRes.statusCode, 200);
    const toolBreakdown = anRes.json().toolBreakdown as Array<{
      name: string;
      calls: number;
      failures: number;
      avgDurationMs: number | null;
    }>;
    const readPageRow = toolBreakdown.find((r) => r.name === "read_page");
    const clickRow = toolBreakdown.find((r) => r.name === "click_element");
    const typeRow = toolBreakdown.find((r) => r.name === "type_text");
    const guardRow = toolBreakdown.find((r) => r.name === "guard_check");
    assert.deepEqual(readPageRow, {
      name: "read_page",
      calls: 2,
      failures: 1,
      failureRate: 0.5,
      totalDurationMs: 100,
      timedCalls: 1,
      avgDurationMs: 100,
    });
    assert.deepEqual(clickRow, {
      name: "click_element",
      calls: 2,
      failures: 1,
      failureRate: 0.5,
      totalDurationMs: 300,
      timedCalls: 2,
      avgDurationMs: 150,
    });
    assert.deepEqual(typeRow, {
      name: "type_text",
      calls: 1,
      failures: 1,
      failureRate: 1,
      totalDurationMs: 120,
      timedCalls: 1,
      avgDurationMs: 120,
    });
    assert.deepEqual(guardRow, {
      name: "guard_check",
      calls: 1,
      failures: 1,
      failureRate: 1,
      totalDurationMs: 0,
      timedCalls: 0,
      avgDurationMs: null,
    });

    // Simulate legacy v4 .index.json with inflated counts -> upgrades to v5 from disk JSON
    const usersDir = path.join(root, "duoflow-data", "users");
    const aliceDir = fs.readdirSync(usersDir).find((name) => name.startsWith("alice--"));
    assert.ok(aliceDir);
    const indexPath = path.join(usersDir, aliceDir, "trajectories", ".index.json");
    fs.writeFileSync(
      indexPath,
      JSON.stringify({
        version: 4,
        items: [
          {
            ...realItem,
            toolCalls: 4,
            toolFailures: 2,
            toolStats: [{ name: "read_page", calls: 4, failures: 2, totalDurationMs: 100 }],
          },
        ],
      }),
      "utf8",
    );

    const rebuiltList = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories",
      headers,
    });
    assert.equal(rebuiltList.statusCode, 200);
    const rebuiltReal = (rebuiltList.json().items as Array<Record<string, unknown>>).find(
      (it) => it.id === "conv-conv_real_1",
    );
    assert.ok(rebuiltReal);
    assert.equal(rebuiltReal.toolCalls, 2);
    assert.equal(rebuiltReal.toolFailures, 1);

    const upgradedIndex = JSON.parse(fs.readFileSync(indexPath, "utf8")) as { version: number };
    assert.equal(upgradedIndex.version, 5);

    // Distinct internal IDs sharing an external alias ("one" & "two" -> "p") must NOT collapse into 1 call,
    // and legacy unlinked multi-call same-name payloads ("t1"/"t2" vs "p1"/"p2") must NOT double-count into 4.
    const upEdgeCases = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers,
      payload: sampleTrajectory({
        meta: {
          uploadMode: "conversation-overwrite",
          runId: "run_edge",
          traceId: "trace_edge",
          conversationId: "conv_edge",
          title: "Shared alias & legacy unlinked",
          origin: "https://example.com",
        },
        runs: [
          {
            ...templateRun,
            runId: "run_edge",
            traceId: "trace_edge",
            outcome: "completed",
            durationMs: 300,
            tools: [
              { callId: "t1", name: "legacy_read", status: "completed", durationMs: 100 },
              { callId: "t2", name: "legacy_read", status: "completed", durationMs: 100 },
            ],
          },
        ],
        toolCallRecords: [
          {
            id: "one",
            idempotencyKey: "p",
            runId: "run_edge",
            name: "shared_alias_click",
            status: "committed",
          },
          {
            id: "two",
            idempotencyKey: "p",
            runId: "run_edge",
            name: "shared_alias_click",
            status: "failed",
          },
        ],
        messages: [
          {
            role: "tool",
            status: "complete",
            toolResult: {
              toolCallId: "p1",
              name: "legacy_read",
              status: "completed",
              result: "ok",
            },
            content: "ok",
          },
          {
            role: "tool",
            status: "complete",
            toolResult: {
              toolCallId: "p2",
              name: "legacy_read",
              status: "completed",
              result: "ok",
            },
            content: "ok",
          },
          {
            role: "tool",
            status: "complete",
            toolCallIds: ["one"],
            toolResult: {
              toolCallId: "p",
              name: "shared_alias_click",
              status: "completed",
              result: "ok",
            },
            content: "ok",
          },
          {
            role: "tool",
            status: "complete",
            toolCallIds: ["two"],
            toolResult: {
              toolCallId: "p",
              name: "shared_alias_click",
              status: "failed",
              result: "bad",
            },
            content: "bad",
          },
        ],
      }),
    });
    assert.equal(upEdgeCases.statusCode, 200);

    const edgeList = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories",
      headers,
    });
    const edgeItem = (edgeList.json().items as Array<Record<string, unknown>>).find(
      (it) => it.id === "conv-conv_edge",
    );
    assert.ok(edgeItem);
    assert.equal(edgeItem.toolCalls, 4);
    assert.equal(edgeItem.toolFailures, 1);

    const edgeAn = await app.inject({
      method: "GET",
      url: "/duoflow/api/console/trajectories/analytics",
      headers,
    });
    const edgeBreakdown = edgeAn.json().toolBreakdown as Array<{
      name: string;
      calls: number;
      failures: number;
      avgDurationMs: number | null;
    }>;
    assert.deepEqual(
      edgeBreakdown.find((r) => r.name === "legacy_read"),
      {
        name: "legacy_read",
        calls: 2,
        failures: 0,
        failureRate: 0,
        totalDurationMs: 200,
        timedCalls: 2,
        avgDurationMs: 100,
      },
    );
    assert.deepEqual(
      edgeBreakdown.find((r) => r.name === "shared_alias_click"),
      {
        name: "shared_alias_click",
        calls: 2,
        failures: 1,
        failureRate: 0.5,
        totalDurationMs: 0,
        timedCalls: 0,
        avgDurationMs: null,
      },
    );
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("POST /trajectories accepts gzip-compressed JSON, rejects corrupt/unsupported encodings, and blocks zip bombs", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoflow-trajectories-gzip-"));
  const authFile = path.join(root, "users.env");
  fs.writeFileSync(authFile, "alice|pass-a|token-alice-1234567890\n", "utf8");
  const config = loadConfig(["--root", root, "--auth-file", authFile], {
    WA_ROOT_API_ALIAS: "true",
  });
  const app = await buildApp({ config, logger: false });
  const authHeaders = { authorization: "Bearer token-alice-1234567890" };

  try {
    // 1. Valid gzip-compressed payload with compressed content-length
    const doc = sampleTrajectory({
      meta: {
        uploadMode: "conversation-overwrite",
        schemaVersion: 2,
        runId: "run_gzip_001",
        traceId: "trace_conv_gzip",
        conversationId: "conv_gzip",
        title: "Compressed 1000-turn trajectory",
        origin: "https://example.com",
        clientName: "Win Chrome",
        extensionVersion: "0.101.31",
      },
    });
    const rawJson = Buffer.from(JSON.stringify(doc), "utf8");
    const gzipped = zlib.gzipSync(rawJson);

    const okRes = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: {
        ...authHeaders,
        "content-type": "application/json",
        "content-encoding": "gzip",
        "content-length": String(gzipped.byteLength),
      },
      payload: gzipped,
    });
    assert.equal(okRes.statusCode, 200);
    const created = okRes.json();
    assert.equal(created.ok, true);
    assert.equal(created.id, "conv-conv_gzip");

    const fetchRes = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${created.id}`,
      headers: authHeaders,
    });
    assert.equal(fetchRes.statusCode, 200);
    assert.equal(fetchRes.json().meta.title, "Compressed 1000-turn trajectory");

    // 2. Corrupt gzip payload -> 400 INVALID_REQUEST
    const corruptRes = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: {
        ...authHeaders,
        "content-type": "application/json",
        "content-encoding": "gzip",
      },
      payload: Buffer.from("not-valid-gzip-bytes", "utf8"),
    });
    assert.equal(corruptRes.statusCode, 400);
    assert.equal(corruptRes.json().code, "INVALID_REQUEST");

    // 3. Unsupported Content-Encoding -> 415 UNSUPPORTED_MEDIA_TYPE
    const unsupportedRes = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: {
        ...authHeaders,
        "content-type": "application/json",
        "content-encoding": "deflate",
      },
      payload: zlib.deflateSync(rawJson),
    });
    assert.equal(unsupportedRes.statusCode, 415);
    assert.equal(unsupportedRes.json().code, "UNSUPPORTED_MEDIA_TYPE");

    // 4. Zip bomb (exceeds MAX_TRAJECTORY_BODY_BYTES while staying tiny compressed) -> 413 PAYLOAD_TOO_LARGE
    const zipBomb = zlib.gzipSync(Buffer.alloc(MAX_TRAJECTORY_BODY_BYTES + 1024 * 1024, 0x20));
    assert.ok(zipBomb.byteLength < 512 * 1024, "zip bomb compressed payload should stay tiny");
    const bombRes = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: {
        ...authHeaders,
        "content-type": "application/json",
        "content-encoding": "gzip",
        "content-length": String(zipBomb.byteLength),
      },
      payload: zipBomb,
    });
    assert.equal(bombRes.statusCode, 413);
    assert.equal(bombRes.json().code, "PAYLOAD_TOO_LARGE");

    // 5. Long multi-run conversation exceeding legacy 256-run limit (e.g. 300 runs) -> 200 OK
    const manyRuns = Array.from({ length: 300 }, (_, i) => ({
      runId: `run_long_${i + 1}`,
      traceId: "trace_conv_long_300",
      origin: "https://example.com",
      mode: "autonomous",
      source: "server-remote",
      startedAt: 1_764_000_000_000 + i * 1000,
      endedAt: 1_764_000_000_500 + i * 1000,
      durationMs: 500,
      outcome: "completed",
      taskOutcome: "completed",
      recordingComplete: true,
    }));
    const manyRunsPayload = JSON.stringify({
      ...sampleTrajectory({
        meta: {
          uploadMode: "conversation-overwrite",
          runId: "run_long_300",
          traceId: "trace_conv_long_300",
          conversationId: "conv_long_300",
          title: "Long 300-run stress conversation",
          origin: "https://example.com",
        },
      }),
      runs: manyRuns,
    });
    const gzMany = zlib.gzipSync(manyRunsPayload);
    const manyRes = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: {
        ...authHeaders,
        "content-type": "application/json",
        "content-encoding": "gzip",
        "content-length": String(gzMany.byteLength),
      },
      payload: gzMany,
    });
    assert.equal(manyRes.statusCode, 200);
    assert.equal(manyRes.json().id, "conv-conv_long_300");
    const manyDetail = await app.inject({
      method: "GET",
      url: "/duoflow/api/trajectories/conv-conv_long_300",
      headers: authHeaders,
    });
    assert.equal(manyDetail.statusCode, 200);
    assert.equal(manyDetail.json().runs.length, 300);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("trajectory routes store compact JSON, stream precompressed .br sidecar, support ?download=1, and serve Layer 2 overview/events/section APIs with cache invalidation", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoflow-trajectories-layer2-"));
  const authFile = path.join(root, "users.env");
  fs.writeFileSync(authFile, "alice|pass-a|token-alice-1234567890\n", "utf8");
  const config = loadConfig(["--root", root, "--auth-file", authFile], {
    WA_ROOT_API_ALIAS: "true",
  });
  const app = await buildApp({ config, logger: false });
  const authHeaders = { authorization: "Bearer token-alice-1234567890" };

  try {
    const convId = "conversation_layer2_large";
    const messages = [];
    const toolCallRecords = [];
    for (let i = 0; i < 65; i += 1) {
      messages.push({
        id: `m_u_${i}`,
        role: "user",
        content: `Turn ${i}: run step`,
        createdAt: 1_764_000_000_000 + i * 1000,
      });
      messages.push({
        id: `m_a_${i}`,
        role: "assistant",
        content: i === 64 ? "Final summary answer" : "",
        toolCalls: [
          {
            id: `ext_tc_${i}`,
            name: i % 10 === 0 ? "flaky_tool" : "read_page",
            arguments: { step: i },
          },
        ],
        createdAt: 1_764_000_000_200 + i * 1000,
      });
      const failed = i % 10 === 0;
      messages.push({
        id: `m_t_${i}`,
        role: "tool",
        runId: "run_layer2_1",
        toolCallIds: [`int_tc_${i}`],
        content: failed
          ? JSON.stringify({ ok: false, error: `boom_${i}` })
          : JSON.stringify({ ok: true, value: i }),
        toolResult: {
          toolCallId: `ext_tc_${i}`,
          name: failed ? "flaky_tool" : "read_page",
          status: failed ? "failed" : "succeeded",
          durationMs: 25,
        },
        createdAt: 1_764_000_000_400 + i * 1000,
      });
      toolCallRecords.push({
        id: `int_tc_${i}`,
        idempotencyKey: `ext_tc_${i}`,
        runId: "run_layer2_1",
        name: failed ? "flaky_tool" : "read_page",
        status: failed ? "failed" : "succeeded",
        arguments: { step: i },
        ...(failed ? { error: { message: `boom_${i}` } } : {}),
        createdAt: 1_764_000_000_300 + i * 1000,
        updatedAt: 1_764_000_000_400 + i * 1000,
      });
    }

    const doc = sampleTrajectory({
      messages,
      toolCallRecords,
      runRecords: [
        { id: "run_layer2_1", status: "completed", startedAt: 1_764_000_000_000 },
        { id: "run_layer2_2", status: "completed", startedAt: 1_764_000_060_000 },
      ],
      contextDefinitions: {
        systemPrompts: { sys_h1: { hash: "sys_h1", chars: 20, text: "System prompt body" } },
        toolDefinitions: {
          tools_h1: {
            hash: "tools_h1",
            count: 2,
            chars: 120,
            names: ["read_page", "flaky_tool"],
            tools: [],
          },
        },
      },
      latestRequestPayload: {
        callOrdinal: 2,
        model: "gpt-4o-mini",
        body: { model: "gpt-4o-mini", messages: [{ role: "user", content: "final" }] },
      },
      diagnostics: {
        turnCount: 65,
        runCount: 1,
        messageCount: messages.length,
        modelCalls: 1,
        toolCalls: toolCallRecords.length,
        toolFailureCount: 7,
        totalTokens: 12345,
        signals: ["tool_failures"],
        hasIssues: true,
      },
      meta: {
        uploadMode: "conversation-overwrite",
        schemaVersion: 2,
        runId: "run_layer2_1",
        traceId: `trace_${convId}`,
        conversationId: convId,
        title: "Layer 2 Large Session",
        origin: "https://example.com",
        extensionVersion: "0.101.32",
      },
    });

    const postRes = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: authHeaders,
      payload: doc,
    });
    assert.equal(postRes.statusCode, 200);
    const trajId = postRes.json().id as string;
    assert.equal(trajId, `conv-${convId}`);

    // 1. Compact JSON on disk (no pretty-print newlines/indentation) + .cache/<id>.json.br created
    const usersDir = path.join(root, "duoflow-data", "users");
    const aliceDir = fs.readdirSync(usersDir).find((name) => name.startsWith("alice--"));
    assert.ok(aliceDir);
    const trajDir = path.join(usersDir, aliceDir, "trajectories");
    const storedRaw = fs.readFileSync(path.join(trajDir, `${trajId}.json`), "utf8");
    assert.equal(
      storedRaw.trim().includes("\n  "),
      false,
      "stored JSON should be compact without pretty indentation",
    );
    const brCachePath = path.join(trajDir, ".cache", `${trajId}.json.br`);
    assert.equal(fs.existsSync(brCachePath), true, ".br sidecar should be precompressed on upload");

    // 2. GET with Accept-Encoding: br streams precompressed sidecar, and ?download=1 sets Content-Disposition
    const brRes = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${trajId}?download=1`,
      headers: { ...authHeaders, "accept-encoding": "br" },
    });
    assert.equal(brRes.statusCode, 200);
    assert.equal(brRes.headers["content-encoding"], "br");
    assert.match(
      String(brRes.headers["content-disposition"]),
      new RegExp(`attachment; filename="${trajId}\\.json"`),
    );
    const decoded = JSON.parse(zlib.brotliDecompressSync(brRes.rawPayload).toString("utf8"));
    assert.equal(decoded.messages.length, messages.length);

    // 3. GET /overview strips bulky fields and includes exact counts & failedToolCallRecords
    const ovRes = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${trajId}/overview`,
      headers: authHeaders,
    });
    assert.equal(ovRes.statusCode, 200);
    const ov = ovRes.json();
    assert.equal(ov.ok, true);
    assert.equal(ov.projected, true);
    assert.equal(ov.trajectory.messages, undefined);
    assert.equal(ov.trajectory.contextDefinitions, undefined);
    assert.equal(ov.trajectory.latestRequestPayload, undefined);
    assert.equal(ov.trajectory.runRecords, undefined);
    assert.equal(ov.trajectory.toolCallRecords.length, 7);
    assert.equal(ov.sections.messageCount, messages.length);
    assert.equal(ov.sections.toolCallRecordCount, 65);
    assert.equal(ov.sections.failedToolCallRecordCount, 7);
    assert.equal(ov.sections.hasContextDefinitions, true);
    assert.equal(ov.sections.hasLatestRequestPayload, true);
    assert.equal(ov.sections.runRecordCount, 2);
    assert.equal(ov.timelineCounts.errors, 7);
    assert.ok(ov.timelineCounts.all >= messages.length);
    assert.ok(ov.timelineCounts.conv >= 65);

    // 4. ETag 304 on /overview
    const ovEtag = String(ovRes.headers.etag || "");
    assert.ok(ovEtag.length > 0);
    const ov304 = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${trajId}/overview`,
      headers: { ...authHeaders, "if-none-match": ovEtag },
    });
    assert.equal(ov304.statusCode, 304);

    // 5. GET /events pagination, tail=1, filter=errors, toolMetaById
    const evPage1 = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${trajId}/events?filter=all&offset=0&limit=30`,
      headers: authHeaders,
    });
    assert.equal(evPage1.statusCode, 200);
    const page1 = evPage1.json();
    assert.equal(page1.items.length, 30);
    assert.equal(page1.offset, 0);
    assert.equal(page1.hasPrev, false);
    assert.equal(page1.hasMore, true);
    assert.ok(Object.keys(page1.toolMetaById).length > 0);

    const evTail = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${trajId}/events?filter=all&limit=20&tail=1`,
      headers: authHeaders,
    });
    assert.equal(evTail.statusCode, 200);
    const tailPage = evTail.json();
    assert.equal(tailPage.items.length, 20);
    assert.equal(tailPage.hasMore, false);
    assert.equal(tailPage.hasPrev, true);
    assert.equal(tailPage.offset, tailPage.total - 20);

    const evErrors = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${trajId}/events?filter=errors&offset=0&limit=40`,
      headers: authHeaders,
    });
    assert.equal(evErrors.statusCode, 200);
    assert.equal(evErrors.json().total, 7);
    assert.equal(evErrors.json().items.length, 7);

    // 6. GET /section/defs, /section/payload, /section/diagnostics
    const defsRes = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${trajId}/section/defs`,
      headers: authHeaders,
    });
    assert.equal(defsRes.statusCode, 200);
    assert.equal(defsRes.json().contextDefinitions.systemPrompts.sys_h1.text, "System prompt body");

    const payloadRes = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${trajId}/section/payload`,
      headers: authHeaders,
    });
    assert.equal(payloadRes.statusCode, 200);
    assert.equal(payloadRes.json().latestRequestPayload.model, "gpt-4o-mini");

    const diagRes = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${trajId}/section/diagnostics`,
      headers: authHeaders,
    });
    assert.equal(diagRes.statusCode, 200);
    assert.equal(diagRes.json().runRecords.length, 2);

    // 7. Overwrite invalidates parsed cache & .br sidecar immediately
    const updatedDoc = { ...doc, meta: { ...doc.meta, title: "Updated Layer 2 Title" } };
    const post2 = await app.inject({
      method: "POST",
      url: "/duoflow/api/trajectories",
      headers: authHeaders,
      payload: updatedDoc,
    });
    assert.equal(post2.statusCode, 200);
    const ovAfter = await app.inject({
      method: "GET",
      url: `/duoflow/api/trajectories/${trajId}/overview`,
      headers: authHeaders,
    });
    assert.equal(ovAfter.statusCode, 200);
    assert.equal(ovAfter.json().trajectory.meta.title, "Updated Layer 2 Title");

    // 8. DELETE removes both .json and .cache/<id>.json.br
    const delRes = await app.inject({
      method: "DELETE",
      url: `/duoflow/api/trajectories/${trajId}`,
      headers: authHeaders,
    });
    assert.equal(delRes.statusCode, 200);
    assert.equal(
      fs.existsSync(brCachePath),
      false,
      ".br sidecar should be deleted with trajectory",
    );
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
