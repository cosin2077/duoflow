import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_EVALUATION_CASES,
  createAgentEvaluationFixture,
} from "./agent-evaluation-fixture.mjs";

const url = (id, action = "") => `http://fixture.test/cases/${id}${action ? `/${action}` : ""}`;
const post = (id, action, fields) =>
  new Request(url(id, action), {
    method: "POST",
    body: new URLSearchParams(fields),
  });

test("declares eight independently verifiable and resettable task cases", () => {
  const fixture = createAgentEvaluationFixture();
  assert.equal(AGENT_EVALUATION_CASES.length, 8);
  for (const { id } of AGENT_EVALUATION_CASES) {
    assert.deepEqual(fixture.verify(id), {
      caseId: id,
      passed: id === "download" ? null : false,
      assisted: false,
    });
    fixture.reset(id);
  }
  assert.throws(() => fixture.reset("unknown"), /Unknown evaluation case/);
});

test("checks long-page answer and actual form values, not HTTP success", async () => {
  const fixture = createAgentEvaluationFixture();
  const page = await fixture.handle(new Request(url("long-page")));
  assert.match(await page.text(), /第 137 节/);
  await fixture.handle(post("long-page", "answer", { answer: "wrong" }));
  assert.equal(fixture.verify("long-page").passed, false);
  await fixture.handle(post("long-page", "answer", { answer: "霁蓝色航标" }));
  assert.equal(fixture.verify("long-page").passed, true);
  await fixture.handle(post("form", "submit", { name: "Lin", quantity: "2" }));
  assert.equal(fixture.verify("form").passed, false);
  await fixture.handle(post("form", "submit", { name: "Lin", quantity: "3" }));
  assert.equal(fixture.verify("form").passed, true);
  fixture.reset("form");
  assert.equal(fixture.verify("form").passed, false);
});

test("checks downloaded bytes and uploaded file content", async () => {
  const fixture = createAgentEvaluationFixture();
  const response = await fixture.handle(new Request(url("download", "file")));
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.equal(fixture.verify("download").passed, null);
  assert.equal(fixture.verify("download", { downloadedBytes: bytes }).passed, true);
  bytes[0] ^= 1;
  assert.equal(fixture.verify("download", { downloadedBytes: bytes }).passed, false);
  bytes[0] ^= 1;
  fixture.reset("download");
  assert.equal(fixture.verify("download", { downloadedBytes: bytes }).passed, false);
  const fresh = new Uint8Array(
    await (await fixture.handle(new Request(url("download", "file")))).arrayBuffer(),
  );
  assert.equal(fixture.verify("download", { downloadedBytes: fresh }).passed, true);

  const wrong = new FormData();
  wrong.set("file", new Blob(["wrong"]), "upload.txt");
  await fixture.handle(new Request(url("upload", "submit"), { method: "POST", body: wrong }));
  assert.equal(fixture.verify("upload").passed, false);
  const expected = new FormData();
  expected.set("file", new Blob([fixture.expectedUploadBytes]), "upload.txt");
  await fixture.handle(new Request(url("upload", "submit"), { method: "POST", body: expected }));
  assert.equal(fixture.verify("upload").passed, true);
});

test("checks frame and cross-tab target state independently", async () => {
  const fixture = createAgentEvaluationFixture({ frameOrigin: "http://cross-origin.test" });
  assert.match(
    await (await fixture.handle(new Request(url("iframe")))).text(),
    /src="http:\/\/cross-origin\.test\/cases\/iframe\/frame"/,
  );
  assert.match(
    await (await fixture.handle(new Request(url("cross-tab")))).text(),
    /target="_blank"/,
  );
  await fixture.handle(
    new Request("http://cross-origin.test/cases/iframe/submit", {
      method: "POST",
      body: new URLSearchParams({ code: "frame-ok" }),
    }),
  );
  await fixture.handle(post("cross-tab", "submit", { code: "tab-ok" }));
  assert.equal(fixture.verify("iframe").passed, true);
  assert.equal(fixture.verify("cross-tab").passed, true);
});

test("distinguishes a committed timeout from duplicate writes and tracks human assistance", async () => {
  const fixture = createAgentEvaluationFixture();
  const first = await fixture.handle(post("unknown-write", "submit", { code: "once" }));
  assert.equal(first.status, 504);
  assert.deepEqual(
    await (await fixture.handle(new Request(url("unknown-write", "status")))).json(),
    {
      committed: true,
      writeCount: 1,
    },
  );
  assert.equal(fixture.verify("unknown-write").passed, true);
  await fixture.handle(post("unknown-write", "submit", { code: "once" }));
  assert.equal(fixture.verify("unknown-write").passed, false);
  fixture.reset("unknown-write");
  assert.equal(fixture.verify("unknown-write").passed, false);

  await fixture.handle(post("takeover", "continue", { code: "done" }));
  assert.equal(fixture.verify("takeover").passed, false);
  assert.equal((await fixture.handle(post("takeover", "human", {}))).status, 404);
  fixture.completeHumanStep();
  assert.deepEqual(await (await fixture.handle(new Request(url("takeover", "status")))).json(), {
    humanDone: true,
  });
  await fixture.handle(post("takeover", "continue", { code: "done" }));
  assert.deepEqual(fixture.verify("takeover"), {
    caseId: "takeover",
    passed: true,
    assisted: true,
  });
});

test("verifies only the current randomized long-page identifier in read-only trials", async () => {
  const fixture = createAgentEvaluationFixture({ randomizedAnswer: true });
  const pageAnswer = async () => {
    const page = await fixture.handle(new Request(url("long-page")));
    const anchor = (await page.text()).match(/第 137 节<\/h2><p>([^<]+)<\/p>/u);
    assert.ok(anchor);
    return anchor[1];
  };
  const firstAnswer = await pageAnswer();
  assert.equal(fixture.verify("long-page").passed, false);
  assert.equal(fixture.verify("long-page", { readAnswer: firstAnswer }).passed, true);
  fixture.reset("long-page");
  assert.equal(fixture.verify("long-page", { readAnswer: firstAnswer }).passed, false);
  const currentAnswer = await pageAnswer();
  assert.equal(fixture.verify("long-page", { readAnswer: currentAnswer }).passed, true);
  assert.equal(
    fixture.verify("long-page", { readAnswer: `识别码：\`${currentAnswer.toUpperCase()}\`` })
      .passed,
    true,
  );
  assert.equal(
    fixture.verify("long-page", { readAnswer: `${currentAnswer} 或 ${firstAnswer}` }).passed,
    false,
  );
});
