import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";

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
