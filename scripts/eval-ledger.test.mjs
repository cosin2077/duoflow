import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { appendEvalLedgerEntry, formatLedgerMarkdown, readEvalLedger } from "./eval-ledger.mjs";

test("eval-ledger appends, reads, and renders schemaVersion 1 reports", () => {
  const dir = mkdtempSync(join(tmpdir(), "duoflow-ledger-"));
  try {
    const ledgerPath = join(dir, "ledger.jsonl");
    const sampleReport = {
      schemaVersion: 1,
      suite: "agent-core-micro",
      extensionVersion: "0.99.37",
      gitSha: "74901f77",
      buildId: "build_xyz",
      model: null,
      summary: {
        total: 5,
        passed: 5,
        passRate: 1,
        medianElapsedMs: 12,
        toolErrorRate: 0,
      },
      cases: [],
    };
    const entry = appendEvalLedgerEntry(sampleReport, {
      ledgerPath,
      label: "baseline-0.99.37",
      verdict: "SHIP",
      notes: "Zero-cost micro baseline",
    });
    assert.equal(entry.passed, 5);
    assert.equal(entry.verdict, "SHIP");

    const rows = readEvalLedger(ledgerPath);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].gitSha, "74901f77");

    const md = formatLedgerMarkdown(rows);
    assert.ok(md.includes("agent-core-micro"));
    assert.ok(md.includes("SHIP"));
    assert.ok(md.includes("0.99.37"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
