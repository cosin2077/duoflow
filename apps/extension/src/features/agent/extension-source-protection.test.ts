import { describe, expect, it } from "vitest";
import { ExtensionSourceProtection } from "./extension-source-protection";

const secret = "fixture-private-value";
describe("extension source protection", () => {
  it.each([
    `async () => { const token = '${secret}'; return token; }`,
    `async () => ({ ["api" + "Key"]: '${secret}', authorization: 'Bearer ${secret}' })`,
    `async () => { let t; const obj = {}; obj.password = '${secret}'; return obj; }`,
    `async () => ({ [\`token\`]: '${secret}' })`,
    `async () => { const token=\`${secret}\`;return '${secret}'; }`,
    `async () => { const token='${secret}'; return \`prefix ${secret}\`; }`,
    `async () => { const token='${secret}'; /* ordinary ${secret} */ return 1; }`,
    `async () => { const headers = new Headers(); headers.set('Authorization', '${secret}'); }`,
    `async () => { const password = \`a\${'${secret}'}\`; return password; }`,
    `async () => { /* token=${secret} */ return 1; }`,
    `async () => { const \\u0074oken = '${secret}'; return token; }`,
  ])("masks credentials and roundtrips exact tokens: %s", (source) => {
    const protection = new ExtensionSourceProtection();
    const view = protection.source(source, "tool:a", "r1");
    expect(view.source).not.toContain(secret);
    expect(
      protection.restoreSource(view.source, source, "tool:a", "r1", view.sourceEditToken),
    ).toBe(source);
  });
  it("preserves ordinary logic and rejects stale, copied, missing, and unknown markers", () => {
    const protection = new ExtensionSourceProtection();
    const source = `async args => { const token='${secret}'; return args.value + 1; }`;
    const view = protection.source(source, "a", "1");
    const edit = view.source.replace("+ 1", "+ 2");
    expect(protection.restoreSource(edit, source, "a", "1", view.sourceEditToken)).toContain("+ 2");
    for (const [resource, revision, original] of [
      ["b", "1", source],
      ["a", "2", source],
      ["a", "1", source + " "],
    ]) {
      expect(() =>
        protection.restoreSource(
          edit,
          original ?? "",
          resource ?? "",
          revision ?? "",
          view.sourceEditToken,
        ),
      ).toThrow("版本");
    }
    expect(() =>
      protection.restoreSource(view.source + view.source, source, "a", "1", view.sourceEditToken),
    ).toThrow("一次");
    expect(() =>
      protection.restoreSource("async()=>1", source, "a", "1", view.sourceEditToken),
    ).toThrow("一次");
    expect(() => protection.restoreSource(view.source, source, "a", "1")).toThrow("token");
  });
  it("masks schema defaults, numeric/array values, descriptions and repeated known credentials", () => {
    const protection = new ExtensionSourceProtection();
    const schema = {
      type: "object",
      properties: {
        token: { type: "string", default: secret, enum: [secret] },
        password: { const: 42 },
        normal: { description: `Use ${secret}`, default: "business-value" },
      },
    };
    const view = protection.json(schema, "schema:a", "r1", [secret]);
    expect(JSON.stringify(view.value)).not.toContain(secret);
    expect(JSON.stringify(view.value)).toContain("business-value");
    expect(protection.restoreJson(view.value, schema, "schema:a", "r1", view.editToken)).toEqual(
      schema,
    );
  });
  it.each([
    "async args=>({[args.key]:'fixture-secret'})",
    "async args=>{const o={};o[args.key]='fixture-secret';return o}",
  ])("fails closed for unresolved computed write keys", (source) => {
    expect(() => new ExtensionSourceProtection().source(source, "dynamic", "1")).toThrow("动态");
  });
  it("does not evaluate code; malformed source and expired views fail closed", () => {
    let time = 1;
    const protection = new ExtensionSourceProtection(() => time);
    expect(() => protection.source("async () => {", "a", "1")).toThrow("不会返回");
    const source = `async()=>{const secret='${secret}';return secret}`;
    const view = protection.source(source, "a", "1");
    time += 31 * 60_000;
    expect(() =>
      protection.restoreSource(view.source, source, "a", "1", view.sourceEditToken),
    ).toThrow("过期");
  });
});

it("masks credential arrays and objects in schema value trees while preserving schema structure", () => {
  const protector = new ExtensionSourceProtection();
  const original = {
    type: "object",
    properties: { token: { type: "string", default: "fixture-value" } },
    default: {
      token: ["fixture-array-private"],
      password: { value: "fixture-object-private" },
      count: 2,
    },
  };
  const view = protector.json(original, "schema:fixture", "revision");
  const visible = JSON.stringify(view.value);
  expect(visible).not.toContain("fixture-array-private");
  expect(visible).not.toContain("fixture-object-private");
  expect(visible).toContain('"type":"string"');
  expect(visible).toContain('"count":2');
  expect(
    protector.restoreJson(view.value, original, "schema:fixture", "revision", view.editToken),
  ).toEqual(original);
});

it("protects anonymous function expressions and roundtrips offsets with trailing comments", () => {
  const protection = new ExtensionSourceProtection();
  const original =
    "/* first */ function(args){const token='fixture-expression-private';return args.value;} // last";
  const got = protection.source(original, "tool:fixture", "revision");
  expect(got.source).not.toContain("fixture-expression-private");
  expect(got.source).toContain("// last");
  const edited = got.source.replace("args.value", "args.value+1");
  expect(
    protection.restoreSource(edited, original, "tool:fixture", "revision", got.sourceEditToken),
  ).toBe(original.replace("args.value", "args.value+1"));
});
