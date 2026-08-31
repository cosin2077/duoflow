import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const moduleUrl = new URL("./audit-upstream-source-ledger.mjs", import.meta.url);

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function loadAuditModule() {
  return import(moduleUrl.href).catch(() => ({}));
}

async function withLedgerFixture(run) {
  const directory = await mkdtemp(path.join(tmpdir(), "web-assist-source-ledger-"));
  const clientPath = path.join(directory, "client.js");
  const serverPath = path.join(directory, "server.js");
  const clientSource = "client one\nclient two\nclient three\n";
  const serverSource = "server one\nserver two\n";
  await Promise.all([writeFile(clientPath, clientSource), writeFile(serverPath, serverSource)]);
  const ledger = {
    schemaVersion: 1,
    files: {
      client: {
        path: clientPath,
        lineCount: 3,
        sha256: sha256(clientSource),
      },
      server: {
        path: serverPath,
        lineCount: 2,
        sha256: sha256(serverSource),
      },
    },
    regions: [
      {
        file: "client",
        id: "client-bootstrap",
        startLine: 1,
        endLine: 2,
        sourceSha256: sha256("client one\nclient two"),
        domain: "bootstrap",
        status: "oracle-verified",
        upstreamSymbols: ["boot"],
        extensionPaths: ["src/bootstrap.ts"],
        testPaths: ["src/bootstrap.test.ts"],
        visualStates: [],
        serverLinks: [],
        nativeUpgrade: null,
        reviewNotes: "Checked initialization and failure branch.",
      },
      {
        file: "client",
        id: "client-ui",
        startLine: 3,
        endLine: 3,
        sourceSha256: sha256("client three"),
        domain: "ui",
        status: "oracle-verified",
        upstreamSymbols: ["mount"],
        extensionPaths: ["src/ui.tsx"],
        testPaths: ["e2e/ui.spec.ts"],
        visualStates: ["main.empty"],
        serverLinks: [],
        nativeUpgrade: null,
        reviewNotes: "Compared upstream and extension empty state.",
      },
      {
        file: "server",
        id: "server-http",
        startLine: 1,
        endLine: 2,
        sourceSha256: sha256("server one\nserver two"),
        domain: "http",
        status: "native-upgrade-verified",
        upstreamSymbols: ["route"],
        extensionPaths: ["apps/server/src/app.ts"],
        testPaths: ["apps/server/src/app.test.ts"],
        visualStates: [],
        serverLinks: ["GET /health"],
        nativeUpgrade: "Typed route and stricter error boundary.",
        reviewNotes: "Compared success, auth and malformed request branches.",
      },
    ],
  };

  try {
    await run({ clientPath, serverPath, ledger });
  } finally {
    await rm(directory, { recursive: true });
  }
}

test("source ledger accepts complete non-overlapping Oracle evidence", async () => {
  const module = await loadAuditModule();
  assert.equal(typeof module.auditSourceLedger, "function", "audit module must exist");

  await withLedgerFixture(async ({ ledger }) => {
    const result = await module.auditSourceLedger({ ledger, requireComplete: true });
    assert.deepEqual(result.files, {
      client: { lineCount: 3, coveredLines: 3, coverage: 1 },
      server: { lineCount: 2, coveredLines: 2, coverage: 1 },
    });
    assert.deepEqual(result.statuses, {
      "native-upgrade-verified": 1,
      "oracle-verified": 2,
    });
    assert.deepEqual(result.incompleteRegions, []);
  });
});

test("source ledger rejects gaps, overlaps and out-of-bounds ranges", async () => {
  const module = await loadAuditModule();
  await withLedgerFixture(async ({ ledger }) => {
    const cases = [
      {
        mutate(value) {
          value.regions.splice(1, 1);
        },
        error: /client line gap: expected 3, received EOF/u,
      },
      {
        mutate(value) {
          value.regions[1].startLine = 2;
        },
        error: /client line overlap: expected 3, received 2/u,
      },
      {
        mutate(value) {
          value.regions[2].endLine = 3;
        },
        error: /server region server-http is out of bounds/u,
      },
    ];
    for (const fixture of cases) {
      const changed = structuredClone(ledger);
      fixture.mutate(changed);
      await assert.rejects(module.auditSourceLedger({ ledger: changed }), fixture.error);
    }
  });
});

test("source ledger rejects file and region content drift", async () => {
  const module = await loadAuditModule();
  await withLedgerFixture(async ({ ledger, clientPath }) => {
    await writeFile(clientPath, "changed one\nclient two\nclient three\n");
    await assert.rejects(module.auditSourceLedger({ ledger }), /client file SHA-256 drift/u);

    const regionDrift = structuredClone(ledger);
    regionDrift.regions[0].sourceSha256 = "0".repeat(64);
    await writeFile(clientPath, "client one\nclient two\nclient three\n");
    await assert.rejects(
      module.auditSourceLedger({ ledger: regionDrift }),
      /client region client-bootstrap SHA-256 drift/u,
    );
  });
});

test("strict source ledger rejects unreviewed regions and missing evidence", async () => {
  const module = await loadAuditModule();
  await withLedgerFixture(async ({ ledger }) => {
    const pending = structuredClone(ledger);
    pending.regions[0].status = "unreviewed";
    pending.regions[0].extensionPaths = [];
    pending.regions[0].testPaths = [];
    const report = await module.auditSourceLedger({
      ledger: pending,
      requireComplete: false,
    });
    assert.deepEqual(report.incompleteRegions, ["client-bootstrap"]);
    await assert.rejects(
      module.auditSourceLedger({ ledger: pending, requireComplete: true }),
      /incomplete source regions: client-bootstrap/u,
    );

    const missingVisualEvidence = structuredClone(ledger);
    missingVisualEvidence.regions[1].visualStates = [];
    await assert.rejects(
      module.auditSourceLedger({ ledger: missingVisualEvidence, requireComplete: true }),
      /client-ui is missing visualStates/u,
    );
  });
});

test("source ledger rejects duplicate ids and unknown file keys", async () => {
  const module = await loadAuditModule();
  await withLedgerFixture(async ({ ledger }) => {
    const duplicate = structuredClone(ledger);
    duplicate.regions[1].id = duplicate.regions[0].id;
    await assert.rejects(
      module.auditSourceLedger({ ledger: duplicate }),
      /duplicate region id: client-bootstrap/u,
    );

    const unknown = structuredClone(ledger);
    unknown.regions[0].file = "companion";
    await assert.rejects(
      module.auditSourceLedger({ ledger: unknown }),
      /unknown ledger file: companion/u,
    );
  });
});
