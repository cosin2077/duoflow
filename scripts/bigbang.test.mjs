import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import {
  computeContrastRatio,
  parseBigBangArgs,
  REPO_ROOT,
  resolveViewport,
  SCENARIO_NAMES,
  startFixtureServer,
  VIEWPORT_PRESETS,
} from "./lib/bigbang-probe.mjs";

test("parseBigBangArgs parses matrix, scenario, viewport, filmstrip, real, and replay flags", () => {
  const defaults = parseBigBangArgs([]);
  assert.equal(defaults.single, false);
  assert.equal(defaults.real, false);
  assert.equal(defaults.filmstrip, false);
  assert.equal(defaults.scenario, null);

  const parsed = parseBigBangArgs([
    "--real",
    "--filmstrip",
    "--scenario",
    "options-full-matrix",
    "--viewport",
    "narrow-860",
    "--steps",
    "30",
    "--pace-ms",
    "500",
    "--replay",
    ".verify-proofs/bigbang/ux-matrix-1/options-full-matrix/report.json",
  ]);
  assert.equal(parsed.real, true);
  assert.equal(parsed.filmstrip, true);
  assert.equal(parsed.single, true);
  assert.equal(parsed.scenario, "options-full-matrix");
  assert.equal(parsed.viewport, "narrow-860");
  assert.equal(parsed.steps, 30);
  assert.equal(parsed.paceMs, 500);
  assert.match(parsed.replay ?? "", /report\.json$/u);
});

test("VIEWPORT_PRESETS and SCENARIO_NAMES define 6 DuoFlow scenarios and expected viewports", () => {
  assert.equal(SCENARIO_NAMES.length, 6);
  assert.deepEqual(resolveViewport("sidepanel-320"), VIEWPORT_PRESETS["sidepanel-320"]);
  assert.deepEqual(resolveViewport({ width: 500, height: 700 }), {
    width: 500,
    height: 700,
    deviceScaleFactor: 2,
  });
});

test("computeContrastRatio computes accurate WCAG 2.1 contrast ratios", () => {
  assert.equal(computeContrastRatio([0, 0, 0], [255, 255, 255]), 21);
  assert.equal(computeContrastRatio([255, 255, 255], [255, 255, 255]), 1);
  assert.ok(computeContrastRatio([24, 24, 27], [255, 255, 255]) > 15);
});

test("startFixtureServer serves fixture pages and OpenAI-compatible mock completions", async () => {
  const srv = await startFixtureServer();
  try {
    const articleRes = await fetch(`${srv.baseUrl}/article`);
    assert.equal(articleRes.status, 200);
    const articleHtml = await articleRes.text();
    assert.match(articleHtml, /DuoFlow BigBang Fixture Article/u);

    const chatRes = await fetch(`${srv.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "duoflow-mock-model",
        messages: [{ role: "user", content: "ping" }],
      }),
    });
    assert.equal(chatRes.status, 200);
    const payload = await chatRes.json();
    assert.match(payload.choices[0].message.content, /Mock DuoFlow reply/u);
    assert.equal(srv.serverErrors.length, 0);
  } finally {
    await srv.close();
  }
});

test("ux-bigbang and func-bigbang SKILL.md files exist with valid frontmatter", () => {
  for (const name of ["ux-bigbang", "func-bigbang"]) {
    const skillPath = resolve(REPO_ROOT, ".agents/skills", name, "SKILL.md");
    assert.equal(existsSync(skillPath), true, `missing ${skillPath}`);
    const content = readFileSync(skillPath, "utf8");
    assert.match(content, new RegExp(`^---\\nname: ${name}\\ndescription: `, "u"));
    assert.match(content, /scripts\/lib\/bigbang-probe\.mjs/u);
  }
});
