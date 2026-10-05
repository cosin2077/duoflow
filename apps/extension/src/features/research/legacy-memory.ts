import {
  canonicalSha256Digest,
  type ExtensionSettings,
  type MemoryEntry,
  MemoryEntrySchema,
  MemoryIdSchema,
} from "@web-assist/contracts";

async function memoryId(scope: "global" | "site", site: string | undefined, content: string) {
  const hash = await canonicalSha256Digest({ scope, site: site ?? "", content });
  return MemoryIdSchema.parse(
    `memory_${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`,
  );
}
export function legacyMemoryText(records: readonly MemoryEntry[]): string {
  return records
    .filter((record) => record.active !== false)
    .map(({ content }) => content)
    .join("\n");
}

export async function reconcileLegacyMemoryText(
  text: string,
  records: readonly MemoryEntry[],
  scope: "global" | "site",
  site?: string,
): Promise<MemoryEntry[]> {
  if (legacyMemoryText(records) === text) return [...records];
  const normalized = `\n${text.trim()}\n`;
  const next = records.filter(
    (record) => record.active === false || normalized.includes(`\n${record.content.trim()}\n`),
  );
  const covered = new Set(
    next.flatMap((record) => record.content.split(/\r?\n/u).map((line) => line.trim())),
  );
  for (const content of [
    ...new Set(
      text
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ]) {
    // A disabled indexed body stays disabled when a stale/manual text mentions it.
    if (covered.has(content)) continue;
    next.push(
      MemoryEntrySchema.parse({
        id: await memoryId(scope, site, content),
        scope,
        ...(scope === "site" ? { site } : {}),
        title: content.slice(0, 100),
        content,
        active: true,
        revision: 1,
        provenance: "legacy-settings-text",
        createdAt: 0,
        updatedAt: 0,
      }),
    );
    covered.add(content);
  }
  return next;
}

/** Reconciles manual text edits with metadata in the same snapshot write. */
export async function reconcileLegacyMemorySettings(
  incoming: ExtensionSettings,
): Promise<ExtensionSettings> {
  const globalMemoryRecords = await reconcileLegacyMemoryText(
    incoming.globalMemory,
    incoming.globalMemoryRecords,
    "global",
  );
  const siteMemoryRecords = { ...incoming.siteMemoryRecords };
  for (const site of new Set([
    ...Object.keys(incoming.siteMemory),
    ...Object.keys(siteMemoryRecords),
  ])) {
    siteMemoryRecords[site] = await reconcileLegacyMemoryText(
      incoming.siteMemory[site] ?? "",
      siteMemoryRecords[site] ?? [],
      "site",
      site,
    );
  }
  return {
    ...incoming,
    globalMemoryRecords,
    siteMemoryRecords,
    globalMemory: legacyMemoryText(globalMemoryRecords),
    siteMemory: Object.fromEntries(
      Object.entries(siteMemoryRecords).map(([site, records]) => [site, legacyMemoryText(records)]),
    ),
  };
}

export async function legacyRecords(
  settings: ExtensionSettings,
  pageUrl: string,
): Promise<MemoryEntry[]> {
  const site = new URL(pageUrl).hostname;
  const global = await reconcileLegacyMemoryText(
    settings.globalMemory,
    settings.globalMemoryRecords,
    "global",
  );
  const local = await reconcileLegacyMemoryText(
    settings.siteMemory[site] ?? "",
    settings.siteMemoryRecords[site] ?? [],
    "site",
    site,
  );
  return [...global, ...local];
}

export function legacyMemoryRevision(settings: ExtensionSettings): Promise<string> {
  return canonicalSha256Digest({
    globalMemory: settings.globalMemory,
    siteMemory: settings.siteMemory,
    globalMemoryRecords: settings.globalMemoryRecords,
    siteMemoryRecords: settings.siteMemoryRecords,
  });
}
