# Session Handoff Note (7-Item Standard)

## 1. 작업 목표 및 완료 기준
- 다중 LLM 요청의 브라우저 측 1차 호출부와 실패 시 2차 모델 폴백 흐름을 구현했습니다.
- 입력·출력·시간·재시도·세션 호출 상한을 반영하고, 서버가 실제 한도를 집행해야 하는 API 계약을 문서화했습니다.
- 실제 LLM 호출 완료 기준은 서버 프록시와 두 모델 endpoint를 연결한 뒤 확인해야 합니다.

## 2. 현재 완료된 구현 및 커밋 해시
- `llm_chain.js`: same-origin 1차·2차 endpoint 호출, 재시도, 10초 요청 timeout, 세션 내 브라우저 호출계수, 입력 추정 제한 및 UI 상태 처리.
- `index.html`, `styles.css`: LLM 요청 UI를 추가하고 스크립트를 연결.
- `LLM_API_CONTRACT.md`: 서버 endpoint, 입력/응답 형식, 비밀키 관리 및 강제 상한 규칙.
- 커밋 해시: 이 도구에서는 Git 커밋을 생성하거나 확인하지 않았습니다.

## 3. 고정 검사 10개 실행 방법 및 현재 결과
- 실행 명령: `powershell -ExecutionPolicy Bypass -File .\verify_10.ps1`
- 현재 결과: 실행하지 않았습니다. 이 작업 환경에는 PowerShell 실행 도구가 없습니다.
- `verify_10.ps1`은 로그 파일 생성도 수행합니다. 로그가 만들어졌다고 실제 검사가 수행된 결과로 간주하지 말고 PowerShell에서 직접 실행해 결과를 확인하세요.

## 4. 공통 사용량 상한 및 환경 설정
- `SPEC_LIMITS.json` 기준: 입력 2000 토큰 / 출력 500 토큰 / endpoint 요청 10초 / 1차 최대 2회 재시도 / 세션당 20회 모델 시도.
- 클라이언트 입력 토큰 표시는 UTF-8 바이트 기반 추정치입니다. 서버는 실제 모델 토크나이저 기준으로 입력 상한과 출력 상한을 검증하고, 재시도와 폴백을 포함한 세션별 호출 수를 원자적으로 제한해야 합니다.
- `POST /api/llm/primary`, `POST /api/llm/fallback` 구현 및 서버 비밀 저장소의 공급자 키 설정은 미완료입니다. 키를 브라우저 코드에 두지 마세요.

## 5. 다음 세션(B)이 수행할 남은 작업
- 서버 프록시를 구현하여 계약의 요청 형식·보안·토큰 상한·timeout·세션 한도를 적용합니다.
- 1차/2차 provider를 서버 비밀 저장소에 구성한 후 성공, timeout/HTTP 실패, 폴백, 상한 초과 동작을 테스트합니다.
- PowerShell에서 고정 검사 스크립트를 실행하고 결과를 확인합니다. 검사 스크립트의 검색 순서/선택 코드 파일도 실제 다중 LLM 모듈을 검사하는지 점검합니다.

## 6. 제약 사항 및 보존해야 할 기존 수정 사항
- 기존 Open-Meteo 추적 기능, 출처 표기 상태, 합성 fixture 분리, 기존 날짜별 기록 규칙을 보존합니다.
- 전체 순서 재생 기능은 추가하지 않았습니다.
- 프런트엔드의 sessionStorage 호출 카운터는 우회 가능하므로 보안·비용 상한으로 간주하지 않습니다. 서버 상한은 필수입니다.

## 7. 새 환경 재현 절차
1. `git clone https://github.com/dry-squid/Dashboard-proj.git`
2. `cd Dashboard-proj`
3. 정적 파일에 `index.html`, `styles.css`, `app.js`, `llm_chain.js`를 포함해 HTTPS로 배포합니다.
4. same-origin LLM 프록시 endpoint를 구현한 뒤 `LLM_API_CONTRACT.md`를 따라 연동합니다.
5. `powershell -ExecutionPolicy Bypass -File .\verify_10.ps1` 실행 후 결과를 검토합니다.
6. 프록시가 연결되지 않으면 LLM UI는 endpoint 연결 오류를 표시하는 것이 정상이며 실제 모델 호출 성공으로 간주하지 않습니다.
