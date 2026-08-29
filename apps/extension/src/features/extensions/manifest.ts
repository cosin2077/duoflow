import {
  canonicalSha256Digest,
  type PageProvidedTool,
  type PageToolCapabilityManifest,
  PageToolCapabilityManifestSchema,
  type ToolDefinition,
  ToolDefinitionSchema,
} from "@web-assist/contracts";

export function parsePageToolManifest(input: unknown): PageToolCapabilityManifest {
  return PageToolCapabilityManifestSchema.parse(input);
}

export function pageToolManifestDigest(input: unknown): Promise<string> {
  return canonicalSha256Digest(parsePageToolManifest(input));
}

export function pageToolDefinition(tool: PageProvidedTool): ToolDefinition {
  const manifest = parsePageToolManifest(tool.manifest);
  const externalWrite =
    manifest.dom === "write" || manifest.storage === "write" || manifest.connectOrigins.length > 0;
  return ToolDefinitionSchema.parse({
    name: tool.name,
    description: `[页面提供] ${tool.description}`,
    parameters: tool.parameters,
    capability: {
      scope: "page",
      effect: externalWrite ? "external-write" : "read",
      risk: "critical",
      executor: "page",
      replay: "never",
      permissions: manifest.connectOrigins,
    },
    runtime: {
      outputTrust: "page",
      timeoutMs: manifest.timeoutMs,
      surfaces: manifest.surfaces,
    },
  });
}
