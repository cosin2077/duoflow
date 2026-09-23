import assert from "node:assert/strict";
import test from "node:test";
import { DriveAuthBroker, DriveAuthBrokerError } from "../../src/drive-auth/drive-auth-broker.js";

function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("托管 Drive broker 按 scope 启动、轮询并一次性消费授权结果", async () => {
  const requests: Array<{ url: string; method: string; body?: string }> = [];
  let pollCount = 0;
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    fetchImpl: async (input, init) => {
      const item = { url: String(input), method: String(init?.method || "GET") } as {
        url: string;
        method: string;
        body?: string;
      };
      if (typeof init?.body === "string") item.body = init.body;
      requests.push(item);
      if (String(input).includes("/oauth/google/handoff/start")) {
        return response(200, {
          type: "drive-auth-handoff",
          state: "broker-state",
          scope: "https://www.googleapis.com/auth/drive.file",
          authorize_url:
            "https://accounts.google.com/o/oauth2/v2/auth?state=google-state&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.file",
          expires_at: 601000,
        });
      }
      if (String(input).includes("/oauth/google/handoff/exchange")) {
        pollCount += 1;
        return pollCount === 1
          ? response(202, { status: "pending" })
          : response(200, {
              status: "completed",
              scope: "https://www.googleapis.com/auth/drive.file",
              access_token: "access",
              refresh_token: "refresh",
              token_type: "Bearer",
              expires_in: 3600,
            });
      }
      return response(404, { error: "unexpected" });
    },
    randomState: () => "broker-state",
    now: () => 1000,
  });

  const started = await broker.start("alice", "drive.file");
  assert.deepEqual(started, {
    state: "broker-state",
    authorizeUrl:
      "https://accounts.google.com/o/oauth2/v2/auth?state=google-state&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.file",
    scope: "https://www.googleapis.com/auth/drive.file",
    expiresAt: 601000,
  });
  assert.match(requests[0]?.url || "", /oauth\/google\/handoff\/start/);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(JSON.parse(requests[0]?.body || "{}").scope, "drive.file");

  const pending = await broker.poll("alice", "broker-state");
  assert.deepEqual(pending, { status: "pending" });
  await broker.complete("broker-state", "handoff-1");
  const delivered = await broker.poll("alice", "broker-state");
  assert.equal(delivered.status, "completed");
  if (delivered.status === "completed") assert.equal(delivered.token.access_token, "access");
  await assert.rejects(
    () => broker.poll("alice", "broker-state"),
    (error: unknown) => {
      assert.ok(error instanceof DriveAuthBrokerError);
      assert.equal(error.code, "DRIVE_AUTH_TRANSACTION_MISSING");
      return true;
    },
  );
  assert.equal(requests[0]?.url.includes("broker-secret"), false);
  assert.equal(requests[0]?.body?.includes("broker-secret"), false);
  const exchangeRequest = requests.find((request) =>
    request.url.includes("/oauth/google/handoff/exchange"),
  );
  assert.equal(JSON.parse(exchangeRequest?.body || "{}").client_id, "web-assist");
  assert.equal(JSON.parse(exchangeRequest?.body || "{}").scope, "drive.file");
});

test("Drive broker 拒绝带 query 的服务地址，避免路径拼接产生错误 URL", () => {
  assert.throws(
    () =>
      new DriveAuthBroker({
        baseUrl: "https://drive-auth.example.test?tenant=test",
        apiKey: "broker-secret",
        clientId: "web-assist",
      }),
    (error: unknown) =>
      error instanceof DriveAuthBrokerError && error.code === "DRIVE_AUTH_CONFIG_INVALID",
  );
});

test("Drive broker 兼容 handoff start 顶层省略 scope，但要求授权 URL 带精确权限", async () => {
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    randomState: () => "state-missing-scope",
    now: () => 1000,
    fetchImpl: async () =>
      response(200, {
        type: "drive-auth-handoff",
        state: "state-missing-scope",
        authorize_url:
          "https://accounts.google.com/o/oauth2/v2/auth?scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.file",
        expires_at: 601000,
      }),
  });

  const started = await broker.start("alice", "drive.file");
  assert.equal(started.scope, "https://www.googleapis.com/auth/drive.file");
});

test("Drive broker 拒绝 handoff start 顶层 scope 与授权 URL scope 不匹配", async () => {
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    randomState: () => "state-scope-mismatch",
    now: () => 1000,
    fetchImpl: async () =>
      response(200, {
        type: "drive-auth-handoff",
        state: "state-scope-mismatch",
        scope: "https://www.googleapis.com/auth/drive",
        authorize_url:
          "https://accounts.google.com/o/oauth2/v2/auth?scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.file",
        expires_at: 601000,
      }),
  });

  await assert.rejects(
    () => broker.start("alice", "drive.file"),
    (error: unknown) =>
      error instanceof DriveAuthBrokerError && error.code === "DRIVE_AUTH_SCOPE_MISMATCH",
  );
});

test("Drive broker 拒绝授权 URL 中重复的 scope 参数", async () => {
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    randomState: () => "state-duplicate-scope",
    now: () => 1000,
    fetchImpl: async () =>
      response(200, {
        type: "drive-auth-handoff",
        state: "state-duplicate-scope",
        authorize_url:
          "https://accounts.google.com/o/oauth2/v2/auth?scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.file&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive",
        expires_at: 601000,
      }),
  });

  await assert.rejects(
    () => broker.start("alice", "drive.file"),
    (error: unknown) =>
      error instanceof DriveAuthBrokerError && error.code === "DRIVE_AUTH_RESPONSE_INVALID",
  );
});

test("托管 Drive broker 拒绝跨用户轮询并按 scope 刷新", async () => {
  const requests: Array<{
    url: string;
    method: string;
    body?: string;
    headers?: Record<string, string>;
  }> = [];
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test/",
    apiKey: "broker-secret",
    clientId: "web-assist",
    fetchImpl: async (input, init) => {
      const item = { url: String(input), method: String(init?.method || "GET") } as {
        url: string;
        method: string;
        body?: string;
        headers?: Record<string, string>;
      };
      if (typeof init?.body === "string") item.body = init.body;
      if (init?.headers && typeof init.headers === "object" && !Array.isArray(init.headers))
        item.headers = Object.fromEntries(
          Object.entries(init.headers).map(([key, value]) => [key, String(value)]),
        );
      requests.push(item);
      if (String(input).includes("/oauth/google/handoff/start"))
        return response(200, {
          type: "drive-auth-handoff",
          state: "state-a",
          scope: "https://www.googleapis.com/auth/drive",
          authorize_url:
            "https://accounts.google.com/o/oauth2/v2/auth?scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive",
          expires_at: 601000,
        });
      if (String(input).includes("/oauth/google/refresh"))
        return response(200, {
          access_token: "fresh",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "https://www.googleapis.com/auth/drive",
        });
      return response(200, { status: "pending" });
    },
    randomState: () => "state-a",
    now: () => 1000,
  });
  await broker.start("alice", "drive");
  await assert.rejects(() => broker.poll("bob", "state-a"), /不属于当前用户/);
  const token = await broker.refresh("alice", "drive", "refresh-token");
  assert.equal(token.access_token, "fresh");
  const refresh = requests.at(-1);
  assert.equal(refresh?.method, "POST");
  assert.equal(JSON.parse(refresh?.body || "{}").scope, "drive");
  assert.equal(JSON.parse(refresh?.body || "{}").refresh_token, "refresh-token");
});

test("Drive broker refresh 缺失 scope 时继承请求权限，额外 scope 仍拒绝", async () => {
  let responseBody: Record<string, unknown> = {
    access_token: "access",
    token_type: "Bearer",
    refresh_token: "refresh",
    expires_in: 3600,
  };
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    fetchImpl: async () => response(200, responseBody),
    now: () => 1000,
  });
  const inherited = await broker.refresh("alice", "drive.file", "refresh");
  assert.equal(inherited.scope, "https://www.googleapis.com/auth/drive.file");
  responseBody = {
    ...responseBody,
    scope: "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive",
  };
  await assert.rejects(
    () => broker.refresh("alice", "drive.file", "refresh"),
    (error: unknown) =>
      error instanceof DriveAuthBrokerError && error.code === "DRIVE_AUTH_SCOPE_MISMATCH",
  );
  responseBody = {
    ...responseBody,
    scope: "https://www.googleapis.com/auth/drive.file",
    token_type: "Macaroni",
  };
  await assert.rejects(
    () => broker.refresh("alice", "drive.file", "refresh"),
    (error: unknown) =>
      error instanceof DriveAuthBrokerError && error.code === "DRIVE_AUTH_RESPONSE_INVALID",
  );
});

test("Drive broker 将失效 refresh token 映射为重新授权", async () => {
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    fetchImpl: async () => response(400, { error: "authorization_failed" }),
  });
  await assert.rejects(
    () => broker.refresh("alice", "drive.file", "refresh"),
    (error: unknown) => {
      assert.ok(error instanceof DriveAuthBrokerError);
      assert.equal(error.code, "DRIVE_AUTH_REAUTH_REQUIRED");
      assert.equal(error.statusCode, 502);
      return true;
    },
  );
});

test("Drive broker 将下游 scope/回调配置错误映射为可诊断错误", async () => {
  const scopeBroker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    fetchImpl: async () => response(403, { error: "scope_not_allowed" }),
  });
  await assert.rejects(
    () => scopeBroker.start("alice", "drive"),
    (error: unknown) => {
      assert.ok(error instanceof DriveAuthBrokerError);
      assert.equal(error.code, "DRIVE_AUTH_SCOPE_NOT_ALLOWED");
      assert.equal(error.statusCode, 403);
      return true;
    },
  );

  const handoffBroker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    fetchImpl: async () => response(503, { error: "handoff_not_configured" }),
  });
  await assert.rejects(
    () => handoffBroker.start("alice", "drive.file"),
    (error: unknown) => {
      assert.ok(error instanceof DriveAuthBrokerError);
      assert.equal(error.code, "DRIVE_AUTH_HANDOFF_NOT_CONFIGURED");
      assert.equal(error.statusCode, 503);
      return true;
    },
  );
});

test("重复回调或并发轮询只兑换一次 handoff code", async () => {
  let exchangeCalls = 0;
  let releaseExchange: (() => void) | undefined;
  const exchangeReady = new Promise<void>((resolve) => {
    releaseExchange = resolve;
  });
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    randomState: () => "state-concurrent",
    now: () => 1000,
    fetchImpl: async (input) => {
      if (String(input).includes("/oauth/google/handoff/start")) {
        return response(200, {
          state: "state-concurrent",
          authorize_url:
            "https://accounts.google.com/o/oauth2/v2/auth?scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.file",
          scope: "https://www.googleapis.com/auth/drive.file",
          expires_at: 601000,
        });
      }
      exchangeCalls += 1;
      await exchangeReady;
      return response(200, {
        access_token: "access-concurrent",
        refresh_token: "refresh-concurrent",
        token_type: "Bearer",
        expires_in: 3600,
        scope: "https://www.googleapis.com/auth/drive.file",
      });
    },
  });
  await broker.start("alice", "drive.file");
  const first = broker.complete("state-concurrent", "handoff-concurrent");
  const second = broker.complete("state-concurrent", "handoff-concurrent");
  const polled = broker.poll("alice", "state-concurrent");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(exchangeCalls, 1);
  releaseExchange?.();
  const [, , delivered] = await Promise.all([first, second, polled]);
  assert.equal(delivered.status, "completed");
  assert.equal(exchangeCalls, 1);
  await assert.rejects(() => broker.poll("alice", "state-concurrent"), /不存在或已过期/);
});

test("并发 poll 只向一个调用方交付已完成 token", async () => {
  let releaseExchange: (() => void) | undefined;
  const exchangeReady = new Promise<void>((resolve) => {
    releaseExchange = resolve;
  });
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    randomState: () => "state-poll-race",
    now: () => 1000,
    fetchImpl: async (input) => {
      if (String(input).includes("/oauth/google/handoff/start")) {
        return response(200, {
          state: "state-poll-race",
          authorize_url:
            "https://accounts.google.com/o/oauth2/v2/auth?scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.file",
          scope: "https://www.googleapis.com/auth/drive.file",
          expires_at: 601000,
        });
      }
      await exchangeReady;
      return response(200, {
        access_token: "access-poll-race",
        refresh_token: "refresh-poll-race",
        token_type: "Bearer",
        expires_in: 3600,
        scope: "https://www.googleapis.com/auth/drive.file",
      });
    },
  });

  await broker.start("alice", "drive.file");
  const complete = broker.complete("state-poll-race", "handoff-poll-race");
  await new Promise((resolve) => setImmediate(resolve));
  const firstPoll = broker.poll("alice", "state-poll-race");
  const secondPoll = broker.poll("alice", "state-poll-race");
  releaseExchange?.();
  await complete;

  const results = await Promise.allSettled([firstPoll, secondPoll]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  const rejected = results.find((result) => result.status === "rejected");
  assert.match(String(rejected?.reason?.message), /不存在或已过期/);
});

test("handoff 兑换跨过事务 TTL 后不会交付 token", async () => {
  let now = 1000;
  let releaseExchange: (() => void) | undefined;
  const exchangeReady = new Promise<void>((resolve) => {
    releaseExchange = resolve;
  });
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    ttlMs: 30_000,
    randomState: () => "state-expiring-exchange",
    now: () => now,
    fetchImpl: async (input) => {
      if (String(input).includes("/oauth/google/handoff/start")) {
        return response(200, {
          state: "state-expiring-exchange",
          authorize_url:
            "https://accounts.google.com/o/oauth2/v2/auth?scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.file",
          scope: "https://www.googleapis.com/auth/drive.file",
          expires_at: 601000,
        });
      }
      await exchangeReady;
      return response(200, {
        access_token: "late-access",
        refresh_token: "late-refresh",
        token_type: "Bearer",
        expires_in: 3600,
        scope: "https://www.googleapis.com/auth/drive.file",
      });
    },
  });

  await broker.start("alice", "drive.file");
  const complete = broker.complete("state-expiring-exchange", "handoff-expiring");
  await new Promise((resolve) => setImmediate(resolve));
  now = 31_000;
  releaseExchange?.();
  await assert.rejects(
    complete,
    (error: unknown) =>
      error instanceof DriveAuthBrokerError && error.code === "DRIVE_AUTH_TRANSACTION_EXPIRED",
  );
  await assert.rejects(
    () => broker.poll("alice", "state-expiring-exchange"),
    (error: unknown) =>
      error instanceof DriveAuthBrokerError && error.code === "DRIVE_AUTH_TRANSACTION_MISSING",
  );
});

test("兑换在 TTL 内完成但最终 poll 越过 TTL 时不会交付 token", async () => {
  let now = 1000;
  let advanceAfterExchangeCheck = false;
  const clock = () => {
    if (advanceAfterExchangeCheck) {
      advanceAfterExchangeCheck = false;
      const value = now;
      now = 31_000;
      return value;
    }
    return now;
  };
  let releaseExchange: (() => void) | undefined;
  const exchangeReady = new Promise<void>((resolve) => {
    releaseExchange = resolve;
  });
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    ttlMs: 30_000,
    randomState: () => "state-delivery-expired",
    now: clock,
    fetchImpl: async (input) => {
      if (String(input).includes("/oauth/google/handoff/start")) {
        return response(200, {
          state: "state-delivery-expired",
          authorize_url:
            "https://accounts.google.com/o/oauth2/v2/auth?scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.file",
          expires_at: 601000,
        });
      }
      await exchangeReady;
      advanceAfterExchangeCheck = true;
      return response(200, {
        access_token: "delivery-expired-access",
        refresh_token: "delivery-expired-refresh",
        token_type: "Bearer",
        expires_in: 3600,
        scope: "https://www.googleapis.com/auth/drive.file",
      });
    },
  });

  await broker.start("alice", "drive.file");
  const complete = broker.complete("state-delivery-expired", "handoff-delivery-expired");
  await new Promise((resolve) => setImmediate(resolve));
  const poll = broker.poll("alice", "state-delivery-expired");
  await new Promise((resolve) => setImmediate(resolve));
  releaseExchange?.();
  await complete;
  await assert.rejects(
    poll,
    (error: unknown) =>
      error instanceof DriveAuthBrokerError && error.code === "DRIVE_AUTH_TRANSACTION_EXPIRED",
  );
  await assert.rejects(
    () => broker.poll("alice", "state-delivery-expired"),
    (error: unknown) =>
      error instanceof DriveAuthBrokerError && error.code === "DRIVE_AUTH_TRANSACTION_MISSING",
  );
});

test("Drive auth 响应体未结束时也会按请求超时失败", async () => {
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    timeoutMs: 1000,
    fetchImpl: async (_input, init) =>
      ({
        json: () =>
          new Promise<never>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("body aborted")), {
              once: true,
            });
          }),
      }) as unknown as Response,
  });

  await assert.rejects(
    () => broker.start("alice", "drive.file"),
    (error: unknown) => {
      assert.ok(error instanceof DriveAuthBrokerError);
      assert.equal(error.code, "DRIVE_AUTH_TIMEOUT");
      assert.equal(error.statusCode, 503);
      return true;
    },
  );
});

test("Drive auth 请求超时会取消仍在读取的响应流", async () => {
  let cancelled = false;
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    timeoutMs: 1000,
    fetchImpl: async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull: () => new Promise<void>(() => {}),
        cancel: () => {
          cancelled = true;
        },
      });
      return new Response(stream, { status: 200 });
    },
  });

  await assert.rejects(() => broker.start("alice", "drive.file"), /超时/);
  assert.equal(cancelled, true);
});

test("Drive auth 拒绝超出上限的响应体", async () => {
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    fetchImpl: async () =>
      new Response(JSON.stringify({ padding: "x".repeat(70 * 1024) }), { status: 200 }),
  });
  await assert.rejects(
    () => broker.start("alice", "drive.file"),
    (error: unknown) => {
      assert.ok(error instanceof DriveAuthBrokerError);
      assert.equal(error.code, "DRIVE_AUTH_RESPONSE_TOO_LARGE");
      return true;
    },
  );
});

test("Drive auth 在无 ReadableStream 的响应实现中同样限制响应体", async () => {
  const broker = new DriveAuthBroker({
    baseUrl: "https://drive-auth.example.test",
    apiKey: "broker-secret",
    clientId: "web-assist",
    fetchImpl: async () =>
      ({
        status: 200,
        text: async () => JSON.stringify({ padding: "x".repeat(70 * 1024) }),
      }) as unknown as Response,
  });
  await assert.rejects(
    () => broker.start("alice", "drive.file"),
    (error: unknown) => {
      assert.ok(error instanceof DriveAuthBrokerError);
      assert.equal(error.code, "DRIVE_AUTH_RESPONSE_TOO_LARGE");
      return true;
    },
  );
});
