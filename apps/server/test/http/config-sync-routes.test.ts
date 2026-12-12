import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";

function sampleEnvelope(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    version: 1,
    kdf: "PBKDF2-SHA256",
    iterations: 310_000,
    cipher: "AES-256-GCM",
    salt: "0123456789abcdef0123456789abcdef",
    iv: "abcdef0123456789abcdef01",
    ciphertext: "dGVzdC1jaXBoZXJ0ZXh0LWJhc2U2NC1wYXlsb2Fk",
    updatedAt: 1_764_000_000_000,
    summary: {
      providerCount: 3,
      memoryCount: 12,
      skillGuideCount: 2,
      hookCount: 2,
      automationCount: 1,
      deviceName: "Workstation",
      extensionVersion: "0.95.85",
    },
    ...overrides,
  };
}

test("config-sync routes support encrypted blob put, history snapshots, conflict 409, version restore, tenant isolation and delete", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoflow-config-sync-"));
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
    // Health exposes config_sync capability on both /duoflow/api/health and bare /api/health
    const healthRes = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(healthRes.statusCode, 200);
    const healthBody = healthRes.json();
    assert.ok(healthBody.capabilities.includes("config_sync"));

    // Unauthenticated request rejected
    const unauthRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/config-sync",
    });
    assert.equal(unauthRes.statusCode, 401);

    // Initially not found
    const emptyRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/config-sync",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(emptyRes.statusCode, 200);
    assert.deepEqual(emptyRes.json(), { ok: true, found: false, history: [] });

    // Put v1 encrypted envelope for alice
    const v1 = sampleEnvelope({
      updatedAt: 1_764_000_000_001,
      ciphertext: "djEtY2lwaGVydGV4dC1wYXlsb2Fk",
    });
    const put1Res = await app.inject({
      method: "PUT",
      url: "/duoflow/api/config-sync",
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload: v1,
    });
    assert.equal(put1Res.statusCode, 200);
    const put1Body = put1Res.json();
    assert.equal(put1Body.ok, true);
    assert.equal(put1Body.updatedAt, v1.updatedAt);
    assert.equal(put1Body.historyCount, 0);

    // Stale expectedUpdatedAt returns 409 CONFIG_SYNC_CONFLICT
    const conflictRes = await app.inject({
      method: "PUT",
      url: "/duoflow/api/config-sync?expectedUpdatedAt=999",
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload: sampleEnvelope({ updatedAt: 1_764_000_000_002 }),
    });
    assert.equal(conflictRes.statusCode, 409);
    assert.equal(conflictRes.json().code, "CONFIG_SYNC_CONFLICT");

    // Put v2 with matching expectedUpdatedAt archives v1 into history
    const v2 = sampleEnvelope({
      updatedAt: 1_764_000_000_002,
      ciphertext: "djItY2lwaGVydGV4dC1wYXlsb2Fk",
    });
    const put2Res = await app.inject({
      method: "PUT",
      url: `/api/config-sync?expectedUpdatedAt=${v1.updatedAt}`,
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload: v2,
    });
    assert.equal(put2Res.statusCode, 200);
    assert.equal(put2Res.json().historyCount, 1);

    // Meta-only get omits ciphertext envelope and lists history
    const metaRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/config-sync?metaOnly=1",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(metaRes.statusCode, 200);
    const metaBody = metaRes.json();
    assert.equal(metaBody.found, true);
    assert.equal(metaBody.envelope, undefined);
    assert.equal(metaBody.updatedAt, v2.updatedAt);
    assert.match(metaBody.id, new RegExp(`^${v2.updatedAt}-[a-f0-9]{8}$`));
    assert.equal(metaBody.history.length, 1);
    assert.equal(metaBody.history[0].updatedAt, v1.updatedAt);
    assert.match(metaBody.history[0].id, new RegExp(`^${v1.updatedAt}-[a-f0-9]{8}$`));

    // Fetch historical v1 via its full timestamp-hash id
    const histByIdRes = await app.inject({
      method: "GET",
      url: `/duoflow/api/config-sync?version=${encodeURIComponent(metaBody.history[0].id)}`,
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(histByIdRes.statusCode, 200);
    assert.deepEqual(histByIdRes.json().envelope, v1);

    // Put v3 so history has [v2, v1], then delete v1 from history, then delete latest v3 (promoting v2)
    const v3 = sampleEnvelope({
      updatedAt: 1_764_000_000_003,
      ciphertext: "djMtY2lwaGVydGV4dC1wYXlsb2Fk",
    });
    const put3Res = await app.inject({
      method: "PUT",
      url: `/duoflow/api/config-sync?expectedUpdatedAt=${v2.updatedAt}`,
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload: v3,
    });
    assert.equal(put3Res.statusCode, 200);
    const v3Id = put3Res.json().id as string;

    const delHistRes = await app.inject({
      method: "DELETE",
      url: `/duoflow/api/config-sync?version=${encodeURIComponent(metaBody.history[0].id)}`,
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(delHistRes.statusCode, 200);
    assert.deepEqual(delHistRes.json(), { ok: true, deleted: true });

    const afterDelHistMeta = (
      await app.inject({
        method: "GET",
        url: "/duoflow/api/config-sync?metaOnly=1",
        headers: { authorization: "Bearer token-alice-1234567890" },
      })
    ).json();
    assert.equal(afterDelHistMeta.history.length, 1);
    assert.equal(afterDelHistMeta.history[0].updatedAt, v2.updatedAt);

    const delLatestRes = await app.inject({
      method: "DELETE",
      url: `/duoflow/api/config-sync?version=${encodeURIComponent(v3Id)}`,
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(delLatestRes.statusCode, 200);
    assert.deepEqual(delLatestRes.json(), { ok: true, deleted: true });

    const promotedMeta = (
      await app.inject({
        method: "GET",
        url: "/duoflow/api/config-sync?metaOnly=1",
        headers: { authorization: "Bearer token-alice-1234567890" },
      })
    ).json();
    assert.equal(promotedMeta.found, true);
    assert.equal(promotedMeta.updatedAt, v2.updatedAt);
    assert.equal(promotedMeta.history.length, 0);

    // Tenant isolation: bob does not see alice's config
    const bobRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/config-sync",
      headers: { authorization: "Bearer token-bob-1234567890" },
    });
    assert.equal(bobRes.statusCode, 200);
    assert.deepEqual(bobRes.json(), { ok: true, found: false, history: [] });

    // Invalid payload rejected
    const badRes = await app.inject({
      method: "PUT",
      url: "/duoflow/api/config-sync",
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload: sampleEnvelope({ iterations: 1000 }),
    });
    assert.equal(badRes.statusCode, 400);

    // Delete removes active envelope
    const delRes = await app.inject({
      method: "DELETE",
      url: "/duoflow/api/config-sync",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(delRes.statusCode, 200);
    assert.deepEqual(delRes.json(), { ok: true, deleted: true });

    const afterDelRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/config-sync",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(afterDelRes.json().found, false);

    // Unknown summary metadata keys are stripped by schema evolution instead of failing reads
    const extraSummaryPut = await app.inject({
      method: "PUT",
      url: "/duoflow/api/config-sync",
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload: sampleEnvelope({
        updatedAt: 1_700_000_009_000,
        summary: {
          providerCount: 2,
          memoryCount: 1,
          futureMetricCount: 7,
          skillGuideCount: 1,
          hookCount: 0,
          automationCount: 0,
        },
      }),
    });
    assert.equal(extraSummaryPut.statusCode, 200);
    assert.equal("futureMetricCount" in extraSummaryPut.json().summary, false);
    const extraSummaryGet = await app.inject({
      method: "GET",
      url: "/duoflow/api/config-sync?metaOnly=1",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(extraSummaryGet.statusCode, 200);
    assert.equal(extraSummaryGet.json().found, true);
    assert.equal(extraSummaryGet.json().summary.providerCount, 2);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
