import { describe, expect, it, vi } from "vitest";
import {
  createFrameOperationPointerBroker,
  FRAME_OPERATION_POINTER_ACTION,
  FRAME_OPERATION_POINTER_INDEX,
  FRAME_OPERATION_POINTER_REGISTER,
  FRAME_OPERATION_POINTER_RESOLVE,
} from "./frame-operation-pointer-broker";

describe("frame operation pointer broker", () => {
  it("issues a private frame token and only relays authenticated actions from the registered document", async () => {
    const sendToFrame = vi.fn(async () => undefined);
    const broker = createFrameOperationPointerBroker({
      extensionId: "extension-id",
      getFrame: async (_tabId, frameId) => ({
        documentId: frameId === 0 ? "parent-doc" : "child-doc",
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
      "parent-doc",
    );
    const action = {
      type: FRAME_OPERATION_POINTER_ACTION,
      token,
      action: "点击",
      rect: { left: 1, top: 2, width: 30, height: 20 },
      point: { x: 4, y: 7 },
      viewportWidth: 800,
      viewportHeight: 600,
    };
    expect(await broker(action, { ...sender, id: "web-page" })).toBe(false);
    expect(await broker(action, { ...sender, documentId: "replacement-doc" })).toBe(false);
    expect(await broker({ ...action, point: { x: Number.NaN, y: 7 } }, sender)).toBe(false);
    expect(await broker({ ...action, token: "123e4567-e89b-42d3-a456-426614174001" }, sender)).toBe(
      false,
    );
    expect(sendToFrame).toHaveBeenCalledTimes(1);
    expect(await broker(action, sender)).toBe(true);
    expect(sendToFrame).toHaveBeenLastCalledWith(
      7,
      0,
      expect.objectContaining({
        type: "web-assist.operation-pointer.relay",
        frameId: 4,
        point: { x: 4, y: 7 },
      }),
      "parent-doc",
    );
  });

  it("resolves only the registered direct child's exact document for its authenticated parent", async () => {
    const sendToFrame = vi.fn(async () => 1);
    const broker = createFrameOperationPointerBroker({
      extensionId: "extension-id",
      getFrame: async (_tab, frameId) => ({
        documentId: `doc-${frameId}`,
        parentFrameId: 0,
        url: "https://site.test/same",
      }),
      sendToFrame,
      randomToken: () => "123e4567-e89b-42d3-a456-426614174000",
    });
    const parent = {
      id: "extension-id",
      tab: { id: 7 },
      frameId: 0,
      documentId: "doc-0",
      url: "https://site.test/same",
    };
    const token = await broker(
      { type: FRAME_OPERATION_POINTER_REGISTER },
      { ...parent, frameId: 4, documentId: "doc-4" },
    );
    sendToFrame.mockClear();
    const resolve = {
      type: FRAME_OPERATION_POINTER_RESOLVE,
      frameId: 4,
      documentId: "doc-4",
      token,
    };
    expect(await broker({ ...resolve, documentId: "stale-doc" }, parent)).toBe(false);
    expect(
      await broker({ ...resolve, token: "123e4567-e89b-42d3-a456-426614174001" }, parent),
    ).toBe(false);
    expect(sendToFrame).not.toHaveBeenCalled();
    expect(await broker(resolve, parent)).toBe(1);
    expect(sendToFrame).toHaveBeenCalledWith(
      7,
      4,
      { type: FRAME_OPERATION_POINTER_INDEX },
      "doc-4",
    );
  });

  it("relays nested children only to their actual parent and rejects sibling resolution", async () => {
    const sendToFrame = vi.fn(async () => 0);
    const broker = createFrameOperationPointerBroker({
      extensionId: "extension-id",
      getFrame: async (_tab, frameId) => ({
        documentId: `doc-${frameId}`,
        parentFrameId: frameId === 8 ? 4 : 0,
        url: "https://site.test/same",
      }),
      sendToFrame,
      randomToken: () => "123e4567-e89b-42d3-a456-426614174000",
    });
    const sender = {
      id: "extension-id",
      tab: { id: 7 },
      frameId: 8,
      documentId: "doc-8",
      url: "https://site.test/same",
    };
    const token = await broker({ type: FRAME_OPERATION_POINTER_REGISTER }, sender);
    expect(sendToFrame).toHaveBeenLastCalledWith(
      7,
      4,
      expect.objectContaining({ token, frameId: 8 }),
      "doc-4",
    );
    expect(
      await broker(
        {
          type: FRAME_OPERATION_POINTER_ACTION,
          token,
          action: "点击",
          rect: { left: 10, top: 20, width: 30, height: 40 },
          viewportWidth: 500,
          viewportHeight: 300,
        },
        sender,
      ),
    ).toBe(true);
    expect(sendToFrame).toHaveBeenLastCalledWith(
      7,
      4,
      expect.objectContaining({ type: "web-assist.operation-pointer.relay", frameId: 8 }),
      "doc-4",
    );
    sendToFrame.mockClear();
    const resolve = {
      type: FRAME_OPERATION_POINTER_RESOLVE,
      frameId: 8,
      documentId: "doc-8",
      token,
    };
    expect(await broker(resolve, { ...sender, frameId: 9, documentId: "doc-9" })).toBe(false);
    expect(await broker(resolve, { ...sender, frameId: 0, documentId: "doc-0" })).toBe(false);
    expect(sendToFrame).not.toHaveBeenCalled();
    expect(await broker(resolve, { ...sender, frameId: 4, documentId: "doc-4" })).toBe(0);
    expect(sendToFrame).toHaveBeenCalledWith(
      7,
      8,
      { type: FRAME_OPERATION_POINTER_INDEX },
      "doc-8",
    );
  });
});
