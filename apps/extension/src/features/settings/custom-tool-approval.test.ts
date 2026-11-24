import { PRODUCT_NAME } from "@web-assist/brand";
import { describe, expect, it } from "vitest";

import { buildCustomToolApproval, customToolApprovalSummary } from "./custom-tool-approval";

describe("custom tool configuration approval", () => {
  it("binds code, runtime and declared origins into the reviewed capability hash", async () => {
    const approval = await buildCustomToolApproval(
      JSON.stringify([
        {
          name: "fetch_docs",
          description: "读取文档",
          implementation: "async () => 'ok'",
          runtime: "privileged",
          connectOrigins: ["https://docs.example.com"],
        },
      ]),
      "site",
      "app.example.com",
    );

    expect(approval.capabilityHash).toMatch(/^[0-9a-f]{64}$/);
    expect(approval.manifest).toMatchObject({
      scope: "site",
      host: "app.example.com",
      tools: [
        {
          name: "fetch_docs",
          runtime: "privileged",
          connectOrigins: ["https://docs.example.com"],
          implementationSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        },
      ],
    });
    expect(customToolApprovalSummary(approval)).toContain(`内容标识：${approval.capabilityHash}`);
    expect(customToolApprovalSummary(approval)).toContain(`${PRODUCT_NAME} 扩展权限（fetch_docs）`);
    expect(customToolApprovalSummary(approval)).toContain("https://docs.example.com");
  });

  it("changes the capability hash whenever executable code changes", async () => {
    const first = await buildCustomToolApproval(
      '[{"name":"tool_a","description":"A","implementation":"async () => 1"}]',
      "global",
      "*",
    );
    const second = await buildCustomToolApproval(
      '[{"name":"tool_a","description":"A","implementation":"async () => 2"}]',
      "global",
      "*",
    );

    expect(second.capabilityHash).not.toBe(first.capabilityHash);
  });
});
