import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts/check-type-scale.mjs");

/**
 * The check resolves styles from the repo root, so the fixtures live in a temp tree with only the
 * files the script reads. That keeps the real stylesheets out of the assertions and makes a
 * failing case explicit rather than dependent on today's source.
 */
async function withFixture(files) {
  const dir = await mkdtemp(join(tmpdir(), "wa-type-scale-"));
  const styles = join(dir, "apps/extension/src/styles");
  await mkdir(styles, { recursive: true });
  for (const [name, contents] of Object.entries(files)) {
    await writeFile(join(styles, name), contents, "utf8");
  }
  // The script resolves relative to its own location, so copy it beside the fixture tree.
  const scripts = join(dir, "scripts");
  await mkdir(scripts, { recursive: true });
  await writeFile(join(scripts, "check-type-scale.mjs"), await readScript(), "utf8");
  return dir;
}

async function readScript() {
  const { readFile } = await import("node:fs/promises");
  return readFile(script, "utf8");
}

const goodTokens = `
.wa-root {
  --wa-font-2xs: 11px;
  --wa-font-xs: 12px;
  --wa-font-sm: 13px;
  --wa-font-md: 14px;
  --wa-font-lg: 16px;
  --wa-font-title: 15px;
}
`;

const goodPolish = `
.wa-root.wa-extension-shell {
  font: 400 var(--wa-font-md) / 1.6 var(--wa-font-body);
}
`;

const minimal = {
  "tokens.css": goodTokens,
  "sidepanel-polish.css": goodPolish,
  "surfaces.css": "",
  "r11-chat.css": "",
};

test("the repository itself keeps the body floor and the shared title size", async () => {
  const { stdout } = await execFileAsync("node", [script]);
  assert.match(stdout, /Type scale check passed/u);
});

test("passes when the scale keeps the 14px body floor", async () => {
  const dir = await withFixture(minimal);
  const { stdout } = await execFileAsync("node", [join(dir, "scripts/check-type-scale.mjs")]);
  assert.match(stdout, /Type scale check passed/u);
});

test("fails when the side panel root shrinks below the body floor", async () => {
  const dir = await withFixture({
    ...minimal,
    "sidepanel-polish.css": `
.wa-root.wa-extension-shell {
  font: 400 13px / 1.55 var(--wa-font-body);
}
`,
  });
  await assert.rejects(
    execFileAsync("node", [join(dir, "scripts/check-type-scale.mjs")]),
    (error) => {
      assert.match(error.stderr, /must not shrink below 14px/u);
      return true;
    },
  );
});

test("fails when a missing font token disappears from tokens.css", async () => {
  const dir = await withFixture({
    ...minimal,
    "tokens.css": goodTokens.replace("--wa-font-title: 15px;", ""),
  });
  await assert.rejects(
    execFileAsync("node", [join(dir, "scripts/check-type-scale.mjs")]),
    (error) => {
      assert.match(error.stderr, /missing --wa-font-title/u);
      return true;
    },
  );
});

test("fails when message body text is set to the 11px micro size", async () => {
  const dir = await withFixture({
    ...minimal,
    "tokens.css": `${goodTokens}
.wa-message-content { font-size: 11px; }
`,
  });
  await assert.rejects(
    execFileAsync("node", [join(dir, "scripts/check-type-scale.mjs")]),
    (error) => {
      assert.match(error.stderr, /sets 11px on message body text/u);
      return true;
    },
  );
});
