import type { DomainErrorCode } from "@web-assist/contracts";
import { z } from "zod";

export const SnapshotCommandSchema = z.object({ type: z.literal("snapshot") }).strict();
export const ClickCommandSchema = z
  .object({
    type: z.literal("click"),
    index: z.number().int().positive(),
    revision: z.number().int().positive(),
  })
  .strict();
export const InputCommandSchema = z
  .object({
    type: z.literal("input"),
    index: z.number().int().positive(),
    revision: z.number().int().positive(),
    value: z.string(),
  })
  .strict();
const IndexedCommandFields = {
  index: z.number().int().positive(),
  revision: z.number().int().positive(),
};
export const PressKeyCommandSchema = z
  .object({ type: z.literal("pressKey"), ...IndexedCommandFields, key: z.string().min(1).max(64) })
  .strict();
export const SelectOptionCommandSchema = z
  .object({
    type: z.literal("selectOption"),
    ...IndexedCommandFields,
    values: z.array(z.string()).min(1).max(100),
  })
  .strict();
export const HoverCommandSchema = z
  .object({ type: z.literal("hover"), ...IndexedCommandFields })
  .strict();
export const CheckCommandSchema = z
  .object({ type: z.literal("check"), ...IndexedCommandFields, checked: z.boolean() })
  .strict();
export const DragCommandSchema = z
  .object({
    type: z.literal("drag"),
    revision: z.number().int().positive(),
    sourceIndex: z.number().int().positive(),
    targetIndex: z.number().int().positive(),
  })
  .strict();
const UploadFileSchema = z
  .object({
    name: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(255),
    base64: z.string().min(1).max(20_000_000),
  })
  .strict();
export const UploadFilesCommandSchema = z
  .object({
    type: z.literal("uploadFiles"),
    ...IndexedCommandFields,
    files: z.array(UploadFileSchema).min(1).max(20),
  })
  .strict();
export const ScrollCommandSchema = z
  .object({
    type: z.literal("scroll"),
    index: z.number().int().positive().optional(),
    revision: z.number().int().positive().optional(),
    x: z.number().finite().default(0),
    y: z.number().finite().default(0),
  })
  .strict()
  .superRefine((command, context) => {
    if ((command.index === undefined) !== (command.revision === undefined)) {
      context.addIssue({ code: "custom", message: "index and revision must be provided together" });
    }
  });
export const GetElementTextCommandSchema = z
  .object({ type: z.literal("getElementText"), ...IndexedCommandFields })
  .strict();
export const GetPageTextCommandSchema = z
  .object({ type: z.literal("getPageText"), maxChars: z.number().int().min(1).max(200_000) })
  .strict();
export const WaitCommandSchema = z
  .object({ type: z.literal("wait"), milliseconds: z.number().int().min(0).max(30_000) })
  .strict();

const ElementSpecSchema = z
  .object({
    tag: z.enum([
      "article",
      "aside",
      "button",
      "div",
      "input",
      "label",
      "li",
      "p",
      "section",
      "span",
      "ul",
    ]),
    text: z.string().max(50_000).default(""),
    attributes: z.record(z.string(), z.string()).default({}),
  })
  .strict();
export const AddElementCommandSchema = z
  .object({
    type: z.literal("addElement"),
    revision: z.number().int().positive(),
    parentIndex: z.number().int().positive().optional(),
    position: z.enum(["append", "prepend", "before", "after"]).default("append"),
    element: ElementSpecSchema,
    ownerId: z.string().min(1),
  })
  .strict();
export const RemoveElementCommandSchema = z
  .object({ type: z.literal("removeElement"), ...IndexedCommandFields, ownerId: z.string().min(1) })
  .strict();
export const SetStyleCommandSchema = z
  .object({
    type: z.literal("setStyle"),
    ...IndexedCommandFields,
    styles: z.record(z.string(), z.string()).refine((value) => Object.keys(value).length > 0),
    ownerId: z.string().min(1),
  })
  .strict();
export const InjectCssCommandSchema = z
  .object({
    type: z.literal("injectCss"),
    css: z.string().min(1).max(200_000),
    ownerId: z.string().min(1),
  })
  .strict();
export const CreateUiCommandSchema = z
  .object({
    type: z.literal("createUi"),
    title: z.string().min(1).max(200),
    content: z.string().max(50_000),
    ownerId: z.string().min(1),
  })
  .strict();
export const CleanupModificationsCommandSchema = z
  .object({ type: z.literal("cleanupModifications"), ownerId: z.string().min(1) })
  .strict();
export const NetworkLogCommandSchema = z
  .object({ type: z.literal("networkLog"), action: z.literal("snapshot") })
  .strict();
export const PageCommandSchema = z.discriminatedUnion("type", [
  SnapshotCommandSchema,
  ClickCommandSchema,
  InputCommandSchema,
  PressKeyCommandSchema,
  SelectOptionCommandSchema,
  HoverCommandSchema,
  CheckCommandSchema,
  DragCommandSchema,
  UploadFilesCommandSchema,
  ScrollCommandSchema,
  GetElementTextCommandSchema,
  GetPageTextCommandSchema,
  WaitCommandSchema,
  AddElementCommandSchema,
  RemoveElementCommandSchema,
  SetStyleCommandSchema,
  InjectCssCommandSchema,
  CreateUiCommandSchema,
  CleanupModificationsCommandSchema,
  NetworkLogCommandSchema,
]);

export type ClickCommand = Omit<z.infer<typeof ClickCommandSchema>, "type">;
export type InputCommand = Omit<z.infer<typeof InputCommandSchema>, "type">;
export type PageCommand = z.infer<typeof PageCommandSchema>;

export interface SnapshotNode {
  index: number;
  tag: string;
  role: string;
  name: string;
  value?: string;
  disabled?: boolean;
  frameBoundary?: boolean;
}

export interface PageSnapshot {
  documentId: string;
  revision: number;
  url: string;
  title: string;
  nodes: SnapshotNode[];
}

export class PageControlError extends Error {
  readonly code: Extract<DomainErrorCode, "STALE_TARGET" | "PERMISSION_DENIED" | "NOT_FOUND">;

  constructor(
    code: Extract<DomainErrorCode, "STALE_TARGET" | "PERMISSION_DENIED" | "NOT_FOUND">,
    message: string,
  ) {
    super(message);
    this.name = "PageControlError";
    this.code = code;
  }
}
