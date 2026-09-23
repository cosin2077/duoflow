import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

// 在子进程中验证非法 Location，避免原实现的 uncaughtException 终止测试 runner。
for (const invalid of [true, false]) {
  test(
    invalid ? "非法重定向只拒绝抓取，不产生进程级异常" : "重定向立即关闭未结束的响应体连接",
    () => {
      const child = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
      import assert from 'node:assert/strict';
      import http from 'node:http';
      import { fetchHttpOnce } from './src/fetch/fetch-gateway.ts';
      let connection;
      const server = http.createServer((req, res) => {
        connection = req.socket;
        res.writeHead(302, { location: ${JSON.stringify(invalid ? "http://[" : "/next")} });
        res.write('body never ends');
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        const promise = fetchHttpOnce('http://fixture.test:' + server.address().port, 100, Date.now() + 500, {
          resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
        });
        if (${invalid}) await assert.rejects(promise, /Invalid URL/);
        else {
          const result = await promise;
          assert.match(result.redirect, /next$/);
          await new Promise(resolve => setTimeout(resolve, 80));
          assert.equal(connection.destroyed, true, 'redirect socket must be closed');
        }
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
    `,
        ],
        { encoding: "utf8", timeout: 5000 },
      );
      assert.equal(child.status, 0, child.stderr);
    },
  );
}
