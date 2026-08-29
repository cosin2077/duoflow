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
});
