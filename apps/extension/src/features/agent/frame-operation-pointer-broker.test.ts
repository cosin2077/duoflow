import { describe, expect, it, vi } from "vitest";
import {
  createFrameOperationPointerBroker,
  FRAME_OPERATION_POINTER_ACTION,
  FRAME_OPERATION_POINTER_REGISTER,
} from "./frame-operation-pointer-broker";

describe("frame operation pointer broker", () => {
  it("issues a private frame token and only relays authenticated actions from the registered document", async () => {
    const sendToFrame = vi.fn(async () => undefined);
    const broker = createFrameOperationPointerBroker({
      extensionId: "extension-id",
      getFrame: async () => ({
        documentId: "child-doc",
        parentFrameId: 0,
        url: "https://site.test/child",
      }),
      sendToFrame,
      randomToken: () => "123e4567-e89b-42d3-a456-426614174000",
    });
    const sender = {
      id: "extension-id",
      tab: { id: 7 },
      frameId: 4,
      documentId: "child-doc",
      url: "https://site.test/child",
    };
    const token = await broker({ type: FRAME_OPERATION_POINTER_REGISTER }, sender);
    expect(token).toBe("123e4567-e89b-42d3-a456-426614174000");
    expect(sendToFrame).toHaveBeenCalledWith(
      7,
      0,
      expect.objectContaining({ type: "web-assist.operation-pointer.registered", token }),
    );
    const action = {
      type: FRAME_OPERATION_POINTER_ACTION,
      token,
      action: "点击",
      rect: { left: 1, top: 2, width: 30, height: 20 },
      viewportWidth: 800,
      viewportHeight: 600,
    };
    expect(await broker(action, { ...sender, id: "web-page" })).toBe(false);
    expect(await broker(action, { ...sender, documentId: "replacement-doc" })).toBe(false);
    expect(sendToFrame).toHaveBeenCalledTimes(1);
    expect(await broker(action, sender)).toBe(true);
    expect(sendToFrame).toHaveBeenLastCalledWith(
      7,
      0,
      expect.objectContaining({ type: "web-assist.operation-pointer.relay", frameId: 4 }),
    );
  });
});
