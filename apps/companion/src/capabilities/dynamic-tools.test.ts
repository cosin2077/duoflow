import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { DynamicToolCapability } from "./dynamic-tools.js";

describe("DynamicToolCapability", () => {
  it("builds companion-owned definitions and invokes only configured executables", async () => {
    const run = vi.fn(async () => ({ stdout: '{"files":3}', stderr: "" }));
    const capability = DynamicToolCapability.fromConfiguration(
      [
        {
          name: "workspace_summary",
          description: "汇总工作区",
          parameters: {
            type: "object",
            properties: { depth: { type: "integer" } },
            required: ["depth"],
          },
          executable: "/usr/local/bin/workspace-summary",
          arguments: ["--json"],
          timeoutMs: 12_000,
          effect: "read",
          risk: "medium",
          replay: "safe",
        },
      ],
      run,
    );

    expect(capability.list()).toEqual([
      expect.objectContaining({
        name: "workspace_summary",
        capability: {
          scope: "local",
          effect: "read",
          risk: "medium",
          executor: "companion",
          replay: "safe",
          permissions: ["nativeMessaging"],
        },
      }),
    ]);
    await expect(
      capability.call({ name: "workspace_summary", arguments: { depth: 2 } }),
    ).resolves.toEqual({ observation: '{"files":3}' });
    expect(run).toHaveBeenCalledWith(
      "/usr/local/bin/workspace-summary",
      ["--json"],
      '{"depth":2}',
      12_000,
      undefined,
    );
  });

  it("rejects duplicate tools and relative executables", () => {
    const tool = {
      name: "unsafe_tool",
      description: "invalid",
      parameters: { type: "object", properties: {} },
      executable: "bin/tool",
      arguments: [],
      effect: "external-write" as const,
      risk: "critical" as const,
      replay: "never" as const,
    };
    expect(() => DynamicToolCapability.fromConfiguration([tool], vi.fn())).toThrow();
    expect(() =>
      DynamicToolCapability.fromConfiguration(
        [
          { ...tool, executable: "/bin/tool" },
          { ...tool, executable: "/bin/other" },
        ],
        vi.fn(),
      ),
    ).toThrow();
  });

  it("surfaces stderr diagnostics instead of reporting an empty success", async () => {
    const run = vi.fn(async () => ({ stdout: "", stderr: "warning: no workspace found" }));
    const capability = DynamicToolCapability.fromConfiguration(
      [
        {
          name: "workspace_summary",
          description: "汇总工作区",
          parameters: { type: "object", properties: {} },
          executable: "/usr/local/bin/workspace-summary",
          arguments: [],
          effect: "read",
          risk: "medium",
          replay: "safe",
        },
      ],
      run,
    );

    const result = await capability.call({ name: "workspace_summary", arguments: {} });
    expect(JSON.parse(result.observation)).toEqual({
      stdout: "",
      stderr: "warning: no workspace found",
    });
  });

  it("reports a broken configuration file as INVALID_CONFIGURATION", async () => {
    const directory = await mkdtemp(join(tmpdir(), "web-assist-tools-"));
    const target = join(directory, "tools.json");
    await writeFile(target, "{ not json");
    try {
      await expect(DynamicToolCapability.fromFile(target)).rejects.toMatchObject({
        code: "INVALID_CONFIGURATION",
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
