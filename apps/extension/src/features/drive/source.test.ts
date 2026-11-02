import { describe, expect, it, vi } from "vitest";
import { chromeDriveSource } from "./source";

const call = vi.hoisted(() => vi.fn());
vi.mock("../../platform/messaging/client", () => ({ createChromeRpcClient: () => ({ call }) }));

describe("Drive archive restore source", () => {
  it("preserves skipped fields across the RPC response parser", async () => {
    call.mockResolvedValue({ restored: true, skipped: ["globalToolsRaw", "apiBase"] });
    await expect(chromeDriveSource.archiveRestore?.("snapshot_test")).resolves.toEqual({
      restored: true,
      skipped: ["globalToolsRaw", "apiBase"],
    });
    expect(call).toHaveBeenCalledWith("drive.archive.restore", { id: "snapshot_test" });
  });
});
