import { expect, test } from "./fixtures/extension";

test("restarts the enabled User Scripts Worker repeatedly through the actual message handshake", async ({
  extension,
}) => {
  test.setTimeout(90_000);
  await extension.enableUserScripts();
  for (let restart = 0; restart < 10; restart++) {
    await extension.reload();
    expect(await extension.rpc("run.list", {})).toEqual([]);
  }
});
