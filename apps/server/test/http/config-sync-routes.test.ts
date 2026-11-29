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
      skillCount: 4,
      hookCount: 2,
      automationCount: 1,
      deviceName: "Workstation",
      extensionVersion: "0.95.83",
    },
    ...overrides,
  };
}

test("config-sync routes support encrypted blob put, metaOnly, get, tenant isolation and delete", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoflow-config-sync-"));
  const authFile = path.join(root, "users.env");
  fs.writeFileSync(
    authFile,
    "alice|pass-a|token-alice-1234567890\nbob|pass-b|token-bob-1234567890\n",
    "utf8",
  );
  const config = loadConfig(["--root", root, "--auth-file", authFile], {});
  const app = await buildApp({ config, logger: false });

  try {
    // Health exposes config_sync capability
    const healthRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/health",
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
    assert.deepEqual(emptyRes.json(), { ok: true, found: false });

    // Put encrypted envelope for alice
    const envelope = sampleEnvelope();
    const putRes = await app.inject({
      method: "PUT",
      url: "/duoflow/api/config-sync",
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload: envelope,
    });
    assert.equal(putRes.statusCode, 200);
    const putBody = putRes.json();
    assert.equal(putBody.ok, true);
    assert.equal(putBody.updatedAt, envelope.updatedAt);
    assert.equal(putBody.summary.providerCount, 3);
    assert.ok(putBody.sizeBytes > 0);

    // Meta-only get omits ciphertext envelope
    const metaRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/config-sync?metaOnly=1",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(metaRes.statusCode, 200);
    const metaBody = metaRes.json();
    assert.equal(metaBody.found, true);
    assert.equal(metaBody.envelope, undefined);
    assert.equal(metaBody.summary.skillCount, 4);

    // Full get returns envelope
    const fullRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/config-sync",
      headers: { authorization: "Bearer token-alice-1234567890" },
    });
    assert.equal(fullRes.statusCode, 200);
    const fullBody = fullRes.json();
    assert.equal(fullBody.found, true);
    assert.deepEqual(fullBody.envelope, envelope);

    // Tenant isolation: bob does not see alice's config
    const bobRes = await app.inject({
      method: "GET",
      url: "/duoflow/api/config-sync",
      headers: { authorization: "Bearer token-bob-1234567890" },
    });
    assert.equal(bobRes.statusCode, 200);
    assert.deepEqual(bobRes.json(), { ok: true, found: false });

    // Invalid payload rejected
    const badRes = await app.inject({
      method: "PUT",
      url: "/duoflow/api/config-sync",
      headers: { authorization: "Bearer token-alice-1234567890" },
      payload: sampleEnvelope({ iterations: 1000 }),
    });
    assert.equal(badRes.statusCode, 400);

    // Delete removes envelope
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
    assert.deepEqual(afterDelRes.json(), { ok: true, found: false });
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
