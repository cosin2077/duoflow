import { createServer } from "node:http";
import { createBrowserBenchFixture } from "./browser-bench-fixture.mjs";

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}

export async function startBrowserBenchServer() {
  const fixture = createBrowserBenchFixture();
  const server = createServer(async (incoming, outgoing) => {
    try {
      const origin = `http://${incoming.headers.host}`;
      const body = incoming.method === "GET" || incoming.method === "HEAD" ? undefined : incoming;
      const request = new Request(new URL(incoming.url ?? "/", origin), {
        method: incoming.method,
        headers: incoming.headers,
        body,
        duplex: body ? "half" : undefined,
      });
      const result = await fixture.handle(request);
      outgoing.writeHead(result.status, Object.fromEntries(result.headers));
      outgoing.end(Buffer.from(await result.arrayBuffer()));
    } catch (error) {
      outgoing.writeHead(500);
      outgoing.end(String(error));
    }
  });
  const origin = await listen(server);
  return {
    origin,
    fixture,
    close: () => close(server),
  };
}
