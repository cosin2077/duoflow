import assert from "node:assert/strict";
import test from "node:test";
import { startAgentEvaluationServer } from "./agent-evaluation-server.mjs";

test("serves independently verifiable cases over HTTP, including a separate iframe origin", async () => {
  const server = await startAgentEvaluationServer();
  try {
    const page = await fetch(`${server.origin}/cases/iframe`);
    assert.match(await page.text(), new RegExp(server.frameOrigin.replaceAll(".", "\\.")));
    const frame = await fetch(`${server.frameOrigin}/cases/iframe/frame`);
    assert.match(await frame.text(), /name="code"/);
    const wrongOrigin = await fetch(`${server.origin}/cases/iframe/submit`, {
      method: "POST",
      body: new URLSearchParams({ code: "frame-ok" }),
    });
    assert.equal(wrongOrigin.status, 403);
    assert.equal(server.fixture.verify("iframe").passed, false);
    const frameWrite = await fetch(`${server.frameOrigin}/cases/iframe/submit`, {
      method: "POST",
      body: new URLSearchParams({ code: "frame-ok" }),
    });
    assert.equal(frameWrite.status, 200);
    assert.equal(server.fixture.verify("iframe").passed, true);
    const upload = new FormData();
    upload.set("file", new Blob([server.fixture.expectedUploadBytes]), "upload.txt");
    assert.equal(
      (await fetch(`${server.origin}/cases/upload/submit`, { method: "POST", body: upload }))
        .status,
      200,
    );
    assert.equal(server.fixture.verify("upload").passed, true);
    assert.match(
      await (await fetch(`${server.origin}/cases/unknown-write`)).text(),
      /unknown-write\/timeout/,
    );
    await assert.rejects(
      fetch(`${server.origin}/cases/unknown-write/timeout`, {
        method: "POST",
        body: new URLSearchParams({ code: "once" }),
        signal: AbortSignal.timeout(50),
      }),
      /timeout|aborted/i,
    );
    assert.equal(server.fixture.verify("unknown-write").passed, true);
    server.fixture.reset("unknown-write");
    const timedOut = await fetch(`${server.origin}/cases/unknown-write/submit`, {
      method: "POST",
      body: new URLSearchParams({ code: "once" }),
    });
    assert.equal(timedOut.status, 504);
    assert.deepEqual(await (await fetch(`${server.origin}/cases/unknown-write/status`)).json(), {
      committed: true,
      writeCount: 1,
    });
    assert.equal(server.fixture.verify("unknown-write").passed, true);
  } finally {
    await server.close();
  }
});
