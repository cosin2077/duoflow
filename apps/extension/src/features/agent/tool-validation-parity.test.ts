import { createHash } from "node:crypto";
import vm from "node:vm";
import {
  ToolValidationError,
  validateToolArguments,
  validateToolParameterSchema,
} from "@web-assist/contracts";
import { describe, expect, it } from "vitest";
import { tryReadUpstreamFile } from "../../../../../scripts/upstream-snapshot.mjs";
import { validateFunctionSource } from "./tool-validation";

const source = (
  await tryReadUpstreamFile(
    "userscript/tampermonkey.web-assist.js",
    process.cwd(),
    "8dcf9eecec288abcf55e9ce8f3055e094d0535aa",
  )
)?.toString("utf8");
function fixedFunction(name: string) {
  if (!source) throw Error(`Pinned ${name} missing`);
  const start = source.indexOf(`  function ${name}(`);
  const end = source.indexOf("\n  }", start) + 4;
  if (start < 0 || end < 4) throw Error(`Pinned ${name} missing`);
  return source.slice(start, end);
}
const start = source ? source.indexOf("  const TOOL_SCHEMA_TYPES =") : -1;
const end = source ? source.indexOf("\n  function customToolDef(", start) : -1;
const region = source ? source.slice(start, end) : "";
const parserStart = source ? source.indexOf("  const JS_SYNTAX_PARSER =") : -1;
const parserEnd = source ? source.indexOf("  function parseJavaScriptSyntax", parserStart) : -1;
const oracle = (
  source
    ? vm.runInNewContext(
        `${source.slice(parserStart, parserEnd)}\n${fixedFunction("parseJavaScriptSyntax")}\n${["isAppsRecord", "hasAppsOwn", "isAppsJsonValue", "appsJsonIdentity"].map(fixedFunction).join("\n")}\n${region}\n({schema: validateToolParameterSchema, arguments: validateToolArguments, syntax: source=>parseJavaScriptSyntax(source,{functionExpression:true})})`,
        {
          extensionError: (code: string, message: string) =>
            Object.assign(new Error(message), { code }),
        },
      )
    : undefined
) as {
  schema(schema: unknown): void;
  arguments(args: unknown, schema: Record<string, unknown>): void;
  syntax(source: string): void;
};
function outcome(action: () => unknown) {
  try {
    action();
    return { valid: true };
  } catch (error) {
    return { valid: false, code: (error as { code?: string }).code };
  }
}
function root(schema: unknown): Record<string, unknown> {
  return {
    type: "object",
    properties: { value: schema },
    required: ["value"],
    additionalProperties: false,
  };
}
describe.skipIf(!source)("fixed 0.78.13 Script and Tool validation", () => {
  it("pins the entire shared schema validation source", () =>
    expect(createHash("sha256").update(region).digest("hex")).toBe(
      "bbb6f1a918ef7bc8e9a3776e1943689e91be7cdb1ca2a991fb68149b9e4a6380",
    ));
  const schemas = [
    root({ type: "number", minimum: -4, maximum: 2, multipleOf: 0.1 }),
    root({ type: ["string", "null"], pattern: "^[a-z]+$" }),
    root({ anyOf: [{ type: "integer" }, { type: "null" }] }),
    root({ oneOf: [{ type: "integer" }, { type: "number" }] }),
    root({ allOf: [{ type: "number" }, { not: { const: 2 } }] }),
    root({ type: "array", items: { type: "number" }, uniqueItems: true, minItems: 1, maxItems: 3 }),
    root({
      type: "object",
      properties: { id: { type: "string" } },
      additionalProperties: { type: "number" },
      minProperties: 1,
      maxProperties: 2,
    }),
    root(true),
    root(false),
    { ...root({ $ref: "#/$defs/value" }), $defs: { value: { type: "string" } } },
    root({
      type: "string",
      default: "a",
      examples: ["b"],
      title: "Fixture",
      description: "Fixture",
    }),
    root({ enum: [{ a: 1, b: 2 }], const: { b: 2, a: 1 } }),
    {},
    { type: "array" },
    root({ type: [] }),
    root({ type: ["string", "string"] }),
    root({ type: "date" }),
    root({ format: "email" }),
    root({ required: ["value", "value"] }),
    root({ additionalProperties: 3 }),
    root({ items: [] }),
    root({ not: null }),
    root({ anyOf: [] }),
    root({ oneOf: Array.from({ length: 51 }, () => true) }),
    root({ allOf: "invalid" }),
    root({ enum: [] }),
    root({ enum: [undefined] }),
    root({ const: Infinity }),
    root({ minimum: Infinity }),
    root({ maximum: "2" }),
    root({ exclusiveMinimum: null }),
    root({ multipleOf: 0 }),
    root({ minLength: -1 }),
    root({ maxLength: 1.1 }),
    root({ minItems: 4, maxItems: 2 }),
    root({ minProperties: 2, maxProperties: 1 }),
    root({ minimum: 2, maximum: 1 }),
    root({ uniqueItems: 1 }),
    root({ pattern: "[" }),
    root({ pattern: "x".repeat(2001) }),
    root({ $ref: "https://fixture.test/schema" }),
    root({ $ref: "#/$defs/missing" }),
    root({ properties: [] }),
    root({ $defs: null }),
    root({ definitions: { v: 3 } }),
  ];
  it.each(schemas.map((schema, index) => ({ schema, index })))(
    "matches schema acceptance $index",
    ({ schema }) =>
      expect(outcome(() => validateToolParameterSchema(schema))).toEqual(
        outcome(() => oracle.schema(schema)),
      ),
  );
  const argumentCases: Array<{ name: string; schema: Record<string, unknown>; value: unknown }> =
    [];
  const add = (name: string, schema: unknown, values: unknown[]) => {
    for (const [index, value] of values.entries())
      argumentCases.push({ name: `${name}-${index}`, schema: root(schema), value: { value } });
  };
  add("number", { type: "number", minimum: -2, maximum: 2, multipleOf: 0.1 }, [
    -2,
    -0.3,
    0,
    1.2,
    2,
    2.1,
    "1",
    null,
  ]);
  add(
    "integer",
    { type: "integer", exclusiveMinimum: -1, exclusiveMaximum: 3 },
    [-1, 0, 2, 3, 0.5],
  );
  add("nullable", { type: ["string", "null"], pattern: "^[a-z]+$", minLength: 1, maxLength: 3 }, [
    null,
    "a",
    "abcd",
    "",
    2,
    "1",
  ]);
  add("unicode", { type: "string", minLength: 1, maxLength: 1 }, ["😀", "ab", ""]);
  add(
    "array",
    { type: "array", items: { type: "integer" }, minItems: 1, maxItems: 2, uniqueItems: true },
    [[], [1], [1, 2], [1, 1], [1, 2, 3], ["1"]],
  );
  add(
    "object",
    {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
      minProperties: 1,
      maxProperties: 2,
    },
    [{}, { id: "a" }, { id: 2 }, { id: "a", extra: 1 }],
  );
  add("additional", { type: "object", additionalProperties: { type: "number" } }, [
    { a: 1 },
    { a: "bad" },
    {},
  ]);
  add("anyOf", { anyOf: [{ const: "a" }, { type: "integer", minimum: 2 }] }, ["a", 2, 1, "b"]);
  add("oneOf", { oneOf: [{ type: "integer" }, { type: "number" }] }, [1, 1.5, "1"]);
  add("allOf", { allOf: [{ type: "number" }, { not: { const: 2 } }] }, [1, 2, "1"]);
  add("enum", { enum: [{ a: 1, b: 2 }], const: { b: 2, a: 1 } }, [
    { b: 2, a: 1 },
    { a: 1, b: 3 },
  ]);
  add("boolean", true, [null, 1, "a"]);
  add("false", false, [null, 1]);
  const refs = {
    ...root({ $ref: "#/$defs/a~1b~0c", maxLength: 2 }),
    $defs: { "a/b~c": { type: "string" } },
  };
  const combinationRef = {
    ...root({ $ref: "#/$defs/choice/anyOf/0" }),
    $defs: { choice: { anyOf: [{ type: "string" }, { type: "null" }] } },
  };
  for (const value of ["a", null, 1])
    argumentCases.push({ name: `array-ref-${value}`, schema: combinationRef, value: { value } });
  for (const value of ["a", "abc", 1])
    argumentCases.push({ name: `ref-${value}`, schema: refs, value: { value } });
  for (const value of [{}, { value: 1, extra: 2 }, { value: NaN }, { value: undefined }, null, []])
    argumentCases.push({
      name: `root-${argumentCases.length}`,
      schema: root({ type: "number" }),
      value,
    });
  it.each(argumentCases)("matches argument result $name", ({ schema, value }) =>
    expect(outcome(() => validateToolArguments(value, schema))).toEqual(
      outcome(() => oracle.arguments(value, schema)),
    ),
  );
  it("does not inject defaults or coerce arguments", () => {
    const value = { value: "abc" };
    const schema = {
      ...root({ type: "string", default: "other" }),
      properties: {
        value: { type: "string", default: "other" },
        missing: { type: "number", default: 2 },
      },
    };
    const before = JSON.stringify(value);
    validateToolArguments(value, schema);
    expect(JSON.stringify(value)).toBe(before);
  });
  it("bounds recursive references and rejects unknown keywords before input handling", () => {
    const schema = {
      type: "object",
      properties: { value: { $ref: "#/$defs/recursive" } },
      $defs: { recursive: { $ref: "#/$defs/recursive" } },
    };
    expect(() => validateToolArguments({ value: 1 }, schema)).toThrow(ToolValidationError);
    expect(() => validateToolArguments({}, root({ format: "uri" }))).toThrow("关键字");
  });
  it.each([
    "async(args)=>({ok:true})",
    "function(args){return args;}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: fixture holds agent source text verbatim.
    "/*before*/ (async(args)=>{return `nested ${`value ${args.id}`}`}) // after",
    "async()=>{} // end",
    "(()=>{globalThis.validationWasEvaluated=true;return ()=>1})()",
    "(()=>{},()=>{})",
    "async()=>{",
    "[正文已省略]",
    "[历史正文已省略：source]",
  ])("validates exact function-expression syntax without evaluation: %s", (text) => {
    if (text.startsWith("[")) {
      expect(outcome(() => validateFunctionSource(text))).toEqual({
        valid: false,
        code: "source_omitted",
      });
      return;
    }
    expect(outcome(() => validateFunctionSource(text))).toEqual(outcome(() => oracle.syntax(text)));
    expect(Reflect.get(globalThis, "validationWasEvaluated")).toBeUndefined();
  });
});

it("bounds cyclic alternatives while retaining productive recursive input schemas", () => {
  const circular = {
    type: "object",
    properties: { value: { $ref: "#/$defs/node" } },
    $defs: { node: { anyOf: [{ $ref: "#/$defs/node" }, { $ref: "#/$defs/node" }] } },
  };
  const began = performance.now();
  expect(() => validateToolArguments({ value: 0 }, circular)).toThrow(ToolValidationError);
  expect(performance.now() - began).toBeLessThan(250);
  const linked = {
    type: "object",
    properties: { value: { $ref: "#/$defs/node" } },
    $defs: {
      node: {
        anyOf: [
          { type: "null" },
          {
            type: "object",
            properties: { value: { type: "integer" }, next: { $ref: "#/$defs/node" } },
            required: ["value", "next"],
            additionalProperties: false,
          },
        ],
      },
    },
  };
  expect(() =>
    validateToolArguments({ value: { value: 1, next: { value: 2, next: null } } }, linked),
  ).not.toThrow();
  const fallback = {
    type: "object",
    properties: { value: { $ref: "#/$defs/node" } },
    $defs: { node: { anyOf: [{ $ref: "#/$defs/node" }, { type: "number" }] } },
  };
  expect(() => validateToolArguments({ value: 1 }, fallback)).not.toThrow();
});

it("memoizes acyclic alternatives and fails explicitly at the total work budget", () => {
  const defs: Record<string, unknown> = {};
  for (let index = 0; index < 24; index++)
    defs[`n${index}`] =
      index === 23
        ? { type: "string" }
        : { anyOf: [{ $ref: `#/$defs/n${index + 1}` }, { $ref: `#/$defs/n${index + 1}` }] };
  const began = performance.now();
  expect(() =>
    validateToolArguments(
      { value: 1 },
      { type: "object", properties: { value: { $ref: "#/$defs/n0" } }, $defs: defs },
    ),
  ).toThrow(ToolValidationError);
  expect(performance.now() - began).toBeLessThan(250);
  expect(() =>
    validateToolArguments(
      { value: Array.from({ length: 100001 }, (_, i) => i) },
      { type: "object", properties: { value: { type: "array", items: { type: "integer" } } } },
    ),
  ).toThrow(expect.objectContaining({ code: "validation_budget_exceeded" }));
});

it("does not turn unresolved recursive not/oneOf into authorization or cache depth failures", () => {
  const negative = {
    type: "object",
    properties: { value: { $ref: "#/$defs/node" } },
    $defs: { node: { not: { $ref: "#/$defs/node" } } },
  };
  expect(() => validateToolArguments({ value: 1 }, negative)).toThrow(
    expect.objectContaining({ code: "schema_reference_cycle" }),
  );
  const ambiguous = {
    type: "object",
    properties: { value: { $ref: "#/$defs/node" } },
    $defs: { node: { oneOf: [{ $ref: "#/$defs/node" }, { type: "number" }] } },
  };
  expect(() => validateToolArguments({ value: 1 }, ambiguous)).toThrow(
    expect.objectContaining({ code: "schema_reference_cycle" }),
  );
  const defs: Record<string, unknown> = {};
  for (let i = 0; i < 70; i++)
    defs[`n${i}`] = i === 69 ? { type: "number" } : { $ref: `#/$defs/n${i + 1}` };
  for (const references of [
    ["n0", "n60"],
    ["n60", "n0"],
  ])
    expect(() =>
      validateToolArguments(
        { value: 0 },
        {
          type: "object",
          properties: { value: { anyOf: references.map((ref) => ({ $ref: `#/$defs/${ref}` })) } },
          $defs: defs,
        },
      ),
    ).not.toThrow();
});
