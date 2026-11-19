import { createServer } from "node:http";
import { createAgentEvaluationFixture } from "./agent-evaluation-fixture.mjs";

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

export async function startAgentEvaluationServer({ randomizedAnswer = false } = {}) {
  let fixture;
  const makeServer = () =>
    createServer(async (incoming, outgoing) => {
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
        if (new URL(request.url).pathname === "/cases/unknown-write/timeout") {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        outgoing.writeHead(result.status, Object.fromEntries(result.headers));
        outgoing.end(Buffer.from(await result.arrayBuffer()));
      } catch {
        outgoing.writeHead(500);
        outgoing.end("Fixture error");
      }
    });

  const primary = makeServer();
  const frame = makeServer();
  try {
    const frameOrigin = await listen(frame);
    fixture = createAgentEvaluationFixture({ frameOrigin, randomizedAnswer });
    const origin = await listen(primary);
    return {
      origin,
      frameOrigin,
      fixture,
      close: async () => {
        await Promise.all([close(primary), close(frame)]);
      },
    };
  } catch (error) {
    if (primary.listening) await close(primary);
    if (frame.listening) await close(frame);
    throw error;
  }
}
