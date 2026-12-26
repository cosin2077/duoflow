import type { DomainErrorCode } from "@duoflow/contracts";
import {
  ConversationIdSchema,
  PageAnnotationRecordSchema,
  PageContentResolveQuerySchema,
  ResearchAnchorRecordSchema,
  RunIdSchema,
  Sha256DigestSchema,
} from "@duoflow/contracts";
import { z } from "zod";
import { ManageLifecycleHooksCommandSchema } from "../agent/lifecycle-hooks-schema";
import { ManagePageAutomationsCommandSchema } from "../agent/page-automation-schema";

export { ManageLifecycleHooksCommandSchema } from "../agent/lifecycle-hooks-schema";
export { ManagePageAutomationsCommandSchema } from "../agent/page-automation-schema";

export const SnapshotCommandSchema = z
  .object({
    type: z.literal("snapshot"),
    viewportOnly: z.boolean().optional(),
    selector: z.string().trim().min(1).max(4_000).optional(),
  })
  .strict();
const ValidatePasswordTargetCommandSchema = z
  .object({
    type: z.literal("validatePasswordTarget"),
    selectors: z.array(z.string().min(1).max(500)).min(1).max(8),
  })
  .strict();
const ModifierSchema = z.enum(["shift", "ctrl", "alt", "meta"]);
export const ClickCommandSchema = z
  .object({
    type: z.literal("click"),
    index: z.number().int().positive(),
    revision: z.number().int().positive().optional(),
    button: z.enum(["left", "right", "middle"]).default("left"),
    clickCount: z.number().int().min(1).max(3).default(1),
    modifiers: z.array(ModifierSchema).max(4).default([]),
    /** Set by the background only when policy allowed a page-commit click (approval/autonomous). */
    commitApproved: z.boolean().optional(),
  })
  .strict();
const ClickAtCoordinateFields = {
  x: z.number().finite(),
  y: z.number().finite(),
  space: z.enum(["viewport", "document", "element", "normalized"]).default("viewport"),
  originX: z.number().finite().optional(),
  originY: z.number().finite().optional(),
};

function requireElementCoordinateOrigin(
  command: {
    space: "viewport" | "document" | "element" | "normalized";
    originX?: number | undefined;
    originY?: number | undefined;
  },
  context: z.RefinementCtx,
): void {
  if (command.space === "element" && command.originX === undefined) {
    context.addIssue({ code: "custom", path: ["originX"], message: "Element origin is required" });
  }
  if (command.space === "element" && command.originY === undefined) {
    context.addIssue({ code: "custom", path: ["originY"], message: "Element origin is required" });
  }
}

export const ClickAtCommandSchema = z
  .object({
    type: z.literal("clickAt"),
    ...ClickAtCoordinateFields,
    button: z.enum(["left", "right", "middle"]).default("left"),
    clickCount: z.number().int().min(1).max(3).default(1),
    modifiers: z.array(ModifierSchema).max(4).default([]),
    expectedTargetToken: z.string().min(1).optional(),
  })
  .strict()
  .superRefine(requireElementCoordinateOrigin);
export const ResolveClickAtCommandSchema = z
  .object({
    type: z.literal("resolveClickAt"),
    ...ClickAtCoordinateFields,
    expectedTargetToken: z.string().min(1).optional(),
  })
  .strict()
  .superRefine(requireElementCoordinateOrigin);
export const ClickAtTargetResolutionSchema = z
  .object({
    hit: z.string().min(1),
    risk: z.enum(["page-reversible", "navigation", "page-commit"]),
    targetToken: z.string().min(1),
  })
  .strict();
export const InputCommandSchema = z
  .object({
    type: z.literal("input"),
    index: z.number().int().positive().optional(),
    revision: z.number().int().positive().optional(),
    value: z.string(),
    mode: z.enum(["replace", "append"]).optional(),
    allowSensitive: z.boolean().optional(),
  })
  .strict();
const IndexedCommandFields = {
  index: z.number().int().positive(),
  revision: z.number().int().positive().optional(),
};
export const PressKeyCommandSchema = z
  .object({
    type: z.literal("pressKey"),
    index: z.number().int().positive().optional(),
    revision: z.number().int().positive().optional(),
    key: z.string().min(1).max(64),
    modifiers: z.array(ModifierSchema).max(4).default([]),
    commitApproved: z.boolean().optional(),
  })
  .strict();
export const SendKeysCommandSchema = z
  .object({
    type: z.literal("sendKeys"),
    keys: z.union([
      z.string().min(1).max(20_000),
      z.array(z.string().min(1).max(2_000)).min(1).max(64),
    ]),
    clearFirst: z.boolean().optional(),
  })
  .strict();
export const CdpScrollCommandSchema = z
  .object({
    type: z.literal("cdpScroll"),
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.number().finite().positive().max(20_000).default(420),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    space: z.enum(["viewport", "normalized"]).default("normalized"),
  })
  .strict();
export const CdpBatchStepSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("click"),
      x: z.number().finite(),
      y: z.number().finite(),
      space: z.enum(["viewport", "normalized"]).default("normalized"),
      button: z.enum(["left", "right", "middle"]).default("left"),
      clickCount: z.number().int().min(1).max(3).default(1),
    })
    .strict(),
  z
    .object({
      action: z.literal("move"),
      x: z.number().finite(),
      y: z.number().finite(),
      space: z.enum(["viewport", "normalized"]).default("normalized"),
    })
    .strict(),
  z
    .object({
      action: z.literal("drag"),
      fromX: z.number().finite(),
      fromY: z.number().finite(),
      toX: z.number().finite(),
      toY: z.number().finite(),
      space: z.enum(["viewport", "normalized"]).default("normalized"),
      steps: z.number().int().min(1).max(20).default(6),
    })
    .strict(),
  z
    .object({
      action: z.literal("sendKeys"),
      keys: z.union([
        z.string().min(1).max(20_000),
        z.array(z.string().min(1).max(2_000)).min(1).max(64),
      ]),
      clearFirst: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("scroll"),
      direction: z.enum(["up", "down", "left", "right"]),
      amount: z.number().finite().positive().max(20_000).default(420),
      x: z.number().finite().optional(),
      y: z.number().finite().optional(),
      space: z.enum(["viewport", "normalized"]).default("normalized"),
    })
    .strict(),
  z
    .object({
      action: z.literal("wait"),
      ms: z.number().int().min(0).max(10_000).default(250),
    })
    .strict(),
]);
export const CdpBatchCommandSchema = z
  .object({
    type: z.literal("cdpBatch"),
    steps: z.array(CdpBatchStepSchema).min(1).max(24),
    settleMs: z.number().int().min(0).max(3_000).default(200),
  })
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
export const HoverAtCommandSchema = z
  .object({
    type: z.literal("hoverAt"),
    ...ClickAtCoordinateFields,
  })
  .strict()
  .superRefine(requireElementCoordinateOrigin);
export const CheckCommandSchema = z
  .object({ type: z.literal("check"), ...IndexedCommandFields, checked: z.boolean().optional() })
  .strict();
export const DragCommandSchema = z
  .object({
    type: z.literal("drag"),
    revision: z.number().int().positive().optional(),
    sourceIndex: z.number().int().positive(),
    targetIndex: z.number().int().positive().optional(),
    deltaX: z.number().finite().default(0),
    deltaY: z.number().finite().default(0),
    mode: z.enum(["html5", "mouse"]).default("html5"),
  })
  .strict()
  .refine(
    ({ targetIndex, deltaX, deltaY }) => targetIndex !== undefined || deltaX !== 0 || deltaY !== 0,
    "A drag target or non-zero offset is required",
  );
export const DragPathPointSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
  })
  .strict();
export const DragPathCommandSchema = z
  .object({
    type: z.literal("dragPath"),
    points: z.array(DragPathPointSchema).min(2).max(24),
    space: z.enum(["viewport", "normalized"]).default("viewport"),
    stepsPerSegment: z.number().int().min(1).max(20).default(4),
  })
  .strict();
export const UploadTargetSchema = z
  .object({
    label: z.string().trim().min(1).max(240).optional(),
    name: z.string().trim().min(1).max(255).optional(),
    accept: z.string().trim().min(1).max(500).optional(),
    selector: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine(
    (target) =>
      target.label !== undefined ||
      target.name !== undefined ||
      target.accept !== undefined ||
      target.selector !== undefined,
    "A file upload target is required",
  );
const UploadFileSchema = z
  .object({
    name: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(255),
    base64: z.string().max(42_000_000),
    fileRef: z.string().min(1).max(4_096).optional(),
    revision: z.string().min(1).max(128).optional(),
  })
  .strict();
export const UploadFilesCommandSchema = z
  .object({
    type: z.literal("uploadFiles"),
    uploadTargetToken: z.string().min(1).max(128).optional(),
    index: z.number().int().positive().optional(),
    revision: z.number().int().positive().optional(),
    target: UploadTargetSchema.optional(),
    files: z.array(UploadFileSchema).min(1).max(10),
  })
  .strict()
  .refine(
    ({ uploadTargetToken, index, target }) =>
      uploadTargetToken !== undefined || index !== undefined || target !== undefined,
    {
      message: "A file upload target is required",
    },
  );
export const PrepareUploadTargetCommandSchema = z
  .object({
    type: z.literal("prepareUploadTarget"),
    index: z.number().int().positive().optional(),
    revision: z.number().int().positive().optional(),
    target: UploadTargetSchema.optional(),
  })
  .strict()
  .refine(({ index, target }) => index !== undefined || target !== undefined, {
    message: "A file upload target is required",
  });
export const ReleaseUploadTargetCommandSchema = z
  .object({ type: z.literal("releaseUploadTarget"), uploadTargetToken: z.string().min(1).max(128) })
  .strict();
export const ScrollCommandSchema = z
  .object({
    type: z.literal("scroll"),
    index: z.number().int().positive().optional(),
    revision: z.number().int().positive().optional(),
    direction: z.enum(["up", "down", "left", "right", "top", "bottom"]).optional(),
    x: z.number().finite().default(0),
    y: z.number().finite().default(0),
  })
  .strict();
export const GetElementTextCommandSchema = z
  .object({ type: z.literal("getElementText"), ...IndexedCommandFields })
  .strict();
export const GetElementRectCommandSchema = z
  .object({
    type: z.literal("getElementRect"),
    ...IndexedCommandFields,
    pointerAction: z.enum(["点击", "输入", "按键", "悬停"]).optional(),
  })
  .strict();
export const PointerEffectSchema = z.enum([
  "click",
  "double-click",
  "right-click",
  "scroll-up",
  "scroll-down",
  "scroll-top",
  "scroll-bottom",
  "type",
  "key",
  "hover",
  "scan",
  "script",
]);
export type PointerEffect = z.infer<typeof PointerEffectSchema>;

export const PointerCueCommandSchema = z
  .object({
    type: z.literal("pointerCue"),
    action: z.string().trim().min(1).max(64),
    effect: PointerEffectSchema.optional(),
    detail: z.string().trim().max(48).optional(),
    scriptPhase: z.enum(["start", "end"]).optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    index: z.number().int().positive().optional(),
    revision: z.number().int().positive().optional(),
    pulse: z.boolean().default(false),
    dwell: z.boolean().default(false),
  })
  .strict();
export const VerifyElementHitCommandSchema = z
  .object({
    type: z.literal("verifyElementHit"),
    ...IndexedCommandFields,
    x: z.number().finite(),
    y: z.number().finite(),
    dismissActiveInput: z.boolean().optional(),
  })
  .strict();
export const VerifyElementFocusCommandSchema = z
  .object({
    type: z.literal("verifyElementFocus"),
    index: z.number().int().positive().optional(),
    revision: z.number().int().positive().optional(),
    allowSensitive: z.boolean().optional(),
  })
  .strict();
export const ObserveClickDiffCommandSchema = z
  .object({
    type: z.literal("observeClickDiff"),
    phase: z.enum(["start", "collect"]).optional(),
    settleMs: z.number().int().min(50).max(1_000).optional(),
    index: z.number().int().positive().optional(),
    revision: z.number().int().positive().optional(),
  })
  .strict();
export const GetPageTextCommandSchema = z
  .object({
    type: z.literal("getPageText"),
    scope: z.enum(["main", "selection", "element", "page"]).default("main"),
    segment: z.enum(["block", "paragraph", "sentence"]).default("paragraph"),
    idx: z.number().int().positive().optional(),
    selector: z.string().trim().min(1).max(4_000).optional(),
    snapshotRef: z.string().min(1).optional(),
    textRef: z.string().min(1).optional(),
    elementRef: z.string().min(1).optional(),
    cursor: z.string().min(1).optional(),
    maxChars: z.number().int().min(1).max(32_000).optional(),
    includeBlocks: z.boolean().optional(),
    ownerConvId: z.string().max(256).default(""),
    pageKey: z.string().url().optional(),
    authorizedResourceRefs: z.array(z.string().min(1).max(256)).max(32).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.snapshotRef !== undefined &&
      (value.cursor !== undefined ||
        value.scope !== "main" ||
        value.idx !== undefined ||
        value.selector !== undefined ||
        value.textRef !== undefined ||
        value.elementRef !== undefined)
    ) {
      context.addIssue({
        code: "custom",
        message: "snapshotRef 续读不能混用 scope/idx/selector/cursor",
      });
    }
    if (value.cursor !== undefined && value.snapshotRef !== undefined) {
      context.addIssue({ code: "custom", message: "cursor 与 snapshotRef 不能同时提供" });
    }
    if (value.textRef !== undefined && value.elementRef !== undefined) {
      context.addIssue({ code: "custom", message: "textRef 与 elementRef 不能同时提供" });
    }
    if (
      (value.textRef !== undefined || value.elementRef !== undefined) &&
      (value.cursor !== undefined || value.idx !== undefined || value.selector !== undefined)
    ) {
      context.addIssue({
        code: "custom",
        message: "textRef/elementRef 不能与 cursor/idx/selector 同时提供",
      });
    }
    if (value.scope === "element" && (value.idx === undefined) === (value.selector === undefined)) {
      context.addIssue({ code: "custom", message: "scope=element 时 idx 与 selector 必须二选一" });
    }
    if (value.scope !== "element" && (value.idx !== undefined || value.selector !== undefined)) {
      context.addIssue({ code: "custom", message: "idx/selector 只能用于 scope=element" });
    }
  });
export const ResolveTextCommandSchema = z
  .object({
    type: z.literal("resolveText"),
    snapshotRef: z.string().min(1),
    queries: z.array(PageContentResolveQuerySchema).min(1).max(100),
    ownerConvId: z.string().max(256).default(""),
    pageKey: z.string().url().optional(),
    authorizedResourceRefs: z.array(z.string().min(1).max(256)).max(32).optional(),
  })
  .strict();
export const GetPageHtmlCommandSchema = z
  .object({
    type: z.literal("getPageHtml"),
    selector: z.string().trim().min(1).max(4_000).optional(),
    maxLength: z.number().int().min(1).max(200_000),
    offset: z.number().int().min(0).max(50_000_000).default(0),
  })
  .strict();
export const GetMouseActivityCommandSchema = z
  .object({
    type: z.literal("getMouseActivity"),
    limit: z.number().int().min(1).max(200).default(40),
  })
  .strict();
export const WaitCommandSchema = z
  .object({ type: z.literal("wait"), milliseconds: z.number().int().min(0).max(30_000) })
  .strict();
export const WaitForCommandSchema = z
  .object({
    type: z.literal("waitFor"),
    selector: z.string().trim().min(1).max(4_000),
    state: z.enum(["present", "gone", "visible", "hidden", "clickable"]),
    timeout: z.number().int().min(0).max(60_000),
    poll: z.number().int().min(10).max(2_000),
  })
  .strict();
export const ResolveTextQuoteCommandSchema = z
  .object({ type: z.literal("resolveTextQuote"), text: z.string().trim().min(1).max(20_000) })
  .strict();
export const RetainPageResourceCommandSchema = z
  .object({
    type: z.literal("retainPageResource"),
    ref: z.string().min(1).max(256),
    ownerConvId: z.string().max(256).default(""),
    pageKey: z.string().url().optional(),
    authorizedResourceRefs: z.array(z.string().min(1).max(256)).max(32),
  })
  .strict();
export const ReleasePageResourceCommandSchema = z
  .object({ type: z.literal("releasePageResource"), leaseId: z.string().min(1).max(256) })
  .strict();
export const ResolveAnnotationTargetCommandSchema = z
  .object({
    type: z.literal("resolveAnnotationTarget"),
    kind: z.enum(["text", "element"]),
    ref: z.string().min(1).max(256),
    ownerConvId: z.string().max(256).default(""),
    pageKey: z.string().url().optional(),
    authorizedResourceRefs: z.array(z.string().min(1).max(256)).max(32),
  })
  .strict();
export const RenderPageAnnotationsCommandSchema = z
  .object({
    type: z.literal("renderPageAnnotations"),
    action: z.enum([
      "reconcile",
      "verify",
      "reveal",
      "clear",
      "beginReconcile",
      "appendReconcile",
      "commitReconcile",
    ]),
    records: z.array(PageAnnotationRecordSchema).max(500).optional(),
    batchId: z.string().min(1).max(512).optional(),
    id: z.string().min(1).max(512).optional(),
    expectedTargetRefs: z
      .array(
        z.union([
          z.object({ textRef: z.string().min(1) }).strict(),
          z.object({ elementRef: z.string().min(1) }).strict(),
        ]),
      )
      .max(500)
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.action === "reconcile" && value.records === undefined) {
      context.addIssue({
        code: "custom",
        path: ["records"],
        message: "reconcile requires records",
      });
    }
    if (value.action === "verify" && value.records === undefined) {
      context.addIssue({
        code: "custom",
        path: ["records"],
        message: "verify requires records",
      });
    }
    if (value.action === "reveal" && value.id === undefined) {
      context.addIssue({ code: "custom", path: ["id"], message: "reveal requires id" });
    }
    if (
      ["beginReconcile", "appendReconcile", "commitReconcile"].includes(value.action) &&
      value.batchId === undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["batchId"],
        message: "reconciliation batch ID is required",
      });
    }
    if (value.action === "appendReconcile" && value.records === undefined) {
      context.addIssue({
        code: "custom",
        path: ["records"],
        message: "annotation records are required",
      });
    }
  });
export const RenderReadingAidCommandSchema = z
  .object({ type: z.literal("renderReadingAid"), record: ResearchAnchorRecordSchema })
  .strict();
export const ClearReadingAidCommandSchema = z
  .object({
    type: z.literal("clearReadingAid"),
    ids: z.array(z.string().min(1).max(200)).min(1).max(30),
  })
  .strict();
export const RevealResearchAnchorCommandSchema = z
  .object({ type: z.literal("revealResearchAnchor"), id: z.string().min(1).max(200) })
  .strict();
export const StorageCommandSchema = z
  .object({
    type: z.literal("storage"),
    area: z.enum(["cookie", "localStorage", "sessionStorage"]),
    action: z.enum(["list", "get", "set", "remove", "clear"]),
    key: z.string().max(4_000).optional(),
    value: z.string().max(5_000_000).optional(),
    reveal: z.boolean().optional(),
  })
  .strict()
  .superRefine((command, context) => {
    if (["get", "set", "remove"].includes(command.action) && !command.key) {
      context.addIssue({ code: "custom", path: ["key"], message: "A storage key is required" });
    }
  });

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
export const AddHtmlCommandSchema = z
  .object({
    type: z.literal("addHtml"),
    html: z.string().trim().min(1).max(200_000),
    anchorIndex: z.number().int().positive().optional(),
    anchorSelector: z.string().trim().min(1).max(4_000).optional(),
    revision: z.number().int().positive().optional(),
    position: z.enum(["append", "prepend", "before", "after"]).default("append"),
    ownerId: z.string().min(1),
  })
  .strict()
  .refine(
    ({ anchorIndex, anchorSelector }) => anchorIndex === undefined || anchorSelector === undefined,
    "Use either anchor index or selector",
  );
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

const UiReferenceSchema = z.object({ ref: z.string().min(1).max(200) }).strict();
const UiActionValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  UiReferenceSchema,
]);
export const UiActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("navigate"), url: UiActionValueSchema }).strict(),
  z.object({ type: z.literal("open_url"), url: UiActionValueSchema }).strict(),
  z.object({ type: z.literal("scroll_to"), selector: UiActionValueSchema }).strict(),
  z
    .object({
      type: z.literal("set_text"),
      selector: UiActionValueSchema,
      value: UiActionValueSchema,
    })
    .strict(),
  z.object({ type: z.literal("notify"), message: UiActionValueSchema }).strict(),
  z.object({ type: z.literal("copy"), text: UiActionValueSchema }).strict(),
  z.object({ type: z.literal("ask_agent"), question: UiActionValueSchema }).strict(),
  z
    .object({
      type: z.literal("run_tool"),
      name: z.string().regex(/^[a-z][a-z0-9_]*$/),
      definitionDigest: Sha256DigestSchema.optional(),
      args: z.record(z.string(), z.unknown()).default({}),
    })
    .strict(),
]);
export type UiAction = z.infer<typeof UiActionSchema>;

const UI_TAGS = [
  "a",
  "aside",
  "button",
  "br",
  "code",
  "div",
  "em",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "img",
  "input",
  "label",
  "li",
  "main",
  "nav",
  "ol",
  "option",
  "p",
  "pre",
  "section",
  "select",
  "small",
  "span",
  "strong",
  "table",
  "tbody",
  "td",
  "textarea",
  "th",
  "thead",
  "tr",
  "ul",
] as const;
const UiEventSchema = z.enum([
  "blur",
  "change",
  "click",
  "focus",
  "input",
  "keydown",
  "keyup",
  "mousedown",
  "mouseenter",
  "mouseleave",
  "mouseup",
]);
type UiTag = (typeof UI_TAGS)[number];
export interface UiNodeSpec {
  tag: UiTag;
  id?: string | undefined;
  class?: string | undefined;
  text?: string | undefined;
  value?: string | undefined;
  style?: Record<string, string> | undefined;
  attrs?: Record<string, string | number | boolean> | undefined;
  on?: Partial<Record<z.infer<typeof UiEventSchema>, UiAction>> | undefined;
  children?: UiNodeSpec[] | undefined;
}
export const UiNodeSpecSchema: z.ZodType<UiNodeSpec> = z.lazy(() =>
  z
    .object({
      tag: z.enum(UI_TAGS),
      id: z.string().min(1).max(200).optional(),
      class: z.string().max(2_000).optional(),
      text: z.string().max(50_000).optional(),
      value: z.string().max(50_000).optional(),
      style: z.record(z.string(), z.string()).optional(),
      attrs: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
      on: z.partialRecord(UiEventSchema, UiActionSchema).optional(),
      children: z.array(UiNodeSpecSchema).max(100).optional(),
    })
    .strict(),
);
export const CreateUiCommandSchema = z
  .object({
    type: z.literal("createUi"),
    spec: UiNodeSpecSchema,
    anchorIndex: z.number().int().positive().optional(),
    anchorSelector: z.string().trim().min(1).max(4_000).optional(),
    revision: z.number().int().positive().optional(),
    position: z.enum(["append", "prepend", "before", "after"]).default("append"),
    ownerId: z.string().min(1),
    ownerConversationId: ConversationIdSchema.optional(),
    ownerRunId: RunIdSchema.optional(),
  })
  .strict()
  .superRefine((command, context) => {
    if (command.anchorIndex !== undefined && command.revision === undefined) {
      context.addIssue({
        code: "custom",
        path: ["revision"],
        message: "Anchor index requires revision",
      });
    }
    if (command.anchorIndex !== undefined && command.anchorSelector !== undefined) {
      context.addIssue({ code: "custom", message: "Use either anchor index or selector" });
    }
  });
export const CleanupModificationsCommandSchema = z
  .object({ type: z.literal("cleanupModifications"), ownerId: z.string().min(1) })
  .strict();
export const NetworkLogCommandSchema = z
  .object({
    type: z.literal("networkLog"),
    action: z.enum(["snapshot", "clear", "inspect"]).default("snapshot"),
    entryType: z.enum(["resource", "fetch", "xhr", "ws", "sse", "click", "dom"]).optional(),
    limit: z.number().int().min(1).max(100).default(30),
    urlIncludes: z.string().min(1).max(500).optional(),
    method: z.string().min(1).max(20).optional(),
    statusRange: z.enum(["2xx", "3xx", "4xx", "5xx", "4xx-5xx"]).optional(),
    sinceMs: z.number().int().min(1).max(86_400_000).optional(),
    hasJsonBody: z.boolean().optional(),
    networkId: z.string().min(1).max(160).optional(),
    jsonPath: z.string().min(1).max(200).optional(),
    fields: z.array(z.string().min(1).max(100)).max(24).optional(),
    sampleLimit: z.number().int().min(1).max(20).optional(),
    includeFullProjected: z.boolean().optional(),
  })
  .strict();

export const ReplayObservedGetCommandSchema = z
  .object({
    type: z.literal("replayObservedGet"),
    networkId: z.string().min(1).max(160),
    queryVariants: z
      .array(
        z.record(
          z.string().min(1).max(80),
          z.union([z.string().max(500), z.number().finite(), z.boolean()]),
        ),
      )
      .min(1)
      .max(10),
    jsonPath: z.string().min(1).max(200).optional(),
    fields: z.array(z.string().min(1).max(100)).max(24).optional(),
    maxConcurrency: z.number().int().min(1).max(3).default(2),
    includeFullMerged: z.boolean().optional(),
  })
  .strict();
export const VerifyCodeCommandSchema = z
  .object({
    type: z.literal("verifyCode"),
    kind: z.enum(["html", "javascript"]),
    source: z.string().min(1).max(2_000_000),
    timeout: z.number().int().min(500).max(10_000).default(3_000),
    visual: z.boolean().default(false),
    width: z.number().int().min(200).max(4_000).optional(),
    height: z.number().int().min(200).max(4_000).optional(),
  })
  .strict();
export const CloseVerificationCommandSchema = z
  .object({ type: z.literal("closeVerification"), id: z.string().min(1) })
  .strict();
export const ScrollVerificationCommandSchema = z
  .object({
    type: z.literal("scrollVerification"),
    id: z.string().min(1),
    left: z.number().finite().min(0),
    top: z.number().finite().min(0),
  })
  .strict();
export const ManageSkillRecordingCommandSchema = z
  .object({
    type: z.literal("manageSkillRecording"),
    action: z.enum(["start", "pause", "resume", "status", "stop", "cancel", "setArtifact"]),
    conversationId: z.string().min(1).max(200),
    goal: z.string().trim().min(1).max(500).optional(),
    artifact: z
      .object({
        fileRef: z.string().min(1).max(4_096),
        path: z.string().min(1).max(1_024),
        revision: z.string().min(1).max(128),
      })
      .strict()
      .optional(),
    expectedState: z
      .object({
        recordingId: z.string().nullable(),
        updatedAt: z.number().nullable(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (command) => command.action !== "start" || command.goal !== undefined,
    "Starting a skill recording requires a goal",
  )
  .refine(
    (command) => command.action !== "setArtifact" || command.artifact !== undefined,
    "Binding a recording artifact requires file metadata",
  )
  .refine(
    (command) => command.action !== "cancel" || command.expectedState !== undefined,
    "Cancelling a skill recording requires its expected state",
  );
const MonitorObserveCommandSchema = z
  .object({ type: z.literal("observeMonitor"), selector: z.string().trim().min(1).max(1000) })
  .strict();

export const BatchActionStepSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("input"),
      idx: z.number().int().positive().optional(),
      revision: z.number().int().positive().optional(),
      text: z.string().max(200_000),
      mode: z.enum(["replace", "append"]).optional(),
      expectValue: z.string().max(500).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("select"),
      idx: z.number().int().positive(),
      revision: z.number().int().positive().optional(),
      values: z.array(z.string()).min(1).max(100),
    })
    .strict(),
  z
    .object({
      action: z.literal("check"),
      idx: z.number().int().positive(),
      revision: z.number().int().positive().optional(),
      checked: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("click"),
      idx: z.number().int().positive(),
      revision: z.number().int().positive().optional(),
      button: z.enum(["left", "right", "middle"]).default("left"),
      clickCount: z.number().int().min(1).max(3).default(1),
      modifiers: z.array(ModifierSchema).max(4).default([]),
    })
    .strict(),
  z
    .object({
      action: z.literal("pressKey"),
      idx: z.number().int().positive().optional(),
      revision: z.number().int().positive().optional(),
      key: z.string().min(1).max(64),
      modifiers: z.array(ModifierSchema).max(4).default([]),
    })
    .strict(),
  z
    .object({
      action: z.literal("hover"),
      idx: z.number().int().positive(),
      revision: z.number().int().positive().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("scroll"),
      idx: z.number().int().positive().optional(),
      revision: z.number().int().positive().optional(),
      direction: z.enum(["up", "down", "top", "bottom"]).optional(),
      x: z.number().finite().optional(),
      y: z.number().finite().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("wait"),
      ms: z.number().int().min(0).max(5_000).default(300),
    })
    .strict(),
  z
    .object({
      action: z.literal("waitFor"),
      selector: z.string().min(1).max(4_000),
      state: z.enum(["present", "visible", "hidden", "gone", "clickable"]).default("visible"),
      timeoutMs: z.number().int().min(0).max(15_000).default(5_000),
    })
    .strict(),
  z
    .object({
      action: z.literal("waitNetwork"),
      urlIncludes: z.string().min(1).max(500).optional(),
      method: z.string().min(1).max(20).optional(),
      statusMin: z.number().int().min(100).max(599).optional(),
      statusMax: z.number().int().min(100).max(599).optional(),
      timeoutMs: z.number().int().min(0).max(15_000).default(5_000),
    })
    .strict(),
]);

export const GuideOverlayStepSchema = z
  .object({
    idx: z.number().int().positive(),
    revision: z.number().int().positive().optional(),
    label: z.string().trim().min(1).max(80),
    note: z.string().trim().min(1).max(240),
    allowExecute: z.boolean().default(true),
  })
  .strict();

export const GuideOverlayCommandSchema = z
  .object({
    type: z.literal("guideOverlay"),
    action: z.enum(["show", "clear"]),
    title: z.string().trim().min(1).max(80).optional(),
    revision: z.number().int().positive().optional(),
    steps: z.array(GuideOverlayStepSchema).min(1).max(8).optional(),
  })
  .strict()
  .refine(
    (command) =>
      command.action !== "show" || (command.steps !== undefined && command.steps.length > 0),
    "Showing coach guide overlay requires at least one step",
  );

export const ExclusiveControlCommandSchema = z
  .object({
    type: z.literal("exclusiveControl"),
    action: z.enum(["reportFailure", "request"]),
    reason: z.enum(["human_interference", "repeated_failures", "agent_requested"]).optional(),
    actionName: z.string().max(64).optional(),
    code: z.string().max(64).optional(),
    detail: z.string().trim().max(240).optional(),
  })
  .strict();

export const BatchActionsCommandSchema = z
  .object({
    type: z.literal("batchActions"),
    revision: z.number().int().positive().optional(),
    steps: z.array(BatchActionStepSchema).min(1).max(16),
    onError: z.enum(["abort", "skip"]).default("abort"),
    stopOnUrlChange: z.boolean().default(true),
    settleMs: z.number().int().min(0).max(2_000).default(320),
    /** Set by background only when policy approved commit steps inside the batch. */
    commitApproved: z.boolean().optional(),
    /** Defaults to true for agent batches; Fast Path passes false to keep password inputs protected. */
    allowSensitive: z.boolean().optional(),
  })
  .strict();

/** Read-only risk probe used by the approval policy before click_element / press_key. */
export const ClassifyTargetCommandSchema = z
  .object({
    type: z.literal("classifyTarget"),
    index: z.number().int().positive().optional(),
    revision: z.number().int().positive().optional(),
    key: z.string().min(1).max(64).optional(),
    modifiers: z.array(ModifierSchema).max(4).default([]),
  })
  .strict();
export const TargetRiskSchema = z
  .object({
    risk: z.enum(["page-reversible", "navigation", "page-commit"]),
    hit: z.string().max(200),
    label: z.string().max(160).optional(),
    formAction: z.string().max(400).optional(),
    method: z.string().max(10).optional(),
    fields: z
      .array(z.object({ name: z.string().max(80), value: z.string().max(120) }).strict())
      .max(12)
      .optional(),
  })
  .strict();
export type TargetRisk = z.infer<typeof TargetRiskSchema>;

export const GetVisionMasksCommandSchema = z
  .object({
    type: z.literal("getVisionMasks"),
  })
  .strict();

export const GetVisualMarksCommandSchema = z
  .object({
    type: z.literal("getVisualMarks"),
    level: z.enum(["overview", "detail"]).optional(),
    maxMarks: z.number().int().min(1).max(120).optional(),
    refresh: z.enum(["always", "auto"]).optional(),
    regionId: z.string().min(1).max(16).optional(),
    region: z
      .object({
        x: z.number().min(0).max(1),
        y: z.number().min(0).max(1),
        width: z.number().gt(0).max(1),
        height: z.number().gt(0).max(1),
      })
      .strict()
      .optional(),
  })
  .strict();

export const ExtractReadableContentCommandSchema = z
  .object({
    type: z.literal("extractReadableContent"),
    scope: z.enum(["article", "page", "selection", "selector", "element"]).default("article"),
    selector: z.string().min(1).max(4_000).optional(),
    index: z.number().int().positive().optional(),
    revision: z.number().int().positive().optional(),
    embedImages: z.boolean().default(true),
    maxPendingImages: z.number().int().min(0).max(80).default(40),
  })
  .strict();

export const PageCommandSchema = z.discriminatedUnion("type", [
  ClassifyTargetCommandSchema,
  GetVisionMasksCommandSchema,
  GetVisualMarksCommandSchema,
  ValidatePasswordTargetCommandSchema,
  MonitorObserveCommandSchema,
  SnapshotCommandSchema,
  ClickCommandSchema,
  ClickAtCommandSchema,
  ResolveClickAtCommandSchema,
  InputCommandSchema,
  PressKeyCommandSchema,
  SendKeysCommandSchema,
  CdpScrollCommandSchema,
  CdpBatchCommandSchema,
  SelectOptionCommandSchema,
  HoverCommandSchema,
  HoverAtCommandSchema,
  CheckCommandSchema,
  DragCommandSchema,
  DragPathCommandSchema,
  PrepareUploadTargetCommandSchema,
  ReleaseUploadTargetCommandSchema,
  UploadFilesCommandSchema,
  ScrollCommandSchema,
  GetElementTextCommandSchema,
  GetElementRectCommandSchema,
  PointerCueCommandSchema,
  VerifyElementHitCommandSchema,
  VerifyElementFocusCommandSchema,
  ObserveClickDiffCommandSchema,
  GetPageTextCommandSchema,
  ResolveTextCommandSchema,
  GetPageHtmlCommandSchema,
  ExtractReadableContentCommandSchema,
  GetMouseActivityCommandSchema,
  ResolveTextQuoteCommandSchema,
  RetainPageResourceCommandSchema,
  ReleasePageResourceCommandSchema,
  ResolveAnnotationTargetCommandSchema,
  RenderPageAnnotationsCommandSchema,
  RenderReadingAidCommandSchema,
  ClearReadingAidCommandSchema,
  RevealResearchAnchorCommandSchema,
  WaitCommandSchema,
  WaitForCommandSchema,
  StorageCommandSchema,
  AddElementCommandSchema,
  AddHtmlCommandSchema,
  RemoveElementCommandSchema,
  SetStyleCommandSchema,
  InjectCssCommandSchema,
  CreateUiCommandSchema,
  CleanupModificationsCommandSchema,
  NetworkLogCommandSchema,
  ReplayObservedGetCommandSchema,
  VerifyCodeCommandSchema,
  CloseVerificationCommandSchema,
  ScrollVerificationCommandSchema,
  ManagePageAutomationsCommandSchema,
  ManageLifecycleHooksCommandSchema,
  ManageSkillRecordingCommandSchema,
  BatchActionsCommandSchema,
  GuideOverlayCommandSchema,
  ExclusiveControlCommandSchema,
]);

export type BatchActionStep = z.infer<typeof BatchActionStepSchema>;
export type BatchActionsCommand = z.infer<typeof BatchActionsCommandSchema>;
export type CdpBatchStep = z.infer<typeof CdpBatchStepSchema>;
export type CdpBatchCommand = z.infer<typeof CdpBatchCommandSchema>;
export type SendKeysCommand = z.infer<typeof SendKeysCommandSchema>;
export type CdpScrollCommand = z.infer<typeof CdpScrollCommandSchema>;

export type ClickCommand = Omit<z.input<typeof ClickCommandSchema>, "type">;
export type ClickAtCommand = Omit<z.infer<typeof ClickAtCommandSchema>, "type">;
export type ResolveClickAtCommand = z.infer<typeof ResolveClickAtCommandSchema>;
export type ClickAtTargetResolution = z.infer<typeof ClickAtTargetResolutionSchema>;
export type InputCommand = Omit<z.infer<typeof InputCommandSchema>, "type">;
export type DragCommand = Omit<z.infer<typeof DragCommandSchema>, "type">;
export type DragPathCommand = Omit<z.infer<typeof DragPathCommandSchema>, "type">;
export type PageCommand = z.infer<typeof PageCommandSchema>;

export interface SnapshotNode {
  index: number;
  tag: string;
  role: string;
  name: string;
  value?: string;
  type?: string;
  placeholder?: string;
  checked?: boolean | "mixed";
  current?: string;
  options?: string[];
  disabled?: boolean;
  invalid?: boolean;
  error?: string;
  frameBoundary?: boolean;
  scrollable?: true;
}

export interface PageSnapshotObservedApi {
  networkId: string;
  method: string;
  path: string;
  status: number;
  arrayPath?: string;
  itemCount?: number;
  itemKeys?: string[];
}

export interface PageSnapshotSurfaceMetrics {
  domCoverage: number;
  hasCanvas: boolean;
  domSignature: string;
}

export interface PageSnapshot {
  documentId: string;
  revision: number;
  url: string;
  title: string;
  truncated: boolean;
  alerts?: string[];
  observedJsonApis?: PageSnapshotObservedApi[];
  /** Lightweight visual/DOM surface summary (< 120 bytes) for hybrid vision-stream routers. */
  surfaceMetrics?: PageSnapshotSurfaceMetrics;
  /** Compact reading-order outline interleaving headings, visible text, and [idx] controls. */
  outline?: string;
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
