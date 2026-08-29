import {
  type ToolCapability,
  type ToolDefinition,
  ToolDefinitionSchema,
  type ToolRuntimePolicy,
} from "@web-assist/contracts";

export function defineTool(
  name: string,
  description: string,
  parameters: Record<string, unknown>,
  policy: Omit<ToolCapability, "permissions"> & {
    permissions: readonly string[];
    runtime: Omit<ToolRuntimePolicy, "surfaces"> & {
      surfaces: readonly ToolRuntimePolicy["surfaces"][number][];
    };
  },
): ToolDefinition {
  const { runtime, ...capability } = policy;
  return ToolDefinitionSchema.parse({
    name,
    description,
    parameters,
    capability: { ...capability, permissions: [...capability.permissions] },
    runtime: { ...runtime, surfaces: [...runtime.surfaces] },
  });
}

export const emptyParameters = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;

export function objectParameters(
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> {
  return {
    type: "object",
    properties,
    ...(required.length === 0 ? {} : { required }),
    additionalProperties: false,
  };
}
