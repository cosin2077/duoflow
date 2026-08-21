import {
  type ToolCapability,
  type ToolDefinition,
  ToolDefinitionSchema,
} from "@web-assist/contracts";

export function defineTool(
  name: string,
  description: string,
  parameters: Record<string, unknown>,
  capability: Omit<ToolCapability, "permissions"> & { permissions: readonly string[] },
): ToolDefinition {
  return ToolDefinitionSchema.parse({
    name,
    description,
    parameters,
    capability: { ...capability, permissions: [...capability.permissions] },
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
