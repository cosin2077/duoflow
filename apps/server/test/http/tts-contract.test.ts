import assert from "node:assert/strict";
import test from "node:test";
import { TtsBodySchema } from "../../src/http/contracts.js";

test("TTS accepts regional Neural voice names", () => {
  for (const voice of [
    "zh-CN-XiaoxiaoNeural",
    "zh-CN-liaoning-XiaobeiNeural",
    "zh-CN-shaanxi-XiaoniNeural",
    "zh-HK-WanLungNeural",
    "en-US-AriaNeural",
  ])
    assert.equal(TtsBodySchema.parse({ text: "hello", voice }).voice, voice);
});

test("TTS rejects malformed or injectable voice names", () => {
  for (const voice of [
    "zh-CN--XiaobeiNeural",
    "zh-CN-liaoning-",
    "zh-CN-liaoning-Xiaobei",
    "zh-CN-liaoning-XiaobeiNeural\"/><audio src='x'/>クリ",
    "zh-CN-liaoning-XiaobeiNeural/../../x",
    "x".repeat(1024),
  ])
    assert.equal(TtsBodySchema.safeParse({ text: "hello", voice }).success, false, voice);
});
