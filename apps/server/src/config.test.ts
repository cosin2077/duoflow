import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { parseAuthUsers, resolveServerConfig } from "./config";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("Server configuration", () => {
  it("parses comma and newline separated users and rejects duplicate credentials", () => {
    expect(parseAuthUsers("alice|p1|t1,\nbob|p2|t2")).toEqual([
      { username: "alice", password: "p1", token: "t1" },
      { username: "bob", password: "p2", token: "t2" },
    ]);
    expect(() => parseAuthUsers("alice|p1|same\nbob|p2|same")).toThrow("重复 Token");
  });

  it("loads wa_auth_users.env and fails fast when no authentication is configured", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "web-assist-server-config-"));
    temporaryDirectories.push(root);
    await writeFile(path.join(root, "wa_auth_users.env"), "alice|password|token\n", "utf8");

    await expect(resolveServerConfig({ ROOT: root })).resolves.toMatchObject({
      host: "127.0.0.1",
      port: 8787,
      root,
      authFile: path.join(root, "wa_auth_users.env"),
      authUsers: [{ username: "alice", password: "password", token: "token" }],
    });
    await rm(path.join(root, "wa_auth_users.env"));
    await expect(resolveServerConfig({ ROOT: root })).rejects.toThrow("必须配置 Server 鉴权");
  });

  it("loads the current WA_AUTH_FILE contract", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "web-assist-server-config-"));
    temporaryDirectories.push(root);
    const authFile = path.join(root, "operators.env");
    await writeFile(authFile, "operator|password|token\n", "utf8");

    await expect(
      resolveServerConfig({ ROOT: root, WA_AUTH_FILE: authFile }),
    ).resolves.toMatchObject({
      authFile,
      authUsers: [{ username: "operator", password: "password", token: "token" }],
    });
  });

  it("fails closed when an explicit authentication file is empty or missing", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "web-assist-server-config-"));
    temporaryDirectories.push(root);
    const authFile = path.join(root, "operators.env");
    await writeFile(authFile, "# no users\n", "utf8");

    await expect(
      resolveServerConfig({
        ROOT: root,
        WA_AUTH_FILE: authFile,
        WA_AUTH_USERS: "fallback|password|must-not-fallback",
      }),
    ).rejects.toThrow("鉴权文件必须包含至少一个用户");
    await rm(authFile);
    await expect(resolveServerConfig({ ROOT: root, WA_AUTH_FILE: authFile })).rejects.toThrow(
      "鉴权文件不存在",
    );
  });
});
