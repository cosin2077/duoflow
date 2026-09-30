import {
  type CustomTool,
  CustomToolSchema,
  canonicalSha256Digest,
  HttpOriginSchema,
  PageToolCapabilityManifestSchema,
} from "@web-assist/contracts";
import { z } from "zod";

export const SITE_TOOL_REGISTRATION_APPROVAL_STORAGE_KEY = "site-tool-registration-approvals.v1";
export const SITE_TOOL_REGISTRATION_SESSION_STORAGE_KEY = "site-tool-registration-session.v1";

const RegistrationToolSchema = z
  .object({
    name: z
      .string()
      .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/u)
      .max(64),
    description: z.string().trim().min(1).max(2_000),
    parameters: z.record(z.string(), z.unknown()).default({ type: "object", properties: {} }),
    implementation: z.string().min(1).max(200_000),
    implementationKind: z.enum(["function", "string"]),
    runtime: z.enum(["page", "privileged"]),
    connectOrigins: HttpOriginSchema.array().max(32),
    manifest: PageToolCapabilityManifestSchema.optional(),
  })
  .strict()
  .superRefine((tool, context) => {
    if (tool.runtime === "privileged" && tool.implementationKind !== "string") {
      context.addIssue({
        code: "custom",
        path: ["implementation"],
        message: "privileged runtime requires a string implementation",
      });
    }
  });

export const SiteToolRegistrationInputSchema = z
  .object({
    persist: z.boolean().default(false),
    replace: z.boolean().default(false),
    context: z.record(z.string(), z.unknown()).default({}),
    tools: RegistrationToolSchema.array().min(1).max(64),
  })
  .strict()
  .superRefine((registration, context) => {
    const names = new Set<string>();
    for (const [index, tool] of registration.tools.entries()) {
      if (names.has(tool.name)) {
        context.addIssue({
          code: "custom",
          path: ["tools", index, "name"],
          message: "Tool names must be unique within a registration",
        });
      }
      names.add(tool.name);
    }
  });

export type SiteToolRegistrationInput = z.infer<typeof SiteToolRegistrationInputSchema>;

const StoredSiteToolManifestSchema = SiteToolRegistrationInputSchema.extend({
  origin: HttpOriginSchema,
}).strict();

export interface SiteToolRegistrationManifest extends SiteToolRegistrationInput {
  origin: string;
}

export interface SiteToolApprovalRecord {
  capabilityHash: string;
  manifestText: string;
  origin: string;
  approvedAt: number;
  replacedNames: string[];
  persistedTools: CustomTool[];
}

export interface SiteToolSessionRegistration {
  documentId: string;
  origin: string;
  tabId: number;
  frameId: number;
  toolContexts?: Record<string, Record<string, unknown>>;
  tools: CustomTool[];
  updatedAt: number;
}

export interface PersistentSiteTool {
  registrationContext: Record<string, unknown>;
  tool: CustomTool;
}

interface StorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

const ApprovalRecordSchema = z
  .object({
    capabilityHash: z.string().min(1).max(128),
    manifestText: z.string().min(1).max(250_000),
    origin: HttpOriginSchema,
    approvedAt: z.number().int().nonnegative(),
    replacedNames: z.string().min(1).max(64).array().max(64),
    persistedTools: CustomToolSchema.array().max(64),
  })
  .strict();

const SessionRegistrationSchema = z
  .object({
    documentId: z.string().min(1).max(200),
    origin: HttpOriginSchema,
    tabId: z.number().int().nonnegative(),
    frameId: z.number().int().nonnegative(),
    toolContexts: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
    tools: CustomToolSchema.array().max(64),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, stableValue((value as Record<string, unknown>)[key])]),
  );
}

export function stableSiteToolText(value: unknown): string {
  return JSON.stringify(stableValue(value));
}

/** Short display fingerprint only. Authorization also compares the full manifest text. */
export function stableSiteToolHash(value: unknown): string {
  const text = stableSiteToolText(value);
  let first = 2_166_136_261;
  let second = 2_246_822_507;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 16_777_619);
    second = Math.imul(second ^ code, 3_266_489_917);
  }
  return `cap:${(first >>> 0).toString(16).padStart(8, "0")}${(second >>> 0)
    .toString(16)
    .padStart(8, "0")}`;
}

export function normalizeSiteToolRegistration(
  origin: string,
  input: unknown,
): SiteToolRegistrationManifest {
  const parsed = SiteToolRegistrationInputSchema.parse(input);
  const url = new URL(origin);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.origin !== origin ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new Error("页面工具注册必须绑定到精确的 HTTP(S) Origin");
  }
  const tools = parsed.tools
    .map((tool) => ({
      ...tool,
      connectOrigins: [...new Set(tool.connectOrigins)].sort(),
      ...(tool.manifest === undefined
        ? {}
        : {
            manifest: PageToolCapabilityManifestSchema.parse({
              ...tool.manifest,
              connectOrigins: [...new Set(tool.manifest.connectOrigins)].sort(),
              surfaces: [...new Set(tool.manifest.surfaces)].sort(),
            }),
          }),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
  for (const tool of tools) {
    if (
      tool.manifest !== undefined &&
      stableSiteToolText(tool.connectOrigins) !== stableSiteToolText(tool.manifest.connectOrigins)
    ) {
      throw new Error(`工具 ${tool.name} 的 connectOrigins 与 capability manifest 不一致`);
    }
  }
  const manifest = { ...parsed, origin, tools };
  if (stableSiteToolText(manifest).length > 200_000) {
    throw new Error("页面工具 capability manifest 超过 200,000 字符");
  }
  return manifest;
}

export async function siteToolCapabilityDigests(
  manifest: SiteToolRegistrationManifest,
): Promise<Record<string, string>> {
  return Object.fromEntries(
    await Promise.all(
      manifest.tools.map(
        async (tool) =>
          [
            tool.name,
            await canonicalSha256Digest(
              stableSiteToolText({ origin: manifest.origin, context: manifest.context, tool }),
            ),
          ] as const,
      ),
    ),
  );
}

export function siteToolManifestText(manifest: SiteToolRegistrationManifest): string {
  return stableSiteToolText(manifest);
}

export function pageRegistrationCustomTools(manifest: SiteToolRegistrationManifest): CustomTool[] {
  return manifest.tools
    .filter((tool) => tool.implementationKind === "string")
    .map((tool) =>
      CustomToolSchema.parse({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        implementation: tool.implementation,
        runtime: tool.runtime,
        connectOrigins: tool.connectOrigins,
      }),
    );
}

export class SiteToolRegistrationStore {
  private localWrites: Promise<void> = Promise.resolve();
  private sessionWrites: Promise<void> = Promise.resolve();
  private readonly originQueues = new Map<string, Promise<void>>();
  private authorizationRevision = 0;
  private authorizationController = new AbortController();

  constructor(
    private readonly local: StorageArea,
    private readonly session: StorageArea,
  ) {}

  async findApproval(
    origin: string,
    manifestText: string,
  ): Promise<SiteToolApprovalRecord | undefined> {
    const records = await this.loadApprovals();
    return records.find(
      (record) => record.origin === origin && record.manifestText === manifestText,
    );
  }

  getAuthorizationRevision(): number {
    return this.authorizationRevision;
  }

  authorizationContext(): { revision: number; signal: AbortSignal } {
    return {
      revision: this.authorizationRevision,
      signal: this.authorizationController.signal,
    };
  }

  serializeOrigin<T>(origin: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.originQueues.get(origin) ?? Promise.resolve();
    const result = previous.then(operation);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.originQueues.set(origin, tail);
    void tail.then(() => {
      if (this.originQueues.get(origin) === tail) this.originQueues.delete(origin);
    });
    return result;
  }

  async approve(record: SiteToolApprovalRecord, expectedRevision: number): Promise<void> {
    const parsed = ApprovalRecordSchema.parse(record);
    await this.serializeLocal(async () => {
      this.assertAuthorizationRevision(expectedRevision);
      const current = await this.loadApprovals();
      this.assertAuthorizationRevision(expectedRevision);
      const replacedNames = new Set([
        ...parsed.replacedNames,
        ...parsed.persistedTools.map(({ name }) => name),
      ]);
      const next = [
        parsed,
        ...current.filter(
          (candidate) =>
            candidate.origin !== parsed.origin ||
            !candidate.persistedTools.some((tool) => replacedNames.has(tool.name)),
        ),
      ].slice(0, 20);
      const serializedBytes = new TextEncoder().encode(JSON.stringify(next)).byteLength;
      if (serializedBytes > 4 * 1024 * 1024) {
        throw new Error("页面工具持久登记超过扩展存储配额预算");
      }
      await this.local.set({ [SITE_TOOL_REGISTRATION_APPROVAL_STORAGE_KEY]: next });
    });
  }

  async removeApproval(origin: string, manifestText: string): Promise<void> {
    await this.serializeLocal(async () => {
      const current = await this.loadApprovals();
      await this.local.set({
        [SITE_TOOL_REGISTRATION_APPROVAL_STORAGE_KEY]: current.filter(
          (record) => record.origin !== origin || record.manifestText !== manifestText,
        ),
      });
    });
  }

  async listPersistent(origin: string): Promise<CustomTool[]> {
    return (await this.listPersistentWithContext(origin)).map(({ tool }) => tool);
  }

  async listPersistentWithContext(origin: string): Promise<PersistentSiteTool[]> {
    const records = await this.loadApprovals();
    const tools = new Map<string, PersistentSiteTool>();
    for (const record of records) {
      if (record.origin !== origin) continue;
      let manifest: z.infer<typeof StoredSiteToolManifestSchema>;
      try {
        manifest = StoredSiteToolManifestSchema.parse(JSON.parse(record.manifestText));
      } catch {
        continue;
      }
      if (
        manifest.origin !== origin ||
        !manifest.persist ||
        stableSiteToolText(manifest) !== record.manifestText ||
        stableSiteToolHash(manifest) !== record.capabilityHash
      ) {
        continue;
      }
      const approvedTools = new Map(
        pageRegistrationCustomTools(manifest).map((tool) => [tool.name, tool]),
      );
      for (const tool of record.persistedTools) {
        const approved = approvedTools.get(tool.name);
        if (
          approved === undefined ||
          stableSiteToolText(approved) !== stableSiteToolText(tool) ||
          tools.has(tool.name)
        ) {
          continue;
        }
        tools.set(tool.name, {
          tool,
          registrationContext: manifest.context,
        });
      }
    }
    return [...tools.values()];
  }

  async saveSessionTools(
    registration: SiteToolSessionRegistration,
    options: { replaceNames?: readonly string[]; expectedRevision?: number } = {},
  ): Promise<void> {
    const parsed = SessionRegistrationSchema.parse(registration);
    await this.serializeSession(async () => {
      if (options.expectedRevision !== undefined) {
        this.assertAuthorizationRevision(options.expectedRevision);
      }
      const current = await this.loadSessions();
      const retained = current.filter(
        (entry) =>
          entry.documentId !== parsed.documentId ||
          entry.origin !== parsed.origin ||
          entry.tabId !== parsed.tabId ||
          entry.frameId !== parsed.frameId,
      );
      const previous = current.find(
        (entry) =>
          entry.documentId === parsed.documentId &&
          entry.origin === parsed.origin &&
          entry.tabId === parsed.tabId &&
          entry.frameId === parsed.frameId,
      );
      const replacedNames = new Set(options.replaceNames ?? []);
      const mergedTools = new Map(
        (previous?.tools ?? [])
          .filter((tool) => !replacedNames.has(tool.name))
          .map((tool) => [tool.name, tool]),
      );
      const mergedToolContexts = new Map(
        Object.entries(previous?.toolContexts ?? {}).filter(([name]) => !replacedNames.has(name)),
      );
      for (const tool of parsed.tools) mergedTools.set(tool.name, tool);
      for (const tool of parsed.tools) {
        mergedToolContexts.set(tool.name, parsed.toolContexts[tool.name] ?? {});
      }
      if (options.expectedRevision !== undefined) {
        this.assertAuthorizationRevision(options.expectedRevision);
      }
      if (retained.length >= 200 && mergedTools.size > 0) {
        throw new Error("页面会话工具登记数量已达上限");
      }
      if (mergedTools.size > 0) {
        retained.push({
          ...parsed,
          tools: [...mergedTools.values()],
          toolContexts: Object.fromEntries(mergedToolContexts),
        });
      }
      if (new TextEncoder().encode(JSON.stringify(retained)).byteLength > 4 * 1024 * 1024) {
        throw new Error("页面会话工具登记超过扩展会话存储预算");
      }
      await this.session.set({ [SITE_TOOL_REGISTRATION_SESSION_STORAGE_KEY]: retained });
    });
  }

  async listSessionTools(origin: string, documentId: string): Promise<CustomTool[]> {
    return (await this.loadSessions())
      .filter((entry) => entry.origin === origin && entry.documentId === documentId)
      .flatMap((entry) => entry.tools);
  }

  async listSessionToolsWithContext(
    origin: string,
    documentId: string,
  ): Promise<PersistentSiteTool[]> {
    return (await this.loadSessions())
      .filter((entry) => entry.origin === origin && entry.documentId === documentId)
      .flatMap((entry) =>
        entry.tools.map((tool) => ({
          tool,
          registrationContext: entry.toolContexts?.[tool.name] ?? {},
        })),
      );
  }

  async clearDocument(documentId: string): Promise<void> {
    await this.serializeSession(async () => {
      const current = await this.loadSessions();
      await this.session.set({
        [SITE_TOOL_REGISTRATION_SESSION_STORAGE_KEY]: current.filter(
          (entry) => entry.documentId !== documentId,
        ),
      });
    });
  }

  async clearFrame(tabId: number, frameId: number): Promise<void> {
    await this.serializeSession(async () => {
      const current = await this.loadSessions();
      await this.session.set({
        [SITE_TOOL_REGISTRATION_SESSION_STORAGE_KEY]: current.filter(
          (entry) => entry.tabId !== tabId || entry.frameId !== frameId,
        ),
      });
    });
  }

  async clearTab(tabId: number): Promise<void> {
    await this.serializeSession(async () => {
      const current = await this.loadSessions();
      await this.session.set({
        [SITE_TOOL_REGISTRATION_SESSION_STORAGE_KEY]: current.filter(
          (entry) => entry.tabId !== tabId,
        ),
      });
    });
  }

  async clearAll(): Promise<void> {
    this.authorizationRevision += 1;
    this.authorizationController.abort(
      new DOMException("Page tool permission revoked", "AbortError"),
    );
    this.authorizationController = new AbortController();
    await Promise.all([
      this.serializeLocal(() => this.local.remove(SITE_TOOL_REGISTRATION_APPROVAL_STORAGE_KEY)),
      this.serializeSession(() => this.session.remove(SITE_TOOL_REGISTRATION_SESSION_STORAGE_KEY)),
    ]);
  }

  private assertAuthorizationRevision(expectedRevision: number): void {
    if (this.authorizationRevision !== expectedRevision) {
      throw new Error("页面工具授权已因权限撤销而失效");
    }
  }

  private async loadApprovals(): Promise<SiteToolApprovalRecord[]> {
    const value = (await this.local.get(SITE_TOOL_REGISTRATION_APPROVAL_STORAGE_KEY))[
      SITE_TOOL_REGISTRATION_APPROVAL_STORAGE_KEY
    ];
    const parsed = z.array(ApprovalRecordSchema).max(20).safeParse(value);
    return parsed.success ? parsed.data : [];
  }

  private async loadSessions(): Promise<SiteToolSessionRegistration[]> {
    const value = (await this.session.get(SITE_TOOL_REGISTRATION_SESSION_STORAGE_KEY))[
      SITE_TOOL_REGISTRATION_SESSION_STORAGE_KEY
    ];
    const parsed = z.array(SessionRegistrationSchema).max(200).safeParse(value);
    return parsed.success ? parsed.data : [];
  }

  private serializeLocal<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.localWrites.then(operation);
    this.localWrites = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private serializeSession<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.sessionWrites.then(operation);
    this.sessionWrites = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
