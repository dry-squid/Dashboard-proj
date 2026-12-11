"use strict";

(() => {
  // SPEC_LIMITS.json의 공통 정책과 동기화한다. 실제 토큰/세션 한도는 서버 프록시도 반드시 검증해야 한다.
  const LIMITS = Object.freeze({
    maxInputTokens: 2000,
    maxOutputTokens: 500,
    timeoutSeconds: 10,
    maxRetries: 2,
    maxCallsPerSession: 20
  });
  const SESSION_KEY = "llm-chain-calls-v1";
  const PRIMARY_ENDPOINT = "/api/llm/primary";
  const FALLBACK_ENDPOINT = "/api/llm/fallback";
  const byId = (id) => document.getElementById(id);
  let busy = false;
  let storageError = "";

  function usedCalls() {
    const value = sessionStorage.getItem(SESSION_KEY);
    if (value === null) return 0;
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > LIMITS.maxCallsPerSession) {
      throw new Error("세션 호출 카운터가 손상되어 요청을 차단했습니다. 새 브라우저 세션에서 다시 시작하세요.");
    }
    return parsed;
  }

  function reserveCall() {
    const used = usedCalls();
    if (used >= LIMITS.maxCallsPerSession) {
      const error = new Error(`세션 호출 상한(${LIMITS.maxCallsPerSession}회)에 도달했습니다.`);
      error.code = "session-limit";
      throw error;
    }
    // 요청 전 선점하므로 실패·재시도도 모두 세션 상한에 포함된다.
    try {
      sessionStorage.setItem(SESSION_KEY, String(used + 1));
    } catch (_) {
      storageError = "이 브라우저에서 세션 호출 상한을 저장할 수 없어 요청을 차단합니다.";
      const error = new Error(storageError);
      error.code = "quota-storage";
      throw error;
    }
    updateCounter();
    return used + 1;
  }

  function estimateInputTokens(text) {
    // 보수적인 UTF-8 바이트 근사치(+메시지 프레임 여유). 토크나이저별 정확한 값은 서버에서 재검증한다.
    return Math.ceil(new TextEncoder().encode(text).length / 2) + 16;
  }

  function updateCounter() {
    const counter = byId("llm-call-count");
    if (!counter) return;
    try {
      counter.textContent = `${usedCalls()} / ${LIMITS.maxCallsPerSession}회`;
      if (!storageError) storageError = "";
    } catch (_) {
      storageError = "이 브라우저에서 세션 호출 상한을 저장할 수 없어 요청을 차단합니다.";
      counter.textContent = `확인 불가 / ${LIMITS.maxCallsPerSession}회`;
    }
    updateControls();
  }

  function updateControls() {
    const input = byId("llm-prompt");
    const button = byId("llm-call");
    const estimate = byId("llm-input-estimate");
    if (!input || !button || !estimate) return;
    const text = input.value.trim();
    let count = 0;
    try { count = estimateInputTokens(text); }
    catch (_) { estimate.textContent = "입력 크기를 계산할 수 없습니다."; button.disabled = true; return; }
    estimate.textContent = `입력 추정 ${count} / ${LIMITS.maxInputTokens} 토큰 · 출력 최대 ${LIMITS.maxOutputTokens} 토큰`;
    let quotaReached = false;
    try { quotaReached = usedCalls() >= LIMITS.maxCallsPerSession; }
    catch (_) { storageError = "이 브라우저에서 세션 호출 상한을 저장할 수 없어 요청을 차단합니다."; }
    button.disabled = busy || !text || count > LIMITS.maxInputTokens || quotaReached || Boolean(storageError);
  }

  function endpointUrl(path) {
    const url = new URL(path, window.location.origin);
    if (url.origin !== window.location.origin) throw new Error("LLM 프록시는 같은 출처의 경로만 허용됩니다.");
    return url.href;
  }

  async function callEndpoint(path, prompt) {
    reserveCall();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LIMITS.timeoutSeconds * 1000);
    try {
      let response;
      try {
        response = await fetch(endpointUrl(path), {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Accept": "application/json", "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            messages: [{ role: "user", content: prompt }],
            max_tokens: LIMITS.maxOutputTokens,
            limits: {
              max_input_tokens_per_call: LIMITS.maxInputTokens,
              max_output_tokens_per_call: LIMITS.maxOutputTokens,
              timeout_seconds: LIMITS.timeoutSeconds,
              max_retries: LIMITS.maxRetries,
              max_calls_per_session: LIMITS.maxCallsPerSession
            }
          })
        });
      } catch (cause) {
        const error = new Error(controller.signal.aborted ? `요청 시간이 초과되었습니다 (${LIMITS.timeoutSeconds}초).` : "LLM 프록시에 연결할 수 없습니다.");
        error.retryable = true;
        error.cause = cause;
        throw error;
      }

      let data;
      try { data = await response.json(); }
      catch (cause) {
        const error = new Error("LLM 프록시 응답을 JSON으로 읽을 수 없습니다.");
        error.cause = cause;
        throw error;
      }
      if (!response.ok) {
        const apiError = data?.error || {};
        const error = new Error(apiError.message || `LLM ${path === PRIMARY_ENDPOINT ? "1차" : "2차"} 호출 실패 (HTTP ${response.status}).`);
        error.status = response.status;
        error.serverCode = apiError.code || "";
        error.retryable = typeof apiError.retryable === "boolean"
          ? apiError.retryable
          : response.status === 408 || response.status === 429 || response.status >= 500;
        if (error.serverCode === "SESSION_LIMIT") error.code = "session-limit";
        if (["INPUT_TOO_LARGE", "INVALID_REQUEST", "INVALID_MESSAGES", "INVALID_OUTPUT_LIMIT"].includes(error.serverCode)) {
          error.code = "terminal-request-error";
        }
        throw error;
      }
      const text = typeof data?.text === "string" ? data.text
        : typeof data?.output === "string" ? data.output
          : typeof data?.choices?.[0]?.message?.content === "string" ? data.choices[0].message.content
            : "";
      if (!text.trim()) throw new Error("LLM 프록시 응답에 text, output 또는 choices[0].message.content가 없습니다.");
      return { text, provider: data.provider || data.model || (path === PRIMARY_ENDPOINT ? "primary" : "fallback") };
    } finally {
      clearTimeout(timer);
    }
  }

  function wait(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  async function callChain(prompt) {
    let primaryError;
    for (let retry = 0; retry <= LIMITS.maxRetries; retry += 1) {
      try {
        const result = await callEndpoint(PRIMARY_ENDPOINT, prompt);
        return { ...result, usedFallback: false };
      } catch (error) {
        primaryError = error;
        if (error.code === "session-limit" || error.code === "quota-storage" || !error.retryable || retry === LIMITS.maxRetries) break;
        await wait(250 * (retry + 1));
      }
    }

    if (["session-limit", "quota-storage", "terminal-request-error"].includes(primaryError?.code)) throw primaryError;
    // 1차 모델의 비재시도 오류 또는 최대 재시도 후 2차 endpoint를 한 번 호출한다.
    try {
      const result = await callEndpoint(FALLBACK_ENDPOINT, prompt);
      return { ...result, usedFallback: true };
    } catch (fallbackError) {
      throw new Error(`1차 호출 실패: ${primaryError?.message || "알 수 없는 오류"} / 2차 호출 실패: ${fallbackError.message || "알 수 없는 오류"}`);
    }
  }

  async function run() {
    const input = byId("llm-prompt");
    const button = byId("llm-call");
    const status = byId("llm-status");
    const output = byId("llm-output");
    if (!input || !button || !status || !output || busy) return;
    const prompt = input.value.trim();
    const estimated = estimateInputTokens(prompt);
    if (!prompt) { status.textContent = "요청 내용을 입력하세요."; return; }
    if (estimated > LIMITS.maxInputTokens) { status.textContent = `입력 상한 초과: 추정 ${estimated} 토큰입니다.`; return; }
    if (storageError) { status.textContent = storageError; return; }

    busy = true;
    button.disabled = true;
    output.textContent = "";
    status.textContent = "1차 LLM 호출 중… (각 요청 제한 10초)";
    try {
      const result = await callChain(prompt);
      output.textContent = result.text;
      status.textContent = `${result.usedFallback ? "1차 실패 후 2차 폴백 성공" : "1차 호출 성공"} · ${result.provider}`;
    } catch (error) {
      status.textContent = error.message || "LLM 호출 중 오류가 발생했습니다.";
    } finally {
      busy = false;
      updateCounter();
      updateControls();
    }
  }

  function init() {
    const input = byId("llm-prompt");
    const button = byId("llm-call");
    if (!input || !button || button.dataset.llmReady === "true") return;
    button.dataset.llmReady = "true";
    input.addEventListener("input", updateControls);
    button.addEventListener("click", run);
    updateCounter();
    updateControls();
    byId("llm-status").textContent = "서버 연결 상태를 확인하고 있습니다.";
    fetch("/api/health", { credentials: "same-origin", cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("health check failed");
        return response.json();
      })
      .then((health) => {
        const primary = Boolean(health?.llm?.primaryConfigured);
        const fallback = Boolean(health?.llm?.fallbackConfigured);
        byId("llm-status").textContent = primary && fallback
          ? "서버 연결됨 · 1차 및 2차 모델 설정 완료"
          : primary || fallback
            ? "서버 연결됨 · 한쪽 모델 설정만 완료됨. 서버 환경변수를 확인하세요."
            : "서버 연결됨 · 모델 API key/model 설정이 필요합니다.";
      })
      .catch(() => {
        byId("llm-status").textContent = "LLM 서버에 연결할 수 없습니다. 정적 파일만 배포했거나 서버 주소·라우팅을 확인해야 합니다.";
      });
  }

  window.MultiLlmChain = Object.freeze({ init, limits: LIMITS });
  init();
})();
