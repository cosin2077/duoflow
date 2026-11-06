import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";
import { FetchGateway, type HttpFetchResult } from "../../src/fetch/fetch-gateway.js";

test("disconnecting /fetch aborts DNS and transport work and closes the response", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-fetch-client-abort-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig([], { WA_ROOT: root, WA_HOST: "127.0.0.1" }, { projectDir: root });
  let startedResolve!: () => void;
  let abortedResolve!: () => void;
  const started = new Promise<void>((resolve) => {
    startedResolve = resolve;
  });
  const aborted = new Promise<void>((resolve) => {
    abortedResolve = resolve;
  });
  const gateway = new FetchGateway(
    (_target, _cap, _deadline, options): Promise<HttpFetchResult> =>
      new Promise((_resolve, reject) => {
        const signal = options?.signal;
        if (!signal) throw new Error("request signal missing");
        startedResolve();
        signal.addEventListener(
          "abort",
          () => {
            abortedResolve();
            reject(signal.reason);
          },
          { once: true },
        );
        if (signal.aborted) {
          abortedResolve();
          reject(signal.reason);
        }
      }),
  );
  const app = await buildApp({ config, fetchGateway: gateway, logger: false });
  t.after(() => app.close());
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const parsed = new URL(address);
  const request = http.request({
    hostname: parsed.hostname,
    port: parsed.port,
    method: "POST",
    path: "/web-assist/api/fetch",
    headers: { "content-type": "application/json" },
  });
  request.on("error", () => undefined);
  request.end(JSON.stringify({ url: "https://fixture.example.test/slow" }));
  await started;
  request.destroy();
  await Promise.race([
    aborted,
    new Promise<never>((_resolve, reject) =>
      setTimeout(() => reject(new Error("route did not abort fetch")), 2_000),
    ),
  ]);
});
