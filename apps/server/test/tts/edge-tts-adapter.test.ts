import assert from "node:assert/strict";
import test from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import { EdgeTtsAdapter } from "../../src/tts/edge-tts-adapter.js";

for (const end of ["complete", "normal-close", "abrupt-close"] as const) {
  test(`TTS 音频必须收到 turn.end 才成功：${end}`, async (t) => {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => server.once("listening", resolve));
    t.after(async () => {
      for (const client of server.clients) client.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    server.on("connection", (socket) => {
      socket.send(Buffer.concat([Buffer.from([0, 0]), Buffer.from("AUDIO")]));
      if (end === "complete") socket.send("Path:turn.end\r\n\r\n");
      else if (end === "normal-close") socket.close();
      else socket.terminate();
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const adapter = new EdgeTtsAdapter(() => new WebSocket(`ws://127.0.0.1:${address.port}`));
    const audio = adapter.synthesize("fixture");
    if (end === "complete") assert.equal((await audio).toString(), "AUDIO");
    else await assert.rejects(audio, /未完成|中断/);
  });
}
