import test from "node:test";
import assert from "node:assert/strict";
import { createDashboardServer } from "../server.mjs";

const baseEnv = {
  NODE_ENV: "test",
  PRIMARY_LLM_ENDPOINT: "https://llm.example.test/v1/chat/completions",
  PRIMARY_LLM_API_KEY: "test-primary-secret",
  PRIMARY_LLM_MODEL: "test-primary",
  PRIMARY_LLM_ENCODING: "test-encoding",
  FALLBACK_LLM_ENDPOINT: "https://llm.example.test/v1/chat/completions",
  FALLBACK_LLM_API_KEY: "test-fallback-secret",
  FALLBACK_LLM_MODEL: "test-fallback",
  FALLBACK_LLM_ENCODING: "test-encoding"
};

async function startServer(options = {}) {
  const app = createDashboardServer({
    env: { ...baseEnv, ...(options.env || {}) },
    staticRoot: options.staticRoot,
    fetchImpl: options.fetchImpl || (async () => new Response(JSON.stringify({ text: "mock response" }), { status: 200 })),
    tokenizerFactory: options.tokenizerFactory || (async () => ({ encode: (value) => new Array(Math.max(1, Math.ceil(value.length / 4))).fill(1) }))
  });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const address = app.server.address();
  const origin = "http://127.0.0.1:" + address.port;
  return {
    ...app,
    origin,
    async close() { await new Promise((resolve, reject) => app.server.close((error) => error ? reject(error) : resolve())); }
  };
}
function payload(content = "서울 날씨를 요약해줘") {
  return { messages: [{ role: "user", content }], max_tokens: 500, limits: { max_calls_per_session: 999999 } };
}
async function post(origin, path, body, cookie = "", requestOrigin = origin) {
  return fetch(origin + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Origin": requestOrigin,
      ...(cookie ? { Cookie: cookie } : {})
    },
    body: JSON.stringify(body)
  });
}

test("health endpoint reports readiness without exposing provider secrets", async (t) => {
  const app = await startServer();
  t.after(() => app.close());
  const response = await fetch(app.origin + "/api/health");
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(data.llm, { primaryConfigured: true, fallbackConfigured: true });
  assert.equal(JSON.stringify(data).includes("test-primary-secret"), false);
});

test("primary endpoint proxies with server-owned model and output cap", async (t) => {
  let seen;
  const app = await startServer({ fetchImpl: async (url, init) => {
    seen = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ choices: [{ message: { content: "primary result" } }] }), { status: 200 });
  } });
  t.after(() => app.close());
  const response = await post(app.origin, "/api/llm/primary", payload());
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.text, "primary result");
  assert.equal(seen.body.model, "test-primary");
  assert.equal(seen.body.max_tokens, 500);
  assert.equal(seen.init.headers.Authorization, "Bearer test-primary-secret");
  assert.match(response.headers.get("set-cookie"), /HttpOnly/);
  assert.match(response.headers.get("set-cookie"), /SameSite=Strict/);
});

test("cross-origin requests are rejected before provider access", async (t) => {
  let calls = 0;
  const app = await startServer({ fetchImpl: async () => { calls += 1; return new Response("{}", { status: 200 }); } });
  t.after(() => app.close());
  const response = await post(app.origin, "/api/llm/primary", payload(), "", "https://attacker.example");
  const data = await response.json();
  assert.equal(response.status, 403);
  assert.equal(data.error.code, "ORIGIN_REJECTED");
  assert.equal(calls, 0);
});

test("server tokenizer rejects oversized input independently of client limits", async (t) => {
  let calls = 0;
  const app = await startServer({
    tokenizerFactory: async () => ({ encode: () => new Array(2001).fill(1) }),
    fetchImpl: async () => { calls += 1; return new Response("{}", { status: 200 }); }
  });
  t.after(() => app.close());
  const response = await post(app.origin, "/api/llm/primary", payload());
  const data = await response.json();
  assert.equal(response.status, 413);
  assert.equal(data.error.code, "INPUT_TOO_LARGE");
  assert.equal(calls, 0);
});

test("server session quota counts attempts and cannot be raised by client payload", async (t) => {
  let upstreamCalls = 0;
  const app = await startServer({ fetchImpl: async () => {
    upstreamCalls += 1;
    return new Response(JSON.stringify({ text: "ok" }), { status: 200 });
  } });
  t.after(() => app.close());
  let cookie = "";
  for (let i = 0; i < 20; i += 1) {
    const response = await post(app.origin, "/api/llm/primary", payload(), cookie);
    assert.equal(response.status, 200);
    cookie ||= response.headers.get("set-cookie").split(";")[0];
  }
  const limited = await post(app.origin, "/api/llm/fallback", payload(), cookie);
  const data = await limited.json();
  assert.equal(limited.status, 429);
  assert.equal(data.error.code, "SESSION_LIMIT");
  assert.equal(data.error.retryable, false);
  assert.equal(upstreamCalls, 20);
});

test("fallback endpoint uses fallback model credentials", async (t) => {
  let seen;
  const app = await startServer({ fetchImpl: async (url, init) => {
    seen = { init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ text: "fallback result" }), { status: 200 });
  } });
  t.after(() => app.close());
  const response = await post(app.origin, "/api/llm/fallback", payload());
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.text, "fallback result");
  assert.equal(seen.body.model, "test-fallback");
  assert.equal(seen.init.headers.Authorization, "Bearer test-fallback-secret");
});

test("upstream rate limit is retryable and provider diagnostic is not exposed", async (t) => {
  const app = await startServer({ fetchImpl: async () => new Response(JSON.stringify({ error: { message: "private provider diagnostic" } }), { status: 429 }) });
  t.after(() => app.close());
  const response = await post(app.origin, "/api/llm/primary", payload());
  const data = await response.json();
  assert.equal(response.status, 429);
  assert.equal(data.error.code, "UPSTREAM_RATE_LIMITED");
  assert.equal(data.error.retryable, true);
  assert.equal(JSON.stringify(data).includes("private provider diagnostic"), false);
});

test("invalid message roles are rejected before provider invocation", async (t) => {
  let calls = 0;
  const app = await startServer({ fetchImpl: async () => { calls += 1; return new Response("{}", { status: 200 }); } });
  t.after(() => app.close());
  const response = await post(app.origin, "/api/llm/primary", { messages: [{ role: "tool", content: "invalid" }] });
  const data = await response.json();
  assert.equal(response.status, 400);
  assert.equal(data.error.code, "INVALID_MESSAGES");
  assert.equal(calls, 0);
});

test("oversized upstream response is rejected without forwarding provider body", async (t) => {
  const oversized = "x".repeat(1024 * 1024 + 1);
  const app = await startServer({ fetchImpl: async () => new Response(oversized, { status: 200 }) });
  t.after(() => app.close());
  const response = await post(app.origin, "/api/llm/primary", payload());
  const data = await response.json();
  assert.equal(response.status, 502);
  assert.equal(data.error.code, "INVALID_PROVIDER_RESPONSE");
  assert.equal(JSON.stringify(data).includes(oversized.slice(0, 100)), false);
});

test("static entrypoint is served with security headers and .env is not exposed", async (t) => {
  const app = await startServer({ staticRoot: new URL("./fixtures/", import.meta.url).pathname });
  t.after(() => app.close());
  const home = await fetch(app.origin + "/");
  assert.equal(home.status, 200);
  assert.match(await home.text(), /서울 현재 기온 추적 정보판/);
  assert.match(home.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  const secret = await fetch(app.origin + "/.env");
  assert.equal(secret.status, 404);
});
