import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { randomBytes } from "node:crypto";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const LIMITS = Object.freeze({ maxInputTokens: 2000, maxOutputTokens: 500, timeoutSeconds: 10, maxRetries: 2, maxCallsPerSession: 20 });
const SESSION_COOKIE = "dashboard_session";
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_CONTENT_CHARS = 12000;
const STATIC_FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/llm_chain.js", ["llm_chain.js", "text/javascript; charset=utf-8"]],
  ["/LLM_API_CONTRACT.md", ["LLM_API_CONTRACT.md", "text/markdown; charset=utf-8"]],
  ["/README.md", ["README.md", "text/markdown; charset=utf-8"]]
]);

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store" });
  res.end(text);
}
function fail(res, status, code, message, retryable = false) {
  sendJson(res, status, { error: { code, message, retryable } });
}
function cookieValue(header, name) {
  for (const item of String(header || "").split(";")) {
    const index = item.indexOf("=");
    if (index > 0 && item.slice(0, index).trim() === name) return item.slice(index + 1).trim();
  }
  return "";
}
function providerConfig(env, kind) {
  const prefix = kind === "primary" ? "PRIMARY" : "FALLBACK";
  const apiKey = String(env[prefix + "_LLM_API_KEY"] || "").trim();
  const model = String(env[prefix + "_LLM_MODEL"] || "").trim();
  const endpoint = String(env[prefix + "_LLM_ENDPOINT"] || "https://api.openai.com/v1/chat/completions").trim();
  const encoding = String(env[prefix + "_LLM_ENCODING"] || "o200k_base").trim();
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return { configured: false, invalid: true };
    return { configured: Boolean(apiKey && model), invalid: false, apiKey, model, endpoint: url.href, encoding };
  } catch {
    return { configured: false, invalid: true };
  }
}
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error("요청 본문 크기가 제한을 초과했습니다."), { status: 413, code: "BODY_TOO_LARGE" });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("JSON 요청 본문을 해석할 수 없습니다."), { status: 400, code: "INVALID_JSON" }); }
}
function parseMessages(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > 20) {
    throw Object.assign(new Error("messages는 1~20개의 메시지 배열이어야 합니다."), { status: 400, code: "INVALID_MESSAGES" });
  }
  let chars = 0;
  const messages = body.messages.map((message) => {
    if (!message || typeof message !== "object" || Array.isArray(message) ||
        !["system", "user", "assistant"].includes(message.role) || typeof message.content !== "string") {
      throw Object.assign(new Error("허용되지 않은 메시지 형식입니다."), { status: 400, code: "INVALID_MESSAGES" });
    }
    chars += message.content.length;
    return { role: message.role, content: message.content };
  });
  if (chars > MAX_CONTENT_CHARS) throw Object.assign(new Error("요청 텍스트가 12,000자를 초과했습니다."), { status: 413, code: "INPUT_TOO_LARGE" });
  if (body.max_tokens !== undefined && (!Number.isInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > LIMITS.maxOutputTokens)) {
    throw Object.assign(new Error("max_tokens는 1~500 범위여야 합니다."), { status: 400, code: "INVALID_OUTPUT_LIMIT" });
  }
  return messages;
}
async function readProviderJson(response) {
  const maxBytes = 1024 * 1024;
  const advertised = Number(response.headers.get("content-length") || 0);
  if (advertised > maxBytes) {
    await response.body?.cancel();
    throw new Error("Provider response exceeds size limit");
  }
  if (!response.body) throw new Error("Provider response body is empty");
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("Provider response exceeds size limit");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function extractText(data) {
  if (typeof data?.text === "string") return data.text;
  if (typeof data?.output_text === "string") return data.output_text;
  if (typeof data?.output === "string") return data.output;
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => typeof part?.text === "string" ? part.text : "").join("");
  return "";
}

export function createDashboardServer(options = {}) {
  const env = options.env || process.env;
  const staticRoot = options.staticRoot || ROOT;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const now = options.now || Date.now;
  const makeSessionId = options.makeSessionId || (() => randomBytes(32).toString("hex"));
  const sessions = new Map();
  const encoders = new Map();

  function originAllowed(req) {
    let expected = String(env.PUBLIC_ORIGIN || "").trim();
    if (!expected) expected = (req.socket.encrypted ? "https://" : "http://") + String(req.headers.host || "localhost");
    try {
      const actualOrigin = new URL(String(req.headers.origin || "")).origin;
      const expectedUrl = new URL(expected);
      const fetchSite = req.headers["sec-fetch-site"];
      return actualOrigin === expectedUrl.origin && (!fetchSite || fetchSite === "same-origin");
    } catch { return false; }
  }

  function sessionFor(req, res) {
    const supplied = cookieValue(req.headers.cookie, SESSION_COOKIE);
    let session = /^[a-f0-9]{64}$/.test(supplied) ? sessions.get(supplied) : null;
    const timestamp = now();
    if (session && timestamp - session.lastSeenAt <= SESSION_TTL_MS) {
      session.lastSeenAt = timestamp;
      return session;
    }
    if (supplied) sessions.delete(supplied);
    for (const [key, value] of sessions) if (timestamp - value.lastSeenAt > SESSION_TTL_MS) sessions.delete(key);
    if (sessions.size >= 10000) throw Object.assign(new Error("서버 세션 용량을 초과했습니다."), { status: 503, code: "SERVER_SESSION_CAPACITY" });
    const id = makeSessionId();
    session = { calls: 0, lastSeenAt: timestamp };
    sessions.set(id, session);
    const secure = env.NODE_ENV === "production" || env.COOKIE_SECURE === "true";
    res.setHeader("Set-Cookie", SESSION_COOKIE + "=" + id + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400" + (secure ? "; Secure" : ""));
    return session;
  }

  async function inputTokenCount(messages, encoding) {
    let encoder = encoders.get(encoding);
    if (!encoder) {
      if (options.tokenizerFactory) encoder = await options.tokenizerFactory(encoding);
      else {
        const tokenizer = await import("js-tiktoken");
        encoder = tokenizer.getEncoding(encoding);
      }
      if (!encoder || typeof encoder.encode !== "function") throw new Error("토크나이저를 불러올 수 없습니다.");
      encoders.set(encoding, encoder);
    }
    const framed = messages.map((item) => item.role + "\n" + item.content).join("\n");
    return encoder.encode(framed).length + messages.length * 4 + 2;
  }

  async function handleLlm(req, res, kind) {
    if (!originAllowed(req)) return fail(res, 403, "ORIGIN_REJECTED", "허용되지 않은 요청 출처입니다.");
    if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
      return fail(res, 415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type은 application/json이어야 합니다.");
    }
    let messages;
    try { messages = parseMessages(await readBody(req)); }
    catch (error) { return fail(res, error.status || 400, error.code || "INVALID_REQUEST", error.message); }

    const provider = providerConfig(env, kind);
    if (provider.invalid) return fail(res, 503, "PROVIDER_CONFIGURATION_ERROR", "모델 endpoint 환경변수 설정이 올바르지 않습니다.");
    if (!provider.configured) return fail(res, 503, "PROVIDER_NOT_CONFIGURED", kind + " 모델의 서버 API key와 model을 설정해야 합니다.");

    let count;
    try { count = await inputTokenCount(messages, provider.encoding); }
    catch { return fail(res, 503, "TOKENIZER_UNAVAILABLE", "서버 토크나이저를 사용할 수 없습니다."); }
    if (count > LIMITS.maxInputTokens) return fail(res, 413, "INPUT_TOO_LARGE", "입력 토큰 상한을 초과했습니다 (" + count + "/2000).");

    let session;
    try { session = sessionFor(req, res); }
    catch (error) { return fail(res, error.status || 503, error.code || "SESSION_UNAVAILABLE", error.message); }
    if (session.calls >= LIMITS.maxCallsPerSession) return fail(res, 429, "SESSION_LIMIT", "서버 세션 호출 상한(20회)에 도달했습니다.");
    session.calls += 1;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LIMITS.timeoutSeconds * 1000);
    try {
      const upstream = await fetchImpl(provider.endpoint, {
        method: "POST",
        redirect: "error",
        headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + provider.apiKey },
        body: JSON.stringify({ model: provider.model, messages, max_tokens: LIMITS.maxOutputTokens }),
        signal: controller.signal
      });
      let data;
      try { data = await readProviderJson(upstream); }
      catch {
        return fail(res, 502, "INVALID_PROVIDER_RESPONSE", "모델 제공자의 응답이 올바르지 않거나 크기 제한을 초과했습니다.", true);
      }
      if (!upstream.ok) {
        const retryable = upstream.status === 408 || upstream.status === 429 || upstream.status >= 500;
        return fail(res, upstream.status === 429 ? 429 : 502,
          upstream.status === 429 ? "UPSTREAM_RATE_LIMITED" : "UPSTREAM_REJECTED",
          "모델 제공자 요청이 실패했습니다 (HTTP " + upstream.status + ").", retryable);
      }
      const text = extractText(data);
      if (!text.trim()) return fail(res, 502, "EMPTY_PROVIDER_RESPONSE", "모델 제공자 응답에 텍스트가 없습니다.", true);
      return sendJson(res, 200, { text, provider: String(data.provider || data.model || provider.model).slice(0, 100) });
    } catch {
      if (controller.signal.aborted) return fail(res, 504, "UPSTREAM_TIMEOUT", "모델 응답 시간이 10초를 초과했습니다.", true);
      return fail(res, 502, "UPSTREAM_CONNECTION_ERROR", "모델 제공자에 연결할 수 없습니다.", true);
    } finally { clearTimeout(timer); }
  }

  const server = createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' https://api.open-meteo.com; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    let pathname;
    try { pathname = new URL(req.url, "http://localhost").pathname; }
    catch { return sendJson(res, 400, { error: "잘못된 URL입니다." }); }

    if (pathname === "/api/health" && req.method === "GET") {
      const primary = providerConfig(env, "primary");
      const fallback = providerConfig(env, "fallback");
      return sendJson(res, 200, {
        status: "ok",
        llm: { primaryConfigured: primary.configured, fallbackConfigured: fallback.configured },
        limits: { maxInputTokens: 2000, maxOutputTokens: 500, timeoutSeconds: 10, maxRetries: 2, maxCallsPerSession: 20 }
      });
    }
    if (pathname === "/api/llm/primary" || pathname === "/api/llm/fallback") {
      if (req.method !== "POST") { res.setHeader("Allow", "POST"); return fail(res, 405, "METHOD_NOT_ALLOWED", "POST 메서드만 허용됩니다."); }
      return handleLlm(req, res, pathname.endsWith("/primary") ? "primary" : "fallback");
    }
    if (req.method !== "GET" && req.method !== "HEAD") { res.setHeader("Allow", "GET, HEAD"); return sendJson(res, 405, { error: "허용되지 않은 메서드입니다." }); }
    const asset = STATIC_FILES.get(pathname);
    if (!asset) return sendJson(res, 404, { error: "요청한 파일을 찾을 수 없습니다." });
    try {
      const [filename, type] = asset;
      const file = await readFile(path.join(staticRoot, filename));
      res.writeHead(200, { "Content-Type": type, "Content-Length": file.length, "Cache-Control": filename === "index.html" ? "no-cache" : "public, max-age=300" });
      return res.end(req.method === "HEAD" ? undefined : file);
    } catch { return sendJson(res, 500, { error: "정적 파일을 읽지 못했습니다." }); }
  });
  return { server, sessions };
}

const directRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (directRun) {
  if (process.env.NODE_ENV === "production") {
    if (!process.env.PUBLIC_ORIGIN) throw new Error("운영 환경에서는 PUBLIC_ORIGIN이 필요합니다.");
    const origin = new URL(process.env.PUBLIC_ORIGIN);
    if (origin.protocol !== "https:" || origin.origin !== process.env.PUBLIC_ORIGIN.replace(/\/$/, "")) throw new Error("운영 PUBLIC_ORIGIN은 경로가 없는 HTTPS origin이어야 합니다.");
  }
  const port = Number(process.env.PORT || 3000);
  const app = createDashboardServer();
  app.server.listen(port, "0.0.0.0", () => process.stdout.write("Dashboard server listening on port " + port + "\n"));
}
