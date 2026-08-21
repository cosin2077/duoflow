import { ArtifactIdSchema, domainError } from "@web-assist/contracts";
import { parse as parseJavaScript } from "acorn";
import { type DefaultTreeAdapterMap, type ParserError, parse as parseHtml } from "parse5";
import { z } from "zod";

import type { ArtifactService, CreateArtifactInput, ResolvedArtifact } from "../artifacts/service";
import type { ToolRegistry } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

const CreateFileSchema = z
  .object({
    name: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(255),
    content: z.string().max(2_000_000),
  })
  .strict();
const VerifySchema = z.object({ artifactId: ArtifactIdSchema }).strict();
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
      errors.push(`${error.code} at ${error.startLine}:${error.startCol}`);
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
    parseJavaScript(source, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true });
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

export function registerFileTools(
  registry: ToolRegistry,
  artifacts: Pick<ArtifactService, "create" | "get">,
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
        "解析并检查 HTML 产物的结构与危险 URL",
        objectParameters({ artifactId: { type: "string" } }, ["artifactId"]),
        fileRead,
      ),
      async (call) => {
        const { artifactId } = VerifySchema.parse(call.arguments);
        const artifact = await requireArtifact(artifacts, artifactId);
        if (!/html/i.test(artifact.mimeType)) {
          throw domainError("INVALID_MESSAGE", "Artifact is not HTML");
        }
        return { observation: JSON.stringify(htmlVerification(await readBlobText(artifact.blob))) };
      },
    )
    .register(
      defineTool(
        "verify_js",
        "只解析不执行 JavaScript 产物并报告语法错误",
        objectParameters({ artifactId: { type: "string" } }, ["artifactId"]),
        fileRead,
      ),
      async (call) => {
        const { artifactId } = VerifySchema.parse(call.arguments);
        const artifact = await requireArtifact(artifacts, artifactId);
        if (
          !/(?:javascript|ecmascript)/i.test(artifact.mimeType) &&
          !/\.m?js$/i.test(artifact.name ?? "")
        ) {
          throw domainError("INVALID_MESSAGE", "Artifact is not JavaScript");
        }
        return { observation: JSON.stringify(jsVerification(await readBlobText(artifact.blob))) };
      },
    );
}
