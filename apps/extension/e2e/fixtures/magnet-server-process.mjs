import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import { buildApp } from "../../../server/src/app.ts";
import { loadConfig } from "../../../server/src/config/config.ts";
import { FetchGateway, fetchHttpOnce } from "../../../server/src/fetch/fetch-gateway.ts";

const root = process.env.WA_MAGNET_FIXTURE_ROOT;
if (!root) throw new Error("Fixture root missing");
let indexRequests = 0;
let activeSlowRequests = 0;
const index = createServer((request, response) => {
  indexRequests += 1;
  const url = new URL(request.url, "http://fixture.test");
  const keyword = url.searchParams.get("q") ?? url.searchParams.get("search") ?? "Fixture";
  if (keyword === "HTTP_502") {
    response.writeHead(502, { "content-type": "text/html" });
    response.end("<main>Upstream unavailable</main>");
  } else if (keyword === "TRUNCATED") {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("x".repeat(210 * 1024));
  } else if (keyword === "REDIRECT_PRIVATE") {
    response.writeHead(302, { location: `http://127.0.0.1:${index.address().port}/private` });
    response.end();
  } else if (keyword === "SLOW") {
    activeSlowRequests += 1;
    response.once("close", () => {
      activeSlowRequests -= 1;
    });
    response.writeHead(200, { "content-type": "text/html" });
    response.write("<table>");
  } else if (keyword === "SLOW_FINITE") {
    const timer = setTimeout(() => {
      if (!response.destroyed) response.end("<main>Slow index recovered</main>");
    }, 9_000);
    response.once("close", () => clearTimeout(timer));
  } else if (url.pathname === "/file/one") {
    response.end('<a href="magnet:?xt=urn:btih:FIXTURE">Magnet</a>');
  } else if (
    url.pathname === "/" &&
    !url.searchParams.has("search") &&
    !url.searchParams.has("q")
  ) {
    response.end('<script>// var nmefafej = "expired";\nvar nmefafej = "active-token";</script>');
  } else {
    response.writeHead(200, { "content-type": "text/html" });
    const row =
      url.searchParams.get("_fixture_site") === "example.test"
        ? `<tr><td>1</td><td>${keyword} release</td><td>4</td><td>1 GiB</td><td>2026-11-06</td><td><a href="magnet:?xt=urn:btih:FIXTURE">Magnet</a></td></tr>`
        : `<tr><td class="result-title col-name"><a href="/file/one">${keyword} release</a></td><td class="result-meta col-size"><div>1 GiB</div><span class="result-date col-date">2026-11-06</span></td><td><a href="magnet:?xt=urn:btih:FIXTURE">Magnet</a></td></tr>`;
    response.end(`<table class="file-list torrent-table">${row}</table>`);
  }
});
await new Promise((resolve) => index.listen(0, "127.0.0.1", resolve));
const gateway = new FetchGateway((target, cap, deadline, options) => {
  const url = new URL(target);
  // Only fixture index hosts are mapped. All other targets retain the real SSRF guard.
  if (!["example.test", "example.test", "example.test"].includes(url.hostname)) {
    return fetchHttpOnce(target, cap, deadline, options);
  }
  url.searchParams.set("_fixture_site", url.hostname);
  return fetchHttpOnce(
    `http://fixture.test:${index.address().port}${url.pathname}${url.search}`,
    cap,
    deadline,
    {
      ...options,
      resolveAddresses: async () => [{ address: "127.0.0.1", family: 4 }],
    },
  );
});
const config = loadConfig(
  [],
  { WA_ROOT: root, WA_HOST: "127.0.0.1", WA_AUTH_TOKEN: "synthetic-magnet-token" },
  { projectDir: root },
);
const app = await buildApp({ config, fetchGateway: gateway, logger: false });
app.get("/web-assist/api/fixture-stats", async () => ({ indexRequests, activeSlowRequests }));
await app.listen({ port: 0, host: "127.0.0.1" });
process.stdout.write(
  `${JSON.stringify({ url: `http://127.0.0.1:${app.server.address().port}/web-assist`, indexPort: index.address().port })}\n`,
);
let closing = false;
process.on("SIGTERM", async () => {
  if (closing) return;
  closing = true;
  index.closeAllConnections();
  await Promise.all([app.close(), new Promise((resolve) => index.close(resolve))]);
  await rm(root, { recursive: true, force: true });
  process.exit(0);
});
