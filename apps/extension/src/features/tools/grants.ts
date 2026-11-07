import {
  type ApprovalGrant,
  ApprovalGrantIdSchema,
  ApprovalGrantSchema,
  canonicalSha256Digest,
  createId,
  type ToolCall,
} from "@web-assist/contracts";

export interface SessionStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface GrantRequest {
  runId: ToolCall["runId"];
  sitePattern: string;
  capabilities: string[];
  definitionDigest: ToolCall["definitionDigest"];
  toolCallId?: ToolCall["id"];
  requestDigest?: string;
  ttlMs: number;
  replayAllowed: boolean;
}

const SECRET_KEY = "web-assist.grant-signing-key";
const GRANT_PREFIX = "web-assist.grant.";
const grantsBeingConsumed = new Set<string>();

export function approvalSitePattern(site: string): string {
  const url = new URL(site);
  if (url.origin !== "null") return `${url.origin}/*`;
  if (url.href === "about:blank") return "about:blank";
  throw new Error("Opaque page URLs cannot receive a reusable site-bound grant");
}

function grantPayload(grant: Omit<ApprovalGrant, "signature">): string {
  return JSON.stringify([
    grant.id,
    grant.runId,
    grant.sitePattern,
    [...grant.capabilities].sort(),
    grant.definitionDigest,
    grant.toolCallId ?? null,
    grant.requestDigest ?? null,
    grant.expiresAt,
    grant.replayAllowed,
    grant.createdAt,
  ]);
}

function bytesToHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const values = hex.match(/.{2}/g)?.map((value) => Number.parseInt(value, 16)) ?? [];
  const bytes = new Uint8Array(new ArrayBuffer(values.length));
  bytes.set(values);
  return bytes;
}

function siteMatches(pattern: string, site: string): boolean {
  try {
    const wildcard = pattern.endsWith("/*");
    const expected = new URL(wildcard ? pattern.slice(0, -1) : pattern);
    const actual = new URL(site);
    if (expected.origin === "null" || actual.origin === "null") {
      return (
        !wildcard &&
        expected.origin === "null" &&
        actual.origin === "null" &&
        expected.href === actual.href
      );
    }
    return (
      expected.origin === actual.origin &&
      (!wildcard || actual.pathname.startsWith(expected.pathname))
    );
  } catch {
    return false;
  }
}

export class GrantService {
  constructor(
    private readonly storage: SessionStorageArea = chrome.storage.session,
    private readonly now: () => number = Date.now,
  ) {}

  async issue(request: GrantRequest): Promise<ApprovalGrant> {
    if (!Number.isSafeInteger(request.ttlMs) || request.ttlMs <= 0) {
      throw new Error("Grant lifetime must be a positive integer");
    }
    const createdAt = this.now();
    const unsigned = {
      id: ApprovalGrantIdSchema.parse(createId("grant")),
      runId: request.runId,
      sitePattern: request.sitePattern,
      capabilities: [...new Set(request.capabilities)].sort(),
      definitionDigest: request.definitionDigest,
      ...(request.toolCallId ? { toolCallId: request.toolCallId } : {}),
      ...(request.requestDigest ? { requestDigest: request.requestDigest } : {}),
      expiresAt: createdAt + request.ttlMs,
      replayAllowed: request.replayAllowed,
      createdAt,
    };
    const signature = await this.sign(grantPayload(unsigned));
    const grant = ApprovalGrantSchema.parse({ ...unsigned, signature });
    await this.storage.set({ [`${GRANT_PREFIX}${grant.id}`]: grant });
    return grant;
  }

  async verify(grantId: ApprovalGrant["id"], call: ToolCall, site: string): Promise<boolean> {
    const key = `${GRANT_PREFIX}${grantId}`;
    const stored = await this.storage.get(key);
    const parsed = ApprovalGrantSchema.safeParse(stored[key]);
    if (!parsed.success) {
      // 存储里没有可解析的 grant：顺手清掉这个键，避免 session storage 单调增长。
      await this.storage.remove(key).catch(() => undefined);
      return false;
    }
    const grant = parsed.data;
    if (
      grant.requestDigest !== undefined &&
      grant.requestDigest !==
        (await canonicalSha256Digest({
          arguments: call.arguments,
          approvalContext: call.approvalContext ?? null,
        }))
    )
      return false;
    if (grant.expiresAt < this.now()) {
      await this.storage.remove(key).catch(() => undefined);
      return false;
    }
    if (
      grant.runId !== call.runId ||
      !grant.capabilities.includes(call.name) ||
      grant.definitionDigest !== call.definitionDigest ||
      (grant.toolCallId !== undefined && grant.toolCallId !== call.id) ||
      !siteMatches(grant.sitePattern, site)
    ) {
      return false;
    }
    const { signature, ...unsigned } = grant;
    const valid = await this.verifySignature(grantPayload(unsigned), signature);
    if (!valid) {
      await this.storage.remove(key).catch(() => undefined);
      return false;
    }
    return true;
  }

  /**
   * 授权被真正用掉之后调用：replayAllowed=false 表示一次性授权，用后即删；
   * replayAllowed=true 的授权保留到过期，由 verify 的过期分支清理。
   * 消费不放在 verify 里：verify 是纯判定，多处按谓词方式重复调用。
   */
  async consume(grantId: ApprovalGrant["id"]): Promise<boolean> {
    const key = `${GRANT_PREFIX}${grantId}`;
    if (grantsBeingConsumed.has(key)) return false;
    grantsBeingConsumed.add(key);
    try {
      const parsed = ApprovalGrantSchema.safeParse((await this.storage.get(key))[key]);
      if (!parsed.success || parsed.data.expiresAt < this.now()) return false;
      if (parsed.data.replayAllowed) return true;
      await this.storage.remove(key);
      return true;
    } catch {
      // A failed delete must fail closed: dispatch cannot run while a one-shot grant remains.
      return false;
    } finally {
      grantsBeingConsumed.delete(key);
    }
  }

  private async signingKey(): Promise<CryptoKey> {
    const stored = await this.storage.get(SECRET_KEY);
    let raw = stored[SECRET_KEY];
    if (!Array.isArray(raw) || raw.some((value) => !Number.isInteger(value))) {
      raw = [...crypto.getRandomValues(new Uint8Array(32))];
      await this.storage.set({ [SECRET_KEY]: raw });
    }
    return crypto.subtle.importKey(
      "raw",
      new Uint8Array(raw as number[]),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    );
  }

  private async sign(payload: string): Promise<string> {
    const signature = await crypto.subtle.sign(
      "HMAC",
      await this.signingKey(),
      new TextEncoder().encode(payload),
    );
    return bytesToHex(signature);
  }

  private async verifySignature(payload: string, signature: string): Promise<boolean> {
    return crypto.subtle.verify(
      "HMAC",
      await this.signingKey(),
      hexToBytes(signature),
      new TextEncoder().encode(payload),
    );
  }
}
