import assert from "node:assert/strict";
import test from "node:test";
import { FetchGateway } from "../../src/fetch/fetch-gateway.js";

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

test("fetchBatch 按输入 URL 顺序返回，即使请求按倒序完成", async () => {
  const first = "https://first.test";
  const second = "https://second.test";
  const third = "https://third.test";
  const fourth = "https://fourth.test";
  const urls = [first, second, third, fourth];
  const completed: string[] = [];
  const gateway = new FetchGateway();

  gateway.fetchOne = async (url) => {
    const value = String(url);
    const index = urls.indexOf(value);
    await wait((urls.length - index) * 10);
    completed.push(value);
    return { ok: true, status: 200, contentType: "text/plain", truncated: false, content: value };
  };

  const batch = await gateway.fetchBatch(urls);

  assert.deepEqual(completed, [fourth, third, second, first]);
  assert.deepEqual(
    batch.results.map((result) => result.url),
    urls,
  );
  assert.deepEqual(
    batch.results.map((result) => (result.ok ? result.content : result.error)),
    urls,
  );
});

test("fetchBatch 保留混合成功与失败项，并按输入 URL 顺序返回", async () => {
  const first = "https://first.test";
  const second = "https://second.test";
  const third = "https://third.test";
  const fourth = "https://fourth.test";
  const urls = [first, second, third, fourth];
  const gateway = new FetchGateway();

  gateway.fetchOne = async (url) => {
    const value = String(url);
    await wait((urls.length - urls.indexOf(value)) * 10);
    if (value === second || value === fourth) return { ok: false, error: `抓取失败: ${value}` };
    return { ok: true, status: 200, contentType: "text/plain", truncated: false, content: value };
  };

  const batch = await gateway.fetchBatch(urls);

  assert.equal(batch.count, urls.length);
  assert.deepEqual(batch.results, [
    {
      url: first,
      ok: true,
      status: 200,
      contentType: "text/plain",
      truncated: false,
      content: first,
    },
    { url: second, ok: false, error: `抓取失败: ${second}` },
    {
      url: third,
      ok: true,
      status: 200,
      contentType: "text/plain",
      truncated: false,
      content: third,
    },
    { url: fourth, ok: false, error: `抓取失败: ${fourth}` },
  ]);
});
