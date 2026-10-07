import { DomainErrorSchema, domainError, ToolValidationError } from "@web-assist/contracts";
import { parse } from "acorn";
import { z } from "zod";

export function validateFunctionSource(source: string): void {
  const text = source.trim();
  if (text === "[正文已省略]" || text.startsWith("[历史正文已省略："))
    throw new ToolValidationError(
      "source_omitted",
      "历史脱敏占位符不是原始源码，请提交完整函数表达式",
    );
  let ast: ReturnType<typeof parse>;
  try {
    ast = parse(`"use strict";\n(\n${text}\n)`, {
      ecmaVersion: "latest",
      sourceType: "script",
      locations: true,
    });
  } catch (error) {
    const location = (error as { loc?: { line?: number; column?: number } }).loc;
    throw new ToolValidationError(
      "js_syntax_error",
      `JS语法错误（${Math.max(1, (location?.line ?? 3) - 2)}:${(location?.column ?? 0) + 1}），请检查函数表达式`,
    );
  }
  const statement = ast.body[1];
  if (
    ast.body.length !== 2 ||
    statement?.type !== "ExpressionStatement" ||
    !["FunctionExpression", "ArrowFunctionExpression"].includes(statement.expression.type)
  )
    throw new ToolValidationError(
      "invalid_function_expression",
      "source/implementation必须直接是函数表达式，不能是IIFE、逗号表达式或顶层执行语句",
    );
}
export function toolValidationReport(error: unknown): { code: string; errors: string[] } {
  if (error instanceof ToolValidationError) return { code: error.code, errors: [error.message] };
  if (error instanceof z.ZodError)
    return {
      code: "invalid_configuration",
      errors: error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`),
    };
  const domain = DomainErrorSchema.safeParse(error);
  if (domain.success)
    return {
      code: String(domain.data.details?.validationCode ?? domain.data.code),
      errors: [domain.data.message],
    };
  return { code: "invalid_configuration", errors: ["静态校验失败，请检查字段与完整源码"] };
}
export function toolValidationFailure(error: unknown) {
  const domain = DomainErrorSchema.safeParse(error);
  if (domain.success) return domain.data;
  const report = toolValidationReport(error);
  return domainError(
    report.code === "invalid_arguments" ? "INVALID_MESSAGE" : "INVALID_CONFIGURATION",
    report.errors.join("；"),
    false,
    { validationCode: report.code },
  );
}
