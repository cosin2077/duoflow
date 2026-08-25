import { ArtifactIdSchema, domainError, type PageTarget } from "@web-assist/contracts";
import { parse as parseJavaScript } from "acorn";
import { type DefaultTreeAdapterMap, type ParserError, parse as parseHtml } from "parse5";
import { z } from "zod";

import type { ArtifactService, CreateArtifactInput, ResolvedArtifact } from "../artifacts/service";
import type { CdpLease } from "../page-control/cdp/controller";
import type { ToolRegistry } from "../tools/registry";
import type { PageCommandSender } from "./page-tools";
import { defineTool, objectParameters } from "./tool-definition";

const CreateFileSchema = z
  .object({
    name: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(255),
    content: z.string().max(2_000_000),
  })
  .strict();
const VerifySchema = z
  .object({
    artifactId: ArtifactIdSchema,
    timeout: z.number().int().min(500).max(10_000).default(3_000),
  })
  .strict();
const VerifyHtmlSchema = VerifySchema.extend({ visual: z.boolean().default(false) }).strict();
const SandboxVerificationSchema = z
  .object({
    errors: z.array(
      z
        .object({
          type: z.enum(["js-error", "unhandledrejection", "console-error", "resource-error"]),
          severity: z.enum(["error", "warning"]),
          message: z.string(),
        })
        .strict(),
    ),
    timedOut: z.boolean(),
    preview: z
      .object({
        id: z.string().min(1),
        rect: z
          .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
          .strict(),
      })
      .strict()
      .optional(),
  })
  .strict();
const ScreenshotResultSchema = z.object({ data: z.string().min(1) }).passthrough();
const fileWrite = {
  scope: "local",
  effect: "reversible-write",
  risk: "medium",
  executor: "background",
  replay: "reconcile",
  permissions: ["storage"],
} as const;
const fileRead = { ...fileWrite, effect: "read", risk: "low", replay: "safe" } as const;

async function requireArtifact(
  artifacts: Pick<ArtifactService, "get">,
  artifactId: string,
): Promise<ResolvedArtifact> {
  const artifact = await artifacts.get(ArtifactIdSchema.parse(artifactId));
  if (!artifact) throw domainError("NOT_FOUND", "Artifact not found");
  return artifact;
}

function htmlVerification(source: string): {
  valid: boolean;
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  const document = parseHtml(source, {
    onParseError(error: ParserError) {
      warnings.push(`${error.code} at ${error.startLine}:${error.startCol}`);
    },
  });
  const walk = (node: DefaultTreeAdapterMap["node"]): void => {
    if ("attrs" in node) {
      for (const attribute of node.attrs) {
        const name = attribute.name.toLowerCase();
        const value = attribute.value.trim();
        if (name.startsWith("on")) warnings.push(`Inline event attribute: ${name}`);
        if (["href", "src", "action"].includes(name) && /^javascript:/i.test(value)) {
          errors.push(`Unsafe JavaScript URL in ${name}`);
        }
      }
    }
    if ("childNodes" in node) for (const child of node.childNodes) walk(child);
  };
  walk(document);
  return { valid: errors.length === 0, errors, warnings };
}

function jsVerification(source: string): { valid: boolean; errors: string[] } {
  try {
    parseJavaScript(source, { ecmaVersion: "latest", sourceType: "script", allowHashBang: true });
    return { valid: true, errors: [] };
  } catch (error) {
    return {
      valid: false,
      errors: [error instanceof Error ? error.message : "JavaScript parse failed"],
    };
  }
}

function readBlobText(blob: Blob): Promise<string> {
  if (typeof blob.text === "function") return blob.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Artifact cannot be read"));
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.readAsText(blob);
  });
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export interface FileToolRuntimeDependencies {
  cdp: { acquire(tabId: number): Promise<Pick<CdpLease, "release" | "send">> };
  interpretScreenshot?: (input: {
    blob: Blob;
    question: string;
    signal: AbortSignal;
  }) => Promise<string | undefined>;
}

function requireTarget(target: PageTarget | undefined): PageTarget & { documentId: string } {
  if (!target?.documentId) throw domainError("STALE_TARGET", "The target document is not bound");
  return { ...target, documentId: target.documentId };
}

export function registerFileTools(
  registry: ToolRegistry,
  artifacts: Pick<ArtifactService, "create" | "get">,
  send: PageCommandSender,
  dependencies: FileToolRuntimeDependencies,
): ToolRegistry {
  return registry
    .register(
      defineTool(
        "create_file",
        "创建文本文件产物并返回 Artifact ID",
        objectParameters(
          {
            name: { type: "string", maxLength: 255 },
            mimeType: { type: "string", maxLength: 255 },
            content: { type: "string", maxLength: 2_000_000 },
          },
          ["name", "mimeType", "content"],
        ),
        fileWrite,
      ),
      async (call) => {
        const input = CreateFileSchema.parse(call.arguments);
        const createInput: CreateArtifactInput = {
          kind: "file",
          name: input.name,
          mimeType: input.mimeType,
          blob: new Blob([input.content], { type: input.mimeType }),
        };
        const artifact = await artifacts.create(createInput);
        return { observation: `文件已保存为产物 ${artifact.id}`, artifactIds: [artifact.id] };
      },
    )
    .register(
      defineTool(
        "verify_html",
        "静态检查 HTML 产物，并在唯一源 sandbox 中捕获运行时与资源错误",
        objectParameters(
          {
            artifactId: { type: "string" },
            timeout: { type: "integer", minimum: 500, maximum: 10_000, default: 3_000 },
            visual: { type: "boolean", default: false },
          },
          ["artifactId"],
        ),
        fileRead,
      ),
      async (call, context) => {
        const { artifactId, timeout, visual } = VerifyHtmlSchema.parse(call.arguments);
        const artifact = await requireArtifact(artifacts, artifactId);
        if (!/html/i.test(artifact.mimeType)) {
          throw domainError("INVALID_MESSAGE", "Artifact is not HTML");
        }
        const source = await readBlobText(artifact.blob);
        const staticResult = htmlVerification(source);
        const runtimeResult = staticResult.valid
          ? SandboxVerificationSchema.parse(
              await send(requireTarget(context.target), {
                type: "verifyCode",
                kind: "html",
                source,
                timeout,
                visual,
              }),
            )
          : undefined;
        const runtimeErrors =
          runtimeResult?.errors
            .filter(({ severity }) => severity === "error")
            .map(({ message }) => message) ?? [];
        const runtimeWarnings =
          runtimeResult?.errors
            .filter(({ severity }) => severity === "warning")
            .map(({ message }) => message) ?? [];
        const errors = [
          ...staticResult.errors,
          ...runtimeErrors,
          ...(runtimeResult?.timedOut ? ["Sandbox verification timed out"] : []),
          ...(visual && runtimeResult?.preview === undefined
            ? ["Visual preview was not created"]
            : []),
        ];
        let visualArtifact: Awaited<ReturnType<typeof artifacts.create>> | undefined;
        let interpretation: string | undefined;
        if (runtimeResult?.preview !== undefined) {
          const target = requireTarget(context.target);
          let lease: Pick<CdpLease, "release" | "send"> | undefined;
          try {
            lease = await dependencies.cdp.acquire(target.tabId);
            const screenshot = ScreenshotResultSchema.parse(
              await lease.send("Page.captureScreenshot", {
                format: "png",
                captureBeyondViewport: false,
                clip: { ...runtimeResult.preview.rect, scale: 1 },
              }),
            );
            const blob = new Blob([decodeBase64(screenshot.data)], { type: "image/png" });
            visualArtifact = await artifacts.create({
              kind: "screenshot",
              mimeType: "image/png",
              name: "html-verification.png",
              blob,
            });
            interpretation = await dependencies.interpretScreenshot?.({
              blob,
              question:
                "检查待交付 HTML 的渲染结果：是否空白、错乱、遮挡或布局断裂，并概括主要可见区块。",
              signal: AbortSignal.timeout(60_000),
            });
          } finally {
            lease?.release();
            await send(target, { type: "closeVerification", id: runtimeResult.preview.id });
          }
        }
        return {
          observation: JSON.stringify({
            valid: errors.length === 0,
            errors,
            warnings: [...staticResult.warnings, ...runtimeWarnings],
            ...(runtimeResult === undefined ? {} : { runtime: runtimeResult }),
            ...(visualArtifact === undefined ? {} : { visualArtifactId: visualArtifact.id }),
            ...(interpretation === undefined ? {} : { interpretation }),
          }),
          ...(visualArtifact === undefined ? {} : { artifactIds: [visualArtifact.id] }),
          ...(visualArtifact === undefined
            ? {}
            : { modelArtifactIds: interpretation === undefined ? [visualArtifact.id] : [] }),
        };
      },
    )
    .register(
      defineTool(
        "verify_js",
        "静态解析 JavaScript 产物，并在唯一源 sandbox 中捕获运行时异常",
        objectParameters(
          {
            artifactId: { type: "string" },
            timeout: { type: "integer", minimum: 500, maximum: 10_000, default: 3_000 },
          },
          ["artifactId"],
        ),
        fileRead,
      ),
      async (call, context) => {
        const { artifactId, timeout } = VerifySchema.parse(call.arguments);
        const artifact = await requireArtifact(artifacts, artifactId);
        if (
          !/(?:javascript|ecmascript)/i.test(artifact.mimeType) &&
          !/\.m?js$/i.test(artifact.name ?? "")
        ) {
          throw domainError("INVALID_MESSAGE", "Artifact is not JavaScript");
        }
        const source = await readBlobText(artifact.blob);
        const staticResult = jsVerification(source);
        const runtime = staticResult.valid
          ? SandboxVerificationSchema.parse(
              await send(requireTarget(context.target), {
                type: "verifyCode",
                kind: "javascript",
                source,
                timeout,
                visual: false,
              }),
            )
          : undefined;
        const errors = [
          ...staticResult.errors,
          ...(runtime?.errors
            .filter(({ severity }) => severity === "error")
            .map(({ message }) => message) ?? []),
          ...(runtime?.timedOut ? ["Sandbox verification timed out"] : []),
        ];
        return {
          observation: JSON.stringify({
            valid: errors.length === 0,
            errors,
            ...(runtime === undefined ? {} : { runtime }),
          }),
        };
      },
    );
}
