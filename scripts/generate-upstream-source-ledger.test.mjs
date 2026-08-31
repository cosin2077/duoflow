import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const generatorPath = path.resolve("scripts/generate-upstream-source-ledger.mjs");

const clientRegionSpecs = [
  { id: "metadata", domain: "metadata", anchor: /^BEGIN$/mu },
  { id: "runtime", domain: "runtime", anchor: /^RUNTIME$/mu },
  { id: "startup", domain: "startup", anchor: /^STARTUP$/mu },
];
const serverSources = [
  {
    key: "server/app",
    path: "server/src/app.ts",
    source: "SERVER\nserver body\n",
    id: "server-module-app",
    domain: "server-http",
  },
];

async function loadGeneratorModule() {
  const directory = await mkdtemp(path.join(tmpdir(), "web-assist-ledger-generator-"));
  const project = path.join(directory, "web-assist");
  const upstream = path.join(directory, "wuji-bot");
  await Promise.all([mkdir(path.join(project, "docs"), { recursive: true }), mkdir(upstream)]);
  await Promise.all([
    writeFile(path.join(project, "docs/upstream-source-ledger.json"), '{"regions":[]}\n'),
    writeFile(path.join(upstream, "tampermonkey.web-assist.js"), "fixture client\n"),
    writeFile(path.join(upstream, "server-placeholder.ts"), "fixture server\n"),
  ]);
  const previousCwd = process.cwd();
  try {
    process.chdir(project);
    return await import(`${pathToFileURL(generatorPath).href}?test=${Date.now()}`);
  } finally {
    process.chdir(previousCwd);
    await rm(directory, { recursive: true });
  }
}

function generate(module, clientSource, existing = { regions: [] }, sources = serverSources) {
  return module.generateSourceLedger({
    clientSource,
    serverSources: sources,
    existing,
    baselineDate: "2026-08-30",
    clientPath: "client.js",
    clientRegionSpecs,
  });
}

test("an insertion inside one semantic region preserves later anchored regions", async () => {
  const module = await loadGeneratorModule();
  assert.equal(
    typeof module.generateSourceLedger,
    "function",
    "generateSourceLedger must be exported",
  );

  const initial = generate(module, "BEGIN\nmetadata\nRUNTIME\nbody\nSTARTUP\nboot\n");
  const reviewed = structuredClone(initial);
  for (const region of reviewed.regions) {
    region.status = "mapped";
    region.reviewNotes = `reviewed ${region.id}`;
  }

  const changed = generate(
    module,
    "BEGIN\nmetadata\nnew metadata line\nRUNTIME\nbody\nSTARTUP\nboot\n",
    reviewed,
  );
  const byId = new Map(changed.regions.map((region) => [region.id, region]));
  assert.equal(byId.get("metadata").status, "unreviewed");
  assert.equal(byId.get("runtime").status, "mapped");
  assert.equal(byId.get("runtime").startLine, 4);
  assert.equal(byId.get("startup").status, "mapped");
  assert.equal(byId.get("startup").startLine, 6);
  assert.equal(byId.get("server-module-app").status, "mapped");
});

test("semantic region anchors must be present exactly once", async () => {
  const module = await loadGeneratorModule();

  assert.throws(
    () => generate(module, "BEGIN\nmetadata\nSTARTUP\nboot\n"),
    /client region runtime anchor is missing/u,
  );
  assert.throws(
    () => generate(module, "BEGIN\nRUNTIME\nbody\nRUNTIME\nSTARTUP\nboot\n"),
    /client region runtime anchor is not unique/u,
  );
});

test("semantic region anchors must remain in declared order", async () => {
  const module = await loadGeneratorModule();

  assert.throws(
    () => generate(module, "BEGIN\nSTARTUP\nboot\nRUNTIME\nbody\n"),
    /client region startup anchor is out of order/u,
  );
});

test("blank lines before an anchor do not become part of the next region", async () => {
  const module = await loadGeneratorModule();
  assert.equal(typeof module.sourceLineAnchor, "function", "sourceLineAnchor must be exported");
  const ledger = module.generateSourceLedger({
    clientSource: "BEGIN\nmetadata\n\n  RUNTIME\nbody\n\n  STARTUP\nboot\n",
    serverSources,
    existing: { regions: [] },
    baselineDate: "2026-08-30",
    clientPath: "client.js",
    clientRegionSpecs: [
      { id: "metadata", domain: "metadata", anchor: module.sourceLineAnchor("BEGIN") },
      { id: "runtime", domain: "runtime", anchor: module.sourceLineAnchor("RUNTIME") },
      { id: "startup", domain: "startup", anchor: module.sourceLineAnchor("STARTUP") },
    ],
  });
  const byId = new Map(ledger.regions.map((region) => [region.id, region]));
  assert.equal(byId.get("runtime").startLine, 4);
  assert.equal(byId.get("startup").startLine, 7);
});

test("each modular Server source is hashed and reviewed independently", async () => {
  const module = await loadGeneratorModule();
  const initialSources = [
    ...serverSources,
    {
      key: "server/config/config",
      path: "server/src/config/config.ts",
      source: "export const port = 3000;\n",
      id: "server-module-config-config",
      domain: "server-config",
    },
  ];
  const initial = generate(
    module,
    "BEGIN\nmetadata\nRUNTIME\nbody\nSTARTUP\nboot\n",
    { regions: [] },
    initialSources,
  );
  const reviewed = structuredClone(initial);
  for (const region of reviewed.regions) region.status = "mapped";

  const changed = generate(
    module,
    "BEGIN\nmetadata\nRUNTIME\nbody\nSTARTUP\nboot\n",
    reviewed,
    [
      initialSources[0],
      { ...initialSources[1], source: "export const port = 8787;\n" },
      {
        key: "server/remote-control/model",
        path: "server/src/remote-control/model.ts",
        source: "export type Task = {};\n",
        id: "server-module-remote-control-model",
        domain: "server-remote",
      },
    ],
  );
  const byId = new Map(changed.regions.map((region) => [region.id, region]));
  assert.equal(byId.get("server-module-app").status, "mapped");
  assert.equal(byId.get("server-module-config-config").status, "unreviewed");
  assert.equal(byId.get("server-module-remote-control-model").status, "unreviewed");
  assert.deepEqual(Object.keys(changed.files), [
    "client",
    "server/app",
    "server/config/config",
    "server/remote-control/model",
  ]);
  assert.equal(changed.files["server/remote-control/model"].lineCount, 1);
});
