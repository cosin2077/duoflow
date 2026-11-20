import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { createId, ToolCallSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tryReadUpstreamFile } from "../../../../../scripts/upstream-snapshot.mjs";
import { ToolRegistry } from "../tools/registry";
import { type ResearchToolDependencies, registerResearchTools } from "./research-tools";

const source = (await tryReadUpstreamFile())?.toString("utf8") ?? "";
const region = source.split("\n").slice(30102, 30226).join("\n");
const hash = "7907bf56e27bc6dee13c94d8d5609f7dd2e84e4ebc7bf20308307ae00486dd83";
type Site = "wuji" | "u3c3" | "sukebei";
type FetchText = ResearchToolDependencies["safeFetchText"];
interface SiteResult {
  site: Site;
  label: string;
  ok: boolean;
  count?: number;
  error?: string;
  items?: Array<Record<string, unknown>>;
}

function upstream(fetchText: FetchText) {
  return runInNewContext(`${region}\n({searchMagnetSite, parseSizeMB, waLog});`, {
    DOMParser,
    toTrustedHTML: (html: string) => html,
    gmFetch: async (url: string, options: { signal: AbortSignal }) => ({
      ok: true,
      text: () => fetchText(url, options.signal),
    }),
  }) as {
    searchMagnetSite(
      site: Site,
      keyword: string,
      limit: number,
      signal: AbortSignal,
    ): Promise<SiteResult>;
    parseSizeMB(value: unknown): number;
    waLog(color: string, title: string, ...args: unknown[]): unknown[];
  };
}

function native(fetchText: FetchText) {
  const unused = (): never => {
    throw new Error("Unexpected magnet dependency");
  };
  const dependencies: ResearchToolDependencies = {
    safeFetchText: fetchText,
    get search() {
      return unused();
    },
    get annotations() {
      return unused();
    },
    get pageAnnotations() {
      return unused();
    },
    get cdp() {
      return unused();
    },
    get artifacts() {
      return unused();
    },
    fetch: unused,
    runSubAgent: unused,
  };
  const registry = registerResearchTools(new ToolRegistry(), unused, dependencies);
  const registered = registry.get("search_magnet");
  if (!registered) throw new Error("search_magnet missing");
  return async (args: Record<string, unknown>, signal?: AbortSignal) => {
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "search_magnet",
      arguments: args,
      capability: registered.definition.capability,
      definitionDigest: "0".repeat(64),
      status: "planned",
      idempotencyKey: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: 1,
    });
    const result = await registered.execute(call, {
      site: "https://fixture.test",
      ...(signal ? { signal } : {}),
    });
    return JSON.parse(result.observation) as { ok: boolean; keyword: string; found: SiteResult[] };
  };
}

// The native projection intentionally omits source HTML and detail URLs from model input.
function common(result: SiteResult | undefined) {
  if (!result) throw new Error("Missing site result");
  return JSON.parse(
    JSON.stringify({
      ...result,
      ...(result.items
        ? {
            items: result.items.map(({ raw: _raw, href: _href, ...item }) => {
              if (!Number.isFinite(item.sizeMB)) delete item.sizeMB;
              if (item.magnet === "") delete item.magnet;
              return item;
            }),
          }
        : {}),
    }),
  );
}

function row(site: Site, title: string, size = "1.5 GiB", href = "/file/one") {
  if (site === "u3c3")
    return `<tr><td>1</td><td>${title}</td><td>3</td><td>${size}</td><td>2026-11-06</td><td><a href="magnet:?xt=urn:btih:FIXTURE">Magnet</a></td></tr>`;
  if (site === "wuji")
    return `<tr><td class="result-title"><a href="${href}">${title}</a></td><td class="result-meta"><div>${size}</div><span class="result-date">2026-11-06</span></td></tr>`;
  return `<tr><td class="col-name"><a>${title}</a></td><td class="col-size">${size}</td><td class="col-date">2026-11-06</td><td><a href="magnet:?xt=urn:btih:FIXTURE">Magnet</a></td></tr>`;
}
function table(site: Site, rows: string) {
  return `<table class="${site === "wuji" ? "file-list" : "torrent-table"}">${rows}</table>`;
}
function fixture(site: Site, rows = row(site, "Fixture release")): FetchText {
  return async (url, signal) => {
    signal.throwIfAborted();
    if (url === "https://example.test/")
      return '<script>// var nmefafej = "expired";\nvar nmefafej = "active";</script>';
    if (url.includes("/file/")) return '<a href="magnet:?xt=urn:btih:FIXTURE">Magnet</a>';
    return table(site, rows);
  };
}

afterEach(() => vi.restoreAllMocks());

describe.skipIf(!source)("complete fixed 0.83.0 magnet-search region", () => {
  it("executes the complete pinned 124-line region including size parsing and diagnostic arguments", () => {
    expect(createHash("sha256").update(region).digest("hex")).toBe(hash);
    const oracle = upstream(fixture("wuji"));
    expect(oracle.parseSizeMB("1 GiB")).toBe(1024);
    expect(Number.isNaN(oracle.parseSizeMB("unknown"))).toBe(true);
    expect([...oracle.waLog("blue", "fixture", 1)]).toEqual([
      "%c[web-assist] fixture",
      "color:blue;font-weight:bold",
      1,
    ]);
  });

  it.each(["wuji", "u3c3", "sukebei"] as const)(
    "matches %s candidates, limit, size units and empty results",
    async (site) => {
      for (const size of ["1024 KB", "4 KiB", "2 MB", "2 MiB", "1.5 GB", "1.5 GiB", "unknown"]) {
        const fetchText = vi.fn(
          fixture(site, row(site, "Fixture first", size) + row(site, "Fixture second")),
        );
        const oracle = await upstream(fetchText).searchMagnetSite(
          site,
          "Fixture",
          1,
          new AbortController().signal,
        );
        fetchText.mockClear();
        const result = await native(fetchText)({ keyword: "Fixture", sites: [site], limit: 1 });
        expect(common(result.found[0])).toEqual(common(oracle));
        expect(result.found[0]?.count).toBe(1);
        expect(result.found[0]?.items?.[0]).not.toHaveProperty("raw");
        if (site === "wuji")
          expect(fetchText.mock.calls.filter(([url]) => url.includes("/file/"))).toHaveLength(1);
      }
      const fetchText = fixture(site, "");
      expect(
        common((await native(fetchText)({ keyword: "Fixture", sites: [site] })).found[0]),
      ).toEqual(
        common(
          await upstream(fetchText).searchMagnetSite(
            site,
            "Fixture",
            10,
            new AbortController().signal,
          ),
        ),
      );
    },
  );

  it("ignores commented token values and excludes u3c3 recommendations", async () => {
    const fetchText = vi.fn(
      fixture("u3c3", row("u3c3", "FIXTURE release") + row("u3c3", "Unrelated")),
    );
    const result = await native(fetchText)({ keyword: "Fixture", sites: "u3c3" });
    expect(result.found[0]?.items).toHaveLength(1);
    expect(fetchText).toHaveBeenLastCalledWith(
      "https://example.test/?search2=active&search=Fixture",
      expect.any(AbortSignal),
    );
  });

  it.each(["wuji", "u3c3", "sukebei"] as const)(
    "matches %s failures and recovers on a fresh invocation",
    async (site) => {
      const fetchText = vi.fn<FetchText>().mockRejectedValue(new Error("HTTP 503"));
      const run = native(fetchText);
      expect(common((await run({ keyword: "Fixture", sites: [site] })).found[0])).toEqual(
        common(
          await upstream(fetchText).searchMagnetSite(
            site,
            "Fixture",
            10,
            new AbortController().signal,
          ),
        ),
      );
      fetchText.mockImplementation(fixture(site));
      expect((await run({ keyword: "Fixture", sites: [site] })).found[0]).toMatchObject({
        ok: true,
        count: 1,
      });
    },
  );

  it("reports a missing dynamic token without issuing a search and recovers with the next token", async () => {
    const fetchText = vi
      .fn<FetchText>()
      .mockResolvedValue('<script>// var nmefafej = "old";</script>');
    const run = native(fetchText);
    expect((await run({ keyword: "Fixture", sites: "u3c3" })).found[0]).toMatchObject({
      ok: false,
      error: expect.stringContaining("token"),
    });
    expect(fetchText).toHaveBeenCalledTimes(1);
    fetchText.mockImplementation(fixture("u3c3"));
    expect((await run({ keyword: "Fixture", sites: "u3c3" })).found[0]).toMatchObject({
      ok: true,
      count: 1,
    });
  });

  it("keeps successful sites and individual candidates when another request fails", async () => {
    const fetchText: FetchText = async (url, signal) => {
      if (url.startsWith("https://sukebei")) throw new Error("HTTP 502");
      if (url.endsWith("/file/bad")) throw new Error("detail unavailable");
      if (url.endsWith("/file/empty")) return "<main>No magnet</main>";
      if (url.startsWith("https://example.test/search"))
        return table(
          "wuji",
          row("wuji", "Fixture bad", "1 MB", "/file/bad") +
            row("wuji", "Fixture empty", "1 MB", "/file/empty"),
        );
      return fixture("u3c3")(url, signal);
    };
    const result = await native(fetchText)({ keyword: "Fixture", sites: "all" });
    for (const site of ["wuji", "u3c3", "sukebei"] as const) {
      expect(common(result.found.find((item) => item.site === site))).toEqual(
        common(
          await upstream(fetchText).searchMagnetSite(
            site,
            "Fixture",
            10,
            new AbortController().signal,
          ),
        ),
      );
    }
    expect(result.found[0]?.items).toEqual([
      expect.objectContaining({ title: "Fixture bad", error: "detail unavailable" }),
      expect.objectContaining({ title: "Fixture empty" }),
    ]);
  });

  it("rejects unknown sites and invalid inputs before any network call", async () => {
    const fetchText = vi.fn(fixture("wuji"));
    for (const args of [
      { keyword: " " },
      { keyword: "Fixture", sites: "unknown" },
      { keyword: "Fixture", limit: 0 },
      { keyword: "Fixture", limit: 21 },
    ]) {
      await expect(native(fetchText)(args)).rejects.toThrow();
    }
    expect(fetchText).not.toHaveBeenCalled();
  });

  it("does not read recommendation tables outside the selected index table", async () => {
    const fetchText: FetchText = async () =>
      table("sukebei", row("sukebei", "Fixture valid")) +
      `<table>${row("sukebei", "Unrelated advertisement")}</table>`;
    const result = await native(fetchText)({ keyword: "Fixture", sites: "sukebei" });
    expect(common(result.found[0])).toEqual(
      common(
        await upstream(fetchText).searchMagnetSite(
          "sukebei",
          "Fixture",
          10,
          new AbortController().signal,
        ),
      ),
    );
    expect(result.found[0]?.items).toHaveLength(1);
  });

  it.each(["wuji", "sukebei"] as const)(
    "matches %s missing-column and invalid-row behavior",
    async (site) => {
      const rows =
        site === "wuji"
          ? '<tr><td class="result-title"><a href="/file/one">Fixture</a></td></tr><tr><td class="result-title">No link</td></tr>'
          : '<tr><td><a href="magnet:?xt=urn:btih:FIXTURE">Magnet</a></td></tr><tr><td class="col-name"><a>Missing magnet</a></td></tr>';
      const fetchText = fixture(site, rows);
      expect(
        common((await native(fetchText)({ keyword: "Fixture", sites: site })).found[0]),
      ).toEqual(
        common(
          await upstream(fetchText).searchMagnetSite(
            site,
            "Fixture",
            10,
            new AbortController().signal,
          ),
        ),
      );
    },
  );

  it("encodes native single-quoted tokens and keywords without changing the endpoint", async () => {
    const fetchText = vi.fn<FetchText>(async (url) =>
      url === "https://example.test/"
        ? "<script>var nmefafej = 'a&b=汉字';</script>"
        : "<table></table>",
    );
    await native(fetchText)({ keyword: "Fixture & 汉字", sites: "u3c3" });
    expect(fetchText).toHaveBeenLastCalledWith(
      `https://example.test/?search2=${encodeURIComponent("a&b=汉字")}&search=${encodeURIComponent("Fixture & 汉字")}`,
      expect.any(AbortSignal),
    );
  });

  it("starts independent sites concurrently and preserves requested order", async () => {
    const requests: string[] = [];
    let finishFirst: ((value: string) => void) | undefined;
    const fetchText: FetchText = async (url) => {
      requests.push(url);
      return url.startsWith("https://example.test")
        ? new Promise((resolve) => {
            finishFirst = resolve;
          })
        : "<table></table>";
    };
    const pending = native(fetchText)({ keyword: "Fixture", sites: "wuji,sukebei" });
    expect(requests).toHaveLength(2);
    finishFirst?.("<table></table>");
    expect((await pending).found.map((item) => item.site)).toEqual(["wuji", "sukebei"]);
  });

  it("does not mistake HTML text outside a script for the active search token", async () => {
    const fetchText = vi.fn<FetchText>(async (url) =>
      url === "https://example.test/"
        ? '<pre>\nvar nmefafej = "decoy";</pre><script>\nvar nmefafej = "active";</script>'
        : table("u3c3", row("u3c3", "Fixture release")),
    );
    await native(fetchText)({ keyword: "Fixture", sites: "u3c3" });
    expect(fetchText).toHaveBeenLastCalledWith(
      "https://example.test/?search2=active&search=Fixture",
      expect.any(AbortSignal),
    );
  });

  it("propagates cancellation and does not start network requests after an earlier stop", async () => {
    const controller = new AbortController();
    const fetchText = vi.fn(fixture("wuji"));
    controller.abort(new DOMException("Fixture stopped", "AbortError"));
    await expect(native(fetchText)({ keyword: "Fixture" }, controller.signal)).rejects.toThrow(
      "Fixture stopped",
    );
    expect(fetchText).not.toHaveBeenCalled();
  });

  it.each(["homepage", "detail"] as const)(
    "does not turn %s cancellation into partial success",
    async (phase) => {
      const controller = new AbortController();
      const fetchText = vi.fn<FetchText>(async (url) => {
        if (phase === "detail" && url.startsWith("https://example.test/search"))
          return table("wuji", row("wuji", "Fixture"));
        controller.abort(new DOMException("Fixture stopped", "AbortError"));
        throw controller.signal.reason;
      });
      await expect(
        native(fetchText)(
          { keyword: "Fixture", sites: phase === "homepage" ? "u3c3" : "wuji" },
          controller.signal,
        ),
      ).rejects.toThrow("Fixture stopped");
      expect(fetchText).toHaveBeenCalledTimes(phase === "homepage" ? 1 : 2);
    },
  );

  it("propagates deadline cancellation without fetching details and allows a fresh attempt", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    const fetchText = vi.fn<FetchText>(async () => {
      controller.abort(new DOMException("Fixture timed out", "TimeoutError"));
      return table("wuji", row("wuji", "Fixture release"));
    });
    await expect(native(fetchText)({ keyword: "Fixture" })).rejects.toThrow("Fixture timed out");
    expect(fetchText).toHaveBeenCalledTimes(1);
    expect(AbortSignal.timeout).toHaveBeenCalledWith(20_000);
    vi.restoreAllMocks();
    expect((await native(fixture("wuji"))({ keyword: "Fixture" })).found[0]).toMatchObject({
      ok: true,
      count: 1,
    });
  });
});
