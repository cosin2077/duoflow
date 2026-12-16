import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const WORKSPACE_MANIFESTS = [
  "package.json",
  "apps/extension/package.json",
  "apps/server/package.json",
  "apps/companion/package.json",
  "apps/website/package.json",
  "packages/agent-core/package.json",
  "packages/brand/package.json",
  "packages/contracts/package.json",
  "packages/i18n/package.json",
  "packages/opendive-stream/package.json",
];

function parseCatalogKeys(workspaceYaml) {
  const keys = new Set();
  let inCatalog = false;
  for (const rawLine of workspaceYaml.split(/\r?\n/u)) {
    if (/^catalog:\s*$/u.test(rawLine)) {
      inCatalog = true;
      continue;
    }
    if (inCatalog) {
      if (rawLine.trim() === "" || rawLine.trim().startsWith("#")) continue;
      if (!rawLine.startsWith(" ")) {
        inCatalog = false;
        continue;
      }
      const match = rawLine.match(/^\s+(?:"([^"]+)"|'([^']+)'|([^:\s]+))\s*:/u);
      const name = match?.[1] ?? match?.[2] ?? match?.[3];
      if (name) keys.add(name);
    }
  }
  return keys;
}

test("extension package.json version matches apps/extension/src/version.ts", () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "apps/extension/package.json"), "utf8"),
  );
  const versionTs = fs.readFileSync(path.join(REPO_ROOT, "apps/extension/src/version.ts"), "utf8");
  const match = versionTs.match(/DUOFLOW_VERSION\s*=\s*"([^"]+)"/u);
  assert.ok(match?.[1], "DUOFLOW_VERSION not found in apps/extension/src/version.ts");
  assert.strictEqual(
    match[1],
    pkg.version,
    `apps/extension/src/version.ts (${match[1]}) must match apps/extension/package.json (${pkg.version})`,
  );
});

test("workspace package.json manifests share consistent metadata, engines, and dependency pinning", () => {
  const workspaceYaml = fs.readFileSync(path.join(REPO_ROOT, "pnpm-workspace.yaml"), "utf8");
  const catalogKeys = parseCatalogKeys(workspaceYaml);
  assert.ok(catalogKeys.size > 0, "Expected shared catalog entries in pnpm-workspace.yaml");

  for (const relPath of WORKSPACE_MANIFESTS) {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8"));
    assert.strictEqual(pkg.private, true, `${relPath} must set "private": true`);
    assert.strictEqual(pkg.type, "module", `${relPath} must set "type": "module"`);
    assert.strictEqual(pkg.license, "MIT", `${relPath} must set "license": "MIT"`);
    assert.ok(
      typeof pkg.description === "string" && pkg.description.trim().length > 0,
      `${relPath} must declare a non-empty description`,
    );
    assert.strictEqual(
      pkg.engines?.node,
      ">=22.18.0",
      `${relPath} must declare engines.node = ">=22.18.0"`,
    );

    for (const section of ["dependencies", "devDependencies"]) {
      for (const [dep, spec] of Object.entries(pkg[section] ?? {})) {
        if (dep.startsWith("@duoflow/") || dep.startsWith("@opendive/")) {
          assert.strictEqual(
            spec,
            "workspace:*",
            `${relPath} (${section}.${dep}) must use "workspace:*", got "${spec}"`,
          );
          continue;
        }
        if (catalogKeys.has(dep)) {
          assert.strictEqual(
            spec,
            "catalog:",
            `${relPath} (${section}.${dep}) is in pnpm-workspace.yaml catalog and must use "catalog:", got "${spec}"`,
          );
          continue;
        }
        assert.ok(
          typeof spec === "string" && !spec.startsWith("^") && !spec.startsWith("~"),
          `${relPath} (${section}.${dep}) must pin an exact version, got "${spec}"`,
        );
      }
    }
  }
});
