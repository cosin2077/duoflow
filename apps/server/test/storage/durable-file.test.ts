import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { type DurableFileOperations, durableWriteFile } from "../../src/storage/durable-file.js";

test("durableWriteFile 在 rename 前刷盘文件，并在 rename 后刷盘父目录", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-durable-order-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = path.join(root, "state.json");
  const operations: string[] = [];
  const realOpen = fs.promises.open.bind(fs.promises);
  const files: DurableFileOperations = {
    mkdir: fs.promises.mkdir.bind(fs.promises),
    rename: async (from, to) => {
      operations.push("rename");
      await fs.promises.rename(from, to);
    },
    rm: fs.promises.rm.bind(fs.promises),
    open: async (file, flags, mode) => {
      const handle = await realOpen(file, flags, mode);
      const directory = flags === "r";
      return {
        async writeFile(content) {
          operations.push("write");
          await handle.writeFile(content, "utf8");
        },
        async sync() {
          operations.push(directory ? "directory-sync" : "file-sync");
          await handle.sync();
        },
        close: () => handle.close(),
      };
    },
  };

  await durableWriteFile(target, "new", { files, randomSuffix: () => "fixed" });
  assert.deepEqual(operations, ["write", "file-sync", "rename", "directory-sync"]);
  assert.equal(await readFile(target, "utf8"), "new");
});

for (const failure of ["write", "file-sync", "rename"] as const) {
  test(`durableWriteFile 的 ${failure} 失败时保留旧目标并清理临时文件`, async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), `wa-durable-${failure}-`));
    t.after(() => rm(root, { recursive: true, force: true }));
    const target = path.join(root, "state.json");
    await writeFile(target, "old", "utf8");
    const realOpen = fs.promises.open.bind(fs.promises);
    const files: DurableFileOperations = {
      mkdir: fs.promises.mkdir.bind(fs.promises),
      rm: fs.promises.rm.bind(fs.promises),
      rename: async (from, to) => {
        if (failure === "rename") throw new Error("injected rename failure");
        await fs.promises.rename(from, to);
      },
      open: async (file, flags, mode) => {
        const handle = await realOpen(file, flags, mode);
        return {
          async writeFile(content) {
            if (failure === "write") throw new Error("injected write failure");
            await handle.writeFile(content, "utf8");
          },
          async sync() {
            if (failure === "file-sync" && flags !== "r") throw new Error("injected sync failure");
            await handle.sync();
          },
          close: () => handle.close(),
        };
      },
    };

    await assert.rejects(
      durableWriteFile(target, "new", { files, randomSuffix: () => "fixed" }),
      /injected/,
    );
    assert.equal(await readFile(target, "utf8"), "old");
    assert.deepEqual(await readdir(root), ["state.json"]);
  });
}
