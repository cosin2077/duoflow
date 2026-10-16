import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { sanitizeToolSchema } from "@web-assist/agent-core";
import { describe, expect, it } from "vitest";

// Built-in tool schemas must only use keywords accepted by the tool parameter
// validator (userscript parity); e.g. `format` is rejected at registration
// ("parameters.properties.url.format 不支持此关键字").
const FORBIDDEN =
  /\b(format|contentEncoding|contentMediaType|nullable|patternProperties|propertyNames|prefixItems|dependentRequired)\s*:\s*["'\dtf]/u;
const SCHEMA_CONTEXT = /\btype\s*:\s*"(string|number|integer|object|array|boolean)"/u;

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name) ? [path] : [];
  });
}

describe("built-in tool schema keywords", () => {
  it("does not use JSON-schema keywords the tool validator rejects", () => {
    const offenders = sources(join(__dirname, ".."))
      .concat(sources(join(__dirname, "../../features/browser-control")))
      .flatMap((file) =>
        readFileSync(file, "utf8")
          .split("\n")
          .map((line, index) => ({ file, line, index }))
          .filter(({ line }) => SCHEMA_CONTEXT.test(line) && FORBIDDEN.test(line)),
      )
      .map(({ file, index, line }) => `${file}:${index + 1}: ${line.trim()}`);
    expect(offenders).toEqual([]);
  });

  it("strips annotation keywords before sending tools to a provider", () => {
    expect(
      sanitizeToolSchema({
        type: "object",
        properties: { url: { type: "string", format: "uri" }, format: { type: "string" } },
      }),
    ).toEqual({
      type: "object",
      properties: { url: { type: "string" }, format: { type: "string" } },
    });
  });
});
