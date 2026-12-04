import { ExtensionSourceProtection } from "../agent/extension-source-protection";

const NAMES = new Set([
  "call_tool",
  "manage_tools",
  "manage_scripts",
  "call_script",
  "save_skill",
  "manage_lifecycle_hooks",
]);
const SECRET_KEY = /(?:token|secret|password|passwd|credential|authorization|api[_-]?key)/iu;
const NON_SECRET_TOKEN_METRIC_KEY =
  /^(?:(?:max|min|input|output|prompt|completion|total|cached|cache|read|write|reasoning|context|budget|reserve)[_-]?)*tokens$|^token[_-]?(?:count|limit|budget|reserve|threshold|window)s?$/iu;

function isSecretKey(key: string, value: unknown): boolean {
  if (!SECRET_KEY.test(key)) return false;
  if (typeof value === "number" && NON_SECRET_TOKEN_METRIC_KEY.test(key)) return false;
  return true;
}
const SECRET_TEXT =
  /(?:\b(?:Bearer|Basic)\s+\S+|https?:\/\/[^/\s]+:[^/\s]+@|(?:token|password|secret|api[_-]?key)\s*[:=]\s*\S+)/iu;
const SOURCE_KEYS = new Set(["implementation", "source", "newImplementation"]);

/** Stable persisted projection; raw executable arguments remain in trusted session storage. */
export function projectExtensionCallArguments(
  name: string,
  arguments_: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!NAMES.has(name)) return undefined;
  const protection = new ExtensionSourceProtection();
  const secrets = new Set<string>();
  const discover = (value: unknown, depth = 0) => {
    if (depth > 32 || !value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (SOURCE_KEYS.has(key) && typeof child === "string") {
        try {
          for (const secret of protection.source(child, "record", "record").secrets)
            secrets.add(secret);
        } catch {
          /* Source projection fails closed below. */
        }
      } else if (SECRET_KEY.test(key) && typeof child === "string" && child) secrets.add(child);
      else discover(child, depth + 1);
    }
  };
  discover(arguments_);
  const project = (value: unknown, key = "", depth = 0): unknown => {
    if (depth > 32) return "[已隐藏：嵌套过深]";
    if (key === "headers") return "[请求头已隐藏]";
    if (SOURCE_KEYS.has(key) && typeof value === "string") {
      try {
        return protection
          .source(value, "record", "record")
          .source.replace(/__WA_KEEP_[0-9a-f-]+_\d+__/gu, "[已脱敏]");
      } catch {
        return "[历史正文已省略：源码无法安全遮蔽；仅为记录投影，不代表原始参数，禁止回写]";
      }
    }
    if (isSecretKey(key, value) && value !== null && value !== "") return "[已脱敏]";
    if (
      typeof value === "string" &&
      (SECRET_TEXT.test(value) || [...secrets].some((secret) => value.includes(secret)))
    )
      return "[已脱敏]";
    if (Array.isArray(value)) return value.map((child) => project(child, "", depth + 1));
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([childKey, child]) => [
          childKey,
          project(child, childKey, depth + 1),
        ]),
      );
    return value;
  };
  return { ...(project(arguments_) as Record<string, unknown>), protectedArguments: true };
}
