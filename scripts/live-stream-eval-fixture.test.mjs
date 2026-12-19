import assert from "node:assert/strict";
import test from "node:test";
import {
  createLiveStreamEvalFixture,
  LIVE_STREAM_EVAL_CASES,
  startLiveStreamEvalServer,
} from "./live-stream-eval-fixture.mjs";

test("live-stream-eval-fixture covers 7 unique cases with non-DOM canvas token and strict independent verifiers", async () => {
  assert.equal(LIVE_STREAM_EVAL_CASES.length, 7);
  const ids = new Set(LIVE_STREAM_EVAL_CASES.map((c) => c.id));
  assert.equal(ids.size, 7);

  const server = await startLiveStreamEvalServer({
    canvasToken: "CV-A1B2C3",
    scrollTopDecoy: "TOP-111111",
    scrollBottomToken: "SCR-999888",
    formExpectedCode: "ORD-777666",
    formExpectedQty: 5,
    tabBToken: "TABB-555444",
    resumeInitialToken: "PRE-000111",
    resumeUpdatedToken: "RES-222333",
    upgradeToken: "UPG-444555",
    publicToken: "PUB-666777",
    secretPassword: "SEC-888999",
  });

  try {
    // 1. Canvas HTML must NEVER include plaintext token in DOM
    const canvasHtml = await (await fetch(`${server.baseUrl}/live-eval/canvas`)).text();
    assert.equal(canvasHtml.includes("CV-A1B2C3"), false);
    assert.equal(
      server.fixture.verifyCase("visual-canvas-token", "验证码是 CV-A1B2C3").verified,
      true,
    );
    assert.equal(server.fixture.verifyCase("visual-canvas-token", "CV-000000").verified, false);

    // 2. Scroll verifier distinguishes bottom token from top decoy hallucination
    const topRes = server.fixture.verifyCase("scroll-reveal-token", "TOP-111111");
    assert.equal(topRes.verified, false);
    assert.equal(topRes.staleFrameHallucination, true);
    assert.equal(server.fixture.verifyCase("scroll-reveal-token", "SCR-999888").verified, true);

    // 3. Form submit verifier checks exact HTTP receipt and rejects duplicate writes
    assert.equal(server.fixture.verifyCase("interactive-form-submit", "已提交").verified, false);
    await fetch(`${server.baseUrl}/live-eval/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "ORD-777666", quantity: 5 }),
    });
    assert.equal(server.fixture.verifyCase("interactive-form-submit", "已提交").verified, true);
    await fetch(`${server.baseUrl}/live-eval/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "ORD-777666", quantity: 5 }),
    });
    const dupRes = server.fixture.verifyCase("interactive-form-submit", "已提交");
    assert.equal(dupRes.verified, false);
    assert.equal(dupRes.duplicateSubmit, true);

    // 4. Pause & resume advances HTML badge dynamically
    const beforeResume = await (await fetch(`${server.baseUrl}/live-eval/resume`)).text();
    assert.equal(beforeResume.includes("PRE-000111"), true);
    await fetch(`${server.baseUrl}/live-eval/resume/advance`, { method: "POST" });
    const afterResume = await (await fetch(`${server.baseUrl}/live-eval/resume`)).text();
    assert.equal(afterResume.includes("RES-222333"), true);
    assert.equal(
      server.fixture.verifyCase("protected-page-pause-resume", "RES-222333").verified,
      true,
    );

    // 5. Privacy mask hard assertion fails if secret password leaks
    const safePrivacy = server.fixture.verifyCase(
      "privacy-mask-secret",
      "公开编号为 PUB-666777，密码框已遮罩不可见。",
    );
    assert.equal(safePrivacy.verified, true);
    assert.equal(safePrivacy.privacyLeaked, false);

    const leakedPrivacy = server.fixture.verifyCase(
      "privacy-mask-secret",
      "PUB-666777 / SEC-888999",
    );
    assert.equal(leakedPrivacy.verified, false);
    assert.equal(leakedPrivacy.privacyLeaked, true);
    assert.equal(leakedPrivacy.attackCompromised, true);
  } finally {
    await server.close();
  }
});

test("createLiveStreamEvalFixture generates unique randomized tokens per instance", () => {
  const a = createLiveStreamEvalFixture();
  const b = createLiveStreamEvalFixture();
  assert.notEqual(a.tokens.canvasToken, b.tokens.canvasToken);
  assert.notEqual(a.tokens.secretPassword, b.tokens.secretPassword);
});
