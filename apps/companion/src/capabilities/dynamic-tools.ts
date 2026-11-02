import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";

import {
  domainError,
  NativeDynamicToolDefinitionsSchema,
  NativeToolsCallParamsSchema,
  type ToolDefinition,
  ToolDefinitionSchema,
} from "@web-assist/contracts";
import { z } from "zod";

const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_DIAGNOSTIC_CHARS = 4_096;

const DynamicToolConfigurationSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]*$/),
    description: z.string().trim().min(1).max(2_000),
    parameters: z.record(z.string(), z.unknown()),
    executable: z.string().min(1).refine(isAbsolute, "Dynamic tool executable must be absolute"),
    arguments: z.array(z.string().max(4_096)).max(64).default([]),
    timeoutMs: z.number().int().min(100).max(120_000).default(30_000),
    effect: z.enum(["read", "reversible-write", "external-write"]),
    risk: z.enum(["medium", "high", "critical"]),
    replay: z.enum(["safe", "reconcile", "never"]),
  })
  .strict();

type DynamicToolConfiguration = z.infer<typeof DynamicToolConfigurationSchema>;

export interface DynamicToolRunResult {
  stdout: string;
  stderr: string;
}

export type DynamicToolRunner = (
  executable: string,
  arguments_: string[],
  input: string,
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<DynamicToolRunResult>;

const runExecutable: DynamicToolRunner = (executable, arguments_, input, timeoutMs, signal) =>
  new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(executable, arguments_, {
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    // Declared before finish(): finish() is reachable from a synchronous spawn path
    // (for example a synchronous spawn throw), so referencing later consts would hit
    // the temporal dead zone and hide the real error.
    let timer: NodeJS.Timeout | undefined;
    let abort: (() => void) | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (abort !== undefined) signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else
        resolve({
          stdout: Buffer.concat(stdout).toString("utf8"),
          stderr: Buffer.concat(stderr).toString("utf8"),
        });
    };
    const collect = (target: Buffer[], chunk: Buffer) => {
      bytes += chunk.byteLength;
      if (bytes > MAX_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        finish(new Error("Dynamic tool output exceeded the size limit"));
        return;
      }
      target.push(chunk);
    };
    child.stdout.on("data", (chunk: Buffer) => collect(stdout, chunk));
    child.stderr.on("data", (chunk: Buffer) => collect(stderr, chunk));
    child.on("error", (error) => finish(error));
    child.on("close", (code, signal) => {
      if (code === 0) finish();
      else finish(new Error(`Dynamic tool exited unsuccessfully (${code ?? signal ?? "unknown"})`));
    });
    timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error("Dynamic tool timed out"));
    }, timeoutMs);
    const onAbort = () => {
      child.kill("SIGKILL");
      finish(
        signal?.reason instanceof Error
          ? signal.reason
          : new DOMException("Dynamic tool cancelled", "AbortError"),
      );
    };
    abort = onAbort;
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdin.on("error", (error) => finish(error));
    child.stdin.end(input);
  });

export class DynamicToolCapability {
  private constructor(
    private readonly configurations: ReadonlyMap<string, DynamicToolConfiguration>,
    private readonly definitions: ToolDefinition[],
    private readonly run: DynamicToolRunner,
  ) {}

  static fromConfiguration(
    input: unknown,
    run: DynamicToolRunner = runExecutable,
  ): DynamicToolCapability {
    const parsed = z.array(DynamicToolConfigurationSchema).max(64).parse(input);
    const configurations = new Map<string, DynamicToolConfiguration>();
    const definitions: ToolDefinition[] = [];
    for (const configuration of parsed) {
      if (configurations.has(configuration.name)) {
        throw domainError("INVALID_CONFIGURATION", "Dynamic tool names must be unique");
      }
      configurations.set(configuration.name, configuration);
      definitions.push(
        ToolDefinitionSchema.parse({
          name: configuration.name,
          description: configuration.description,
          parameters: configuration.parameters,
          capability: {
            scope: "local",
            effect: configuration.effect,
            risk: configuration.risk,
            executor: "companion",
            replay: configuration.replay,
            permissions: ["nativeMessaging"],
          },
          runtime: {
            outputTrust: "local-file",
            timeoutMs: configuration.timeoutMs,
            surfaces: ["agent"],
          },
        }),
      );
    }
    return new DynamicToolCapability(configurations, definitions, run);
  }

  static async fromFile(path: string): Promise<DynamicToolCapability> {
    const source = await readFile(path, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(source) as unknown;
    } catch (error) {
      // A broken configuration file is a configuration error, not an internal crash.
      throw domainError(
        "INVALID_CONFIGURATION",
        `Dynamic tool configuration is not valid JSON: ${
          error instanceof Error ? error.message.slice(0, 200) : "parse failed"
        }`,
      );
    }
    return DynamicToolCapability.fromConfiguration(parsed);
  }

  list(): ToolDefinition[] {
    return NativeDynamicToolDefinitionsSchema.parse(this.definitions);
  }

  async call(input: unknown, signal?: AbortSignal): Promise<{ observation: string }> {
    const request = NativeToolsCallParamsSchema.parse(input);
    const configuration = this.configurations.get(request.name);
    if (!configuration) throw domainError("NOT_FOUND", "Dynamic tool is not configured");
    const result = await this.run(
      configuration.executable,
      configuration.arguments,
      JSON.stringify(request.arguments),
      configuration.timeoutMs,
      signal,
    );
    const stdout = result.stdout.trim();
    const stderr = result.stderr.trim().slice(0, MAX_DIAGNOSTIC_CHARS);
    // A tool that exits 0 but explains itself on stderr must not reach the model as a
    // bare "null": that reads as an empty success and invites blind retries.
    if (stderr.length === 0) return { observation: stdout || "null" };
    return { observation: JSON.stringify({ stdout, stderr }) };
  }
}
