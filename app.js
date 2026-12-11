"use strict";

(() => {
  const SOURCE_URL = "https://api.open-meteo.com/v1/forecast?latitude=37.5665&longitude=126.9780&current=temperature_2m&temperature_unit=celsius&timezone=Asia%2FSeoul";
  const SOURCE_NAME = "Open-Meteo Forecast API";
  const TIME_ZONE = "Asia/Seoul";
  const HISTORY_KEY = "public-temperature-board-live-v1";
  const MAX_HISTORY = 180;
  const el = (id) => document.getElementById(id);
  const fmt = (value, unit = "°C") => `${Number(value).toFixed(1)} ${unit}`;
  const dateTime = (value) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "출처 시각을 확인할 수 없습니다" : new Intl.DateTimeFormat("ko-KR", { timeZone: TIME_ZONE, dateStyle: "medium", timeStyle: "medium", hour12: false }).format(date) + " KST";
  };
  const keyForTime = (value) => {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(value));
    const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${map.year}-${map.month}-${map.day}`;
  };
  const liveStatus = (text, kind) => { el("live-status").textContent = text; el("live-status").dataset.kind = kind; };
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const loadHistory = () => {
    try {
      const value = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
      return Array.isArray(value) ? value.filter((item) => item && typeof item.dateKey === "string" && Number.isFinite(item.value)) : [];
    } catch (_) { return []; }
  };
  let history = loadHistory();
  let lastActual = null;

  function saveHistory() {
    history = history.slice(-MAX_HISTORY);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); return true; }
    catch (_) { return false; }
  }
  function urlLink(url) {
    return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`;
  }
  function renderHistory() {
    const tbody = el("live-history");
    if (!history.length) {
      tbody.innerHTML = '<tr><td colspan="6">실제 기록이 없습니다.</td></tr>';
      el("daily-change").textContent = "비교할 기록이 부족합니다";
      return;
    }
    const sorted = [...history].sort((a, b) => a.dateKey.localeCompare(b.dateKey));
    tbody.innerHTML = sorted.slice().reverse().map((item) => `<tr><td>${escapeHtml(item.dateKey)}</td><td>${fmt(item.value, item.unit || "°C")}</td><td>${escapeHtml(item.unit || "°C")}</td><td>${escapeHtml(dateTime(item.observedAt))}</td><td>${escapeHtml(dateTime(item.fetchedAt))}</td><td>${urlLink(item.sourceUrl)}</td></tr>`).join("");
    if (sorted.length < 2) el("daily-change").textContent = "비교할 기록이 부족합니다 (서로 다른 날짜 2건 필요)";
    else {
      const previous = sorted[sorted.length - 2], latest = sorted[sorted.length - 1];
      const delta = latest.value - previous.value;
      el("daily-change").textContent = `${delta > 0 ? "+" : ""}${delta.toFixed(1)} °C (${previous.dateKey} → ${latest.dateKey})`;
    }
    el("today-key").textContent = keyForTime(Date.now());
  }
  function renderProof(record, raw) {
    if (!raw || !raw.current) return;
    const unit = record.unit || "°C";
    el("proof-row").innerHTML = `<tr><td>${fmt(raw.current.temperature_2m, unit)}</td><td>${fmt(record.value, unit)}</td><td>${fmt(record.value, unit)}</td><td>${escapeHtml(dateTime(record.observedAt))}</td><td>${urlLink(record.sourceUrl)}</td></tr>`;
    el("raw-response").textContent = JSON.stringify(raw, null, 2);
  }
  function renderActual(record) {
    el("live-value").textContent = fmt(record.value, record.unit || "°C");
    el("source-time").textContent = dateTime(record.observedAt);
    el("fetched-time").textContent = dateTime(record.fetchedAt);
    el("today-key").textContent = record.dateKey;
    renderHistory();
  }
  function sourceTimestamp(value) {
    // Open-Meteo의 Asia/Seoul 로컬 시각에 KST offset을 붙여 브라우저 기본시간대 영향을 차단한다.
    if (/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return `${value}:00+09:00`;
    if (/^\d{4}-\d\d-\d\d$/.test(value)) return `${value}T00:00:00+09:00`;
    return value;
  }
  async function fetchLive() {
    const button = el("fetch-live");
    button.disabled = true;
    liveStatus("조회 중", "neutral");
    el("live-message").dataset.kind = "";
    el("live-message").textContent = "Open-Meteo 공개 API에 요청 중입니다. 응답 지연 시 네트워크를 확인하세요.";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      let response;
      try { response = await fetch(SOURCE_URL, { signal: controller.signal, cache: "no-store" }); }
      catch (error) {
        if (error.name === "AbortError") throw Object.assign(new Error("요청 시간이 초과되었습니다 (10초)."), { code: "timeout" });
        if (!navigator.onLine) throw Object.assign(new Error("인터넷 연결이 오프라인입니다."), { code: "offline" });
        throw Object.assign(new Error("데이터 소스에 연결할 수 없습니다. 네트워크 또는 CORS 상태를 확인하세요."), { code: "network" });
      }
      if (response.status === 401 || response.status === 403) throw Object.assign(new Error(`데이터 소스가 요청을 거부했습니다 (HTTP ${response.status}).`), { code: "denied" });
      if (response.status === 429) throw Object.assign(new Error("데이터 소스의 호출 제한에 도달했습니다 (HTTP 429). 잠시 기다린 뒤 재시도하세요."), { code: "rate-limit" });
      if (!response.ok) throw Object.assign(new Error(`데이터 소스 오류 (HTTP ${response.status}). 잠시 뒤 다시 조회하세요.`), { code: "http" });
      let data;
      try { data = await response.json(); }
      catch (error) {
        if (error.name === "AbortError") throw Object.assign(new Error("응답 대기 시간이 초과되었습니다 (10초)."), { code: "timeout" });
        throw Object.assign(new Error("응답을 JSON으로 읽을 수 없습니다. 잠시 뒤 다시 조회하세요."), { code: "schema" });
      }
      if (!data || !data.current || typeof data.current.temperature_2m !== "number" || typeof data.current.time !== "string" || data.current_units?.temperature_2m !== "°C") {
        throw Object.assign(new Error("응답 형식 또는 단위가 예상과 다릅니다. 이전 값은 보존했습니다."), { code: "schema" });
      }
      const fetchedAt = new Date().toISOString();
      const record = { dateKey: keyForTime(fetchedAt), value: data.current.temperature_2m, unit: data.current_units.temperature_2m, observedAt: sourceTimestamp(data.current.time), fetchedAt, sourceUrl: SOURCE_URL, sourceName: SOURCE_NAME, raw: data };
      const index = history.findIndex((item) => item.dateKey === record.dateKey);
      if (index >= 0) history[index] = record; else history.push(record);
      const saved = saveHistory();
      lastActual = record;
      renderActual(record);
      renderProof(record, data);
      liveStatus("최신 조회 성공", "fresh");
      el("live-message").dataset.kind = saved ? "" : "warning";
      el("live-message").textContent = saved
        ? `성공: ${record.dateKey} KST 기록을 ${index >= 0 ? "갱신" : "새로 저장"}했습니다. 공개 응답을 브라우저에 보관합니다.`
        : `조회는 성공했지만 브라우저 저장소 기록에 실패했습니다. 저장 공간이나 개인정보 보호 설정을 확인하세요.`;
    } catch (error) {
      const message = error.message || "알 수 없는 조회 오류가 발생했습니다.";
      if (!lastActual && history.length) lastActual = [...history].sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt))[0];
      if (lastActual) {
        renderActual(lastActual);
        renderProof(lastActual, lastActual.raw);
      }
      liveStatus(lastActual ? "오래된 값 · stale" : "조회 실패", lastActual ? "stale" : "error");
      el("live-message").dataset.kind = error.code === "rate-limit" ? "warning" : "error";
      el("live-message").textContent = `${message} ${lastActual ? `마지막 정상값 ${fmt(lastActual.value, lastActual.unit || "°C")} (${dateTime(lastActual.observedAt)})은 유지됩니다.` : "저장된 정상값은 없습니다."}`;
    } finally {
      clearTimeout(timer);
      button.disabled = false;
    }
  }

  // 합성 테스트 전용 adapter. 실제 API의 fetch 경로·실제 기록 저장소와 분리한다.
  const synthetic = {
    history: [], lastGood: null, errorCode: "none", status: "fresh", replayLog: [],
    fixtures: {
      "d1a": { type: "success", date: "2099-01-10", time: "2099-01-10T09:00", value: 3.2, unit: "°C" },
      "d1b": { type: "success", date: "2099-01-10", time: "2099-01-10T15:00", value: 5.4, unit: "°C" },
      "d1c": { type: "success", date: "2099-01-10", time: "2099-01-10T17:00", value: 6.1, unit: "°C" },
      "delay": { type: "failure", code: "timeout", title: "응답 지연", description: "모의 응답이 10초 제한을 넘었습니다.", action: "네트워크 상태를 확인하고 재시도를 선택하세요." },
      "http-denied": { type: "failure", code: "http_403", title: "접근 거부 (HTTP 403)", description: "외부 데이터 소스가 모의 요청을 거부했습니다.", action: "공개 API의 접근 정책을 확인하세요. 이 데모에는 키를 입력하지 마세요." },
      "rate-limit": { type: "failure", code: "rate_limited", title: "호출 제한 (HTTP 429)", description: "모의 호출 제한 응답을 받았습니다.", action: "잠시 기다린 뒤 다시 시도하세요." },
      "offline": { type: "failure", code: "offline", title: "오프라인", description: "모의 네트워크 단절 상태입니다.", action: "인터넷 연결을 복구한 뒤 다시 시도하세요." },
      "schema-change": { type: "failure", code: "schema_changed", title: "응답 형식 변경", description: "모의 응답에서 current.temperature_2m 필드를 찾지 못했습니다.", action: "응답 스키마를 점검하고 adapter를 갱신한 뒤 재시도하세요." },
      "recover-d2": { type: "success", date: "2099-01-11", time: "2099-01-11T09:00", value: 4.1, unit: "°C" }
    }
  };
  function renderSynthetic() {
    const tbody = el("fixture-history");
    tbody.innerHTML = synthetic.history.length
      ? [...synthetic.history].sort((a, b) => a.date.localeCompare(b.date)).map((r) => `<tr><td>${escapeHtml(r.date)}</td><td>${fmt(r.value, r.unit)}</td><td>${escapeHtml(r.unit)}</td><td>합성 · ${r.stale ? "stale" : "fresh"}</td></tr>`).join("")
      : '<tr><td colspan="4">합성 기록이 없습니다.</td></tr>';
    if (synthetic.lastGood) el("fixture-value").textContent = `${fmt(synthetic.lastGood.value, synthetic.lastGood.unit)} · ${synthetic.lastGood.date}`;
    el("fixture-state").textContent = `${synthetic.status} / ${synthetic.errorCode}`;
    el("fixture-state").dataset.kind = synthetic.status === "fresh" ? "fresh" : "stale";
  }
  function playFixture(name) {
    if (name === "clear") {
      synthetic.history = []; synthetic.lastGood = null; synthetic.errorCode = "none"; synthetic.status = "fresh"; synthetic.replayLog = [];
      el("fixture-value").textContent = "fixture 대기";
      el("fixture-message").textContent = "합성 재생은 공개 API를 호출하거나 실제 기록을 변경하지 않습니다.";
      el("fixture-next").textContent = ""; renderSynthetic(); return;
    }
    if (name === "run-all") {
      synthetic.history = []; synthetic.lastGood = null; synthetic.errorCode = "none"; synthetic.status = "fresh"; synthetic.replayLog = [];
      for (const step of ["d1a", "d1b", "d1c", "delay", "http-denied", "rate-limit", "offline", "schema-change", "recover-d2"]) playFixture(step);
      el("fixture-message").textContent = `전체 재생 완료: D1-A→D1-B→D1-C (같은 합성 날짜 3회), 지연·403·429·오프라인·스키마 변경, recover-d2. — 합성 전용.`;
      el("fixture-next").textContent = "검증: 2099-01-10 한 건(마지막 값 6.1 갱신), 2099-01-11 한 건(값 4.1 추가), 총 2건이며 복구 후 fresh / none입니다.";
      renderSynthetic(); return;
    }
    const fixture = synthetic.fixtures[name];
    if (!fixture) return;
    if (fixture.type === "success") {
      const record = { date: fixture.date, value: fixture.value, unit: fixture.unit, observedAt: fixture.time, stale: false };
      // 복구 성공 후 현재값 stale 표시를 해제한다. 날짜별 기록은 성공마다 upsert 한다.
      synthetic.history = synthetic.history.map((item) => ({ ...item, stale: false }));
      const index = synthetic.history.findIndex((item) => item.date === record.date);
      if (index >= 0) synthetic.history[index] = record; else synthetic.history.push(record);
      synthetic.lastGood = record; synthetic.status = "fresh"; synthetic.errorCode = "none";
      synthetic.replayLog.push(name);
      el("fixture-message").textContent = `${name} 정상 합성 응답: ${record.date} ${fmt(record.value, record.unit)} 저장. 같은 날짜면 한 건을 갱신합니다.`;
      el("fixture-next").textContent = name === "recover-d2"
        ? "복구 확인: fresh / none. 새 합성 날짜 2099-01-11 기록은 정확히 1건 추가되었습니다. (합성값이며 실제 날짜 증거가 아님)"
        : "다음 실패 fixture를 재생해 마지막 정상값 유지와 stale 상태를 확인하세요.";
    } else {
      synthetic.status = "stale"; synthetic.errorCode = fixture.code;
      if (synthetic.lastGood) {
        const index = synthetic.history.findIndex((item) => item.date === synthetic.lastGood.date);
        if (index >= 0) synthetic.history[index] = { ...synthetic.history[index], stale: true };
      }
      synthetic.replayLog.push(name);
      el("fixture-message").textContent = `${fixture.title}: ${fixture.description} ${synthetic.lastGood ? `마지막 정상값 ${fmt(synthetic.lastGood.value, synthetic.lastGood.unit)} (${synthetic.lastGood.date})을 지우지 않고 stale로 유지합니다.` : "아직 유지할 정상값이 없습니다."}`;
      el("fixture-next").textContent = `다음 조치: ${fixture.action} 마지막 정상값 복구 확인에는 recover-d2를 누르세요.`;
    }
    renderSynthetic();
  }
  document.querySelectorAll("[data-fixture]").forEach((button) => button.addEventListener("click", () => playFixture(button.dataset.fixture)));
  el("fetch-live").addEventListener("click", fetchLive);
  renderHistory();
  el("today-key").textContent = keyForTime(Date.now());
  if (history.length) {
    lastActual = [...history].sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt))[0];
    renderActual(lastActual);
    renderProof(lastActual, lastActual.raw);
    liveStatus("저장된 값 · stale", "stale");
    el("live-message").textContent = `이 브라우저에 저장된 마지막 정상값 ${fmt(lastActual.value, lastActual.unit || "°C")}을 표시 중입니다. 새 조회 성공 전까지 stale로 취급합니다.`;
  }
  el("fixture-catalog").textContent = JSON.stringify(synthetic.fixtures, null, 2);
  renderSynthetic();
})();
