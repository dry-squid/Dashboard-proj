# Session Handoff Note (7-Item Standard)

## 1. 작업 목표 및 완료 기준
- 서울 현재 기온 추적 UI를 보존하면서 same-origin Node.js LLM 프록시를 추가했습니다.
- 브라우저에 공급자 키를 보내지 않고 서버가 입력/출력/timeout/호출 상한을 적용합니다.
- 실제 provider 실호출과 운영 배포는 자격증명 및 운영 환경 설정 후 확인해야 합니다.

## 2. 현재 구현 파일
- `server.mjs`: 정적 파일 allowlist, health endpoint, 1차/2차 모델 proxy, Origin 검증, HttpOnly 세션 쿠키, server-side tokenizer 및 호출 상한, upstream 응답 1 MiB 크기 제한.
- `llm_chain.js`: 1차 재시도, 2차 폴백, 서버 오류 코드 처리, health 상태 확인.
- `package.json`, `.env.example`, `.gitignore`: Node 실행과 서버 비밀값 관리.
- `test/server.test.mjs`: mock provider/tokenizer 기반 서버 통합 테스트.
- `LLM_API_CONTRACT.md`, `README_BACKEND.md`: API 계약, 보안, 설치 및 운영 문서.

## 3. 검증
- 실행 명령: `npm test`
- 로컬 검증: Node.js v22.16.0에서 11개 테스트 PASS, 0개 FAIL.
- 구문 검사: `node --check server.mjs`, `node --check llm_chain.js` 통과.
- 로컬 11개 테스트는 mock provider/tokenizer를 사용합니다. 실제 API 과금 호출, 운영 HTTPS 및 실제 공급자 폴백은 포함하지 않습니다.

## 4. 공통 사용량 상한 및 설정
- `SPEC_LIMITS.json`: 입력 2000 토큰 / 출력 500 토큰 / provider timeout 10초 / 1차 최대 2회 재시도 / 세션당 최대 20회 모델 시도.
- 서버는 `js-tiktoken`으로 입력 토큰을 다시 계산합니다. 브라우저 표시는 UTF-8 크기 기반 근사치입니다.
- `PRIMARY_LLM_*`, `FALLBACK_LLM_*` 환경변수로 endpoint, API key, model, encoding을 설정합니다. 키는 `.env` 또는 배포 secret store에만 둡니다.

## 5. 다음 검증 과제
- 운영 환경에서 `PUBLIC_ORIGIN`, `NODE_ENV=production`, `COOKIE_SECURE=true`를 지정하고 HTTPS reverse proxy 뒤 Origin 검증을 확인합니다.
- 실제 1차 성공, timeout/429 재시도, 2차 성공, 세션 상한 초과를 실 provider 설정으로 검증합니다.
- 다중 서버 인스턴스가 필요하면 세션 카운터를 Redis 등 공용 원자 저장소로 이전합니다.
- 외부 수업 asset 3개는 별도 다운로드 및 SHA-256 검증이 필요하며 현재 완료 처리하지 않았습니다.

## 6. 제약 및 보존 사항
- 기존 Open-Meteo 조회, 출처·시각 표시, 날짜별 localStorage 기록, 합성 fixture 분리를 보존합니다.
- 전체 fixture 일괄 재생 기능을 추가하지 않습니다.
- 세션 카운터는 단일 Node 프로세스 메모리 기반이며 재시작/수평 확장을 넘어 보장되지 않습니다.
- 순수 정적 호스팅에서는 Node API가 실행되지 않습니다.

## 7. 새 환경 재현
1. `npm install`
2. `.env.example`을 `.env`로 복사하고 1차/2차 provider 설정을 채웁니다.
3. `npm test` 및 `node --check server.mjs`를 실행합니다.
4. `npm start`로 서버를 실행하고 `/api/health`를 확인합니다.
5. 실제 provider 설정으로 1차 및 fallback 동작을 확인합니다.
