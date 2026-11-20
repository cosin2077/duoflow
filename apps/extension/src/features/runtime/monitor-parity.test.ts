import { runInNewContext } from "node:vm";
import type { MonitorCondition, MonitorObservation } from "@web-assist/contracts";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { tryReadUpstreamFile } from "../../../../../scripts/upstream-snapshot.mjs";
import { evaluateMonitorCondition } from "./monitor-condition";

const source = (await tryReadUpstreamFile())?.toString("utf8") ?? "";
let upstream = {} as {
  parseNumber(value: string): number | null;
  matches(
    condition: MonitorCondition,
    observation: { valid: boolean; value: string | number | boolean },
    baseline?: { value: string | number | boolean },
  ): boolean;
};
if (source) {
  const ast = ts.createSourceFile(
    "upstream.js",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  let factory = "";
  const find = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "createMonitorRuntime")
      factory = node.getText(ast);
    else ts.forEachChild(node, find);
  };
  find(ast);
  const boundary = factory.indexOf("    async function requireTask(");
  if (boundary < 0) throw new Error("monitor helper boundary missing");
  upstream = runInNewContext(
    `${factory.slice(0, boundary)} return { parseNumber, compareNumericCondition, matches }; } createMonitorRuntime({getUrl:()=>"https://example.test"});`,
    { URL, document: null },
  ) as typeof upstream;
}
const observation = (text: string): MonitorObservation => ({
  at: 1,
  url: "https://example.test",
  valid: true,
  exists: true,
  visible: true,
  clickable: false,
  text,
});
describe.skipIf(!source)("fixed upstream monitor condition differential", () => {
  it.each([
    [{ kind: "number", op: "gte", value: 100 }, "100", "90"],
    [{ kind: "number", op: "lt", value: -1 }, "-2", "0"],
    [{ kind: "delta", op: "eq", value: 0.2 }, "0.3", "0.1"],
    [{ kind: "percent", op: "eq", value: 200 }, "0.3", "0.1"],
    [{ kind: "percent", op: "gte", value: 50 }, "-5", "-10"],
    [{ kind: "text", op: "changed" }, "new", "old"],
    [{ kind: "text", op: "includes", value: "bar" }, "foo bar", "foo"],
  ] as const)("matches %j", (condition, current, base) => {
    const numeric = condition.kind !== "text";
    const actual = evaluateMonitorCondition(condition, observation(current), observation(base));
    const expected = upstream.matches(
      condition,
      { valid: true, value: numeric ? (upstream.parseNumber(current) ?? 0) : current },
      { value: numeric ? (upstream.parseNumber(base) ?? 0) : base },
    );
    expect(actual).toBe(expected);
  });
});
