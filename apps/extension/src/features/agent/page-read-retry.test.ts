import { describe, expect, it, vi } from "vitest";
import { RpcClientError } from "../../platform/messaging/client";
import { retryTransientPageRead } from "./page-tools";

const rpcError = (code: "INTERNAL" | "STALE_TARGET") =>
  new RpcClientError({ code, message: "x", retryable: true } as never);

describe("retryTransientPageRead", () => {
  it("retries a transient page RPC failure once, silently", async () => {
    const run = vi.fn().mockRejectedValueOnce(rpcError("INTERNAL")).mockResolvedValue("ok");
    await expect(retryTransientPageRead(run, undefined, 1)).resolves.toBe("ok");
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not retry stale targets", async () => {
    const run = vi.fn().mockRejectedValue(rpcError("STALE_TARGET"));
    await expect(retryTransientPageRead(run, undefined, 1)).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
