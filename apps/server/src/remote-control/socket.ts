import type http from "node:http";

import { WebSocketServer } from "ws";

import { authenticate } from "../auth";
import type { ServerConfig } from "../config";

const SOCKET_PATH = "/remote/assist/api/remote-control/socket";

export interface RemoteControlSocketNotifier {
  notify(username: string, taskId: string): void;
}

export function attachRemoteControlSocket(
  server: http.Server,
  config: ServerConfig,
): RemoteControlSocketNotifier {
  const socket = new WebSocketServer({ noServer: true });
  const clients = new Map<string, Set<import("ws").WebSocket>>();
  server.on("upgrade", (request, connection, head) => {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname !== SOCKET_PATH) return;
    const user = authenticate(request.headers.authorization, config.authUsers);
    if (!user) {
      connection.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      connection.destroy();
      return;
    }
    socket.handleUpgrade(request, connection, head, (client) => {
      const set = clients.get(user.username) ?? new Set();
      set.add(client);
      clients.set(user.username, set);
      client.on("close", () => {
        set.delete(client);
        if (set.size === 0) clients.delete(user.username);
      });
    });
  });
  return {
    notify(username, taskId) {
      const message = JSON.stringify({ type: "remote-control.task.available", taskId });
      for (const client of clients.get(username) ?? []) {
        if (client.readyState === client.OPEN) client.send(message);
      }
    },
  };
}
