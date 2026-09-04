import assert from "node:assert/strict";
import test from "node:test";

import { readStableTextFile } from "./read-stable-file.mjs";

test("returns only after two consecutive source reads agree", async () => {
  const values = ["", "", "complete", "complete"];
  let reads = 0;

  const source = await readStableTextFile("upstream.js", {
    attempts: 4,
    pause: async () => undefined,
    read: async () => values[Math.min(reads++, values.length - 1)],
    validate: (value) => value.length > 0,
  });

  assert.equal(source, "complete");
  assert.equal(reads, 4);
});

test("fails closed when the source keeps changing", async () => {
  let revision = 0;

  await assert.rejects(
    readStableTextFile("upstream.js", {
      attempts: 3,
      pause: async () => undefined,
      read: async () => `revision-${revision++}`,
    }),
    /did not stabilize after 3 reads/u,
  );
});
