import assert from "node:assert/strict";
import test from "node:test";
import { isPublicIp, resolvePublicAddresses } from "../../src/fetch/fetch-gateway.js";

test("拒绝特殊用途地址并保留普通公网地址", async () => {
  for (const address of [
    "127.0.0.1",
    "192.168.1.1",
    "192.88.99.1",
    "100::1",
    "2001:db8::1",
    "fc00::1",
  ]) {
    assert.equal(isPublicIp(address), false, address);
  }
  for (const address of ["8.8.8.8", "2606:4700:4700::1111", "2001:3::1"]) {
    assert.equal(isPublicIp(address), true, address);
  }
  await assert.rejects(resolvePublicAddresses("localhost"), /禁止访问/);
});
