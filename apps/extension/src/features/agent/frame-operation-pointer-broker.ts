import { z } from "zod";

export const FRAME_OPERATION_POINTER_REGISTER = "web-assist.operation-pointer.register";
export const FRAME_OPERATION_POINTER_ACTION = "web-assist.operation-pointer.action";
export const FRAME_OPERATION_POINTER_REGISTERED = "web-assist.operation-pointer.registered";
export const FRAME_OPERATION_POINTER_RELAY = "web-assist.operation-pointer.relay";
export const FRAME_OPERATION_POINTER_RESOLVE = "web-assist.operation-pointer.resolve";
export const FRAME_OPERATION_POINTER_INDEX = "web-assist.operation-pointer.index";

const RectSchema = z
  .object({
    left: z.number().finite(),
    top: z.number().finite(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
  })
  .strict();
const RegisterSchema = z.object({ type: z.literal(FRAME_OPERATION_POINTER_REGISTER) }).strict();
const ResolveSchema = z
  .object({
    type: z.literal(FRAME_OPERATION_POINTER_RESOLVE),
    frameId: z.number().int().positive(),
    documentId: z.string().min(1),
    token: z.string().uuid(),
  })
  .strict();
const ActionSchema = z
  .object({
    type: z.literal(FRAME_OPERATION_POINTER_ACTION),
    token: z.string().uuid(),
    action: z.string().trim().min(1).max(64),
    rect: RectSchema,
    point: z.object({ x: z.number().finite(), y: z.number().finite() }).strict().optional(),
    viewportWidth: z.number().finite().positive(),
    viewportHeight: z.number().finite().positive(),
  })
  .strict();

export interface FramePointerSender {
  id?: string | undefined;
  tab?: { id?: number | undefined } | undefined;
  frameId?: number | undefined;
  documentId?: string | undefined;
  url?: string | undefined;
}

interface FrameInfo {
  documentId?: string | undefined;
  parentFrameId?: number | undefined;
  url?: string | undefined;
}
interface BrokerApis {
  extensionId: string;
  getFrame(tabId: number, frameId: number): Promise<FrameInfo | undefined>;
  sendToFrame(
    tabId: number,
    frameId: number,
    message: unknown,
    documentId: string,
  ): Promise<unknown>;
  randomToken(): string;
}

/** Authenticates content-script frame messages without exposing credentials to page JS. */
export function createFrameOperationPointerBroker(apis: BrokerApis) {
  const tokens = new Map<string, string>();
  const key = (tabId: number, frameId: number, documentId: string) =>
    `${tabId}:${frameId}:${documentId}`;
  return async (
    message: unknown,
    sender: FramePointerSender,
  ): Promise<boolean | string | number> => {
    if (sender.id !== apis.extensionId || sender.tab?.id === undefined || !sender.documentId)
      return false;
    const tabId = sender.tab.id;
    const frameId = sender.frameId ?? 0;
    const frame = await apis.getFrame(tabId, frameId);
    if (!frame || frame.documentId !== sender.documentId || frame.url !== sender.url) return false;
    const resolve = ResolveSchema.safeParse(message);
    if (resolve.success) {
      const child = await apis.getFrame(tabId, resolve.data.frameId);
      if (
        !child ||
        child.parentFrameId !== frameId ||
        child.documentId !== resolve.data.documentId ||
        tokens.get(key(tabId, resolve.data.frameId, resolve.data.documentId)) !== resolve.data.token
      )
        return false;
      // The browser targets the exact registered document. No page-originated
      // postMessage, URL or DOM attribute participates in identity resolution.
      const index = await apis.sendToFrame(
        tabId,
        resolve.data.frameId,
        { type: FRAME_OPERATION_POINTER_INDEX },
        resolve.data.documentId,
      );
      return typeof index === "number" && Number.isInteger(index) && index >= 0 ? index : false;
    }
    if (frameId === 0 || frame.parentFrameId === undefined || frame.parentFrameId < 0) return false;
    const parent = await apis.getFrame(tabId, frame.parentFrameId);
    if (!parent?.documentId) return false;
    const parsedRegister = RegisterSchema.safeParse(message);
    if (parsedRegister.success) {
      const token = apis.randomToken();
      tokens.set(key(tabId, frameId, sender.documentId), token);
      await apis.sendToFrame(
        tabId,
        frame.parentFrameId,
        {
          type: FRAME_OPERATION_POINTER_REGISTERED,
          frameId,
          documentId: sender.documentId,
          token,
        },
        parent.documentId,
      );
      return token;
    }
    const parsedAction = ActionSchema.safeParse(message);
    if (
      !parsedAction.success ||
      tokens.get(key(tabId, frameId, sender.documentId)) !== parsedAction.data.token
    )
      return false;
    await apis.sendToFrame(
      tabId,
      frame.parentFrameId,
      {
        type: FRAME_OPERATION_POINTER_RELAY,
        frameId,
        documentId: sender.documentId,
        token: parsedAction.data.token,
        action: parsedAction.data.action,
        rect: parsedAction.data.rect,
        ...(parsedAction.data.point ? { point: parsedAction.data.point } : {}),
        viewportWidth: parsedAction.data.viewportWidth,
        viewportHeight: parsedAction.data.viewportHeight,
      },
      parent.documentId,
    );
    return true;
  };
}
