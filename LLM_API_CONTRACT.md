# LLM API 및 서버 구현 계약

브라우저는 same-origin Node.js 프록시만 호출합니다. 공급자 API 키, 모델명, 공급자 URL은 브라우저 요청에 포함하지 않으며 서버 환경변수에서만 읽습니다.

## Endpoint

- `GET /api/health`: 서버 상태, 1차/2차 설정 여부, 고정 사용량 한도를 반환합니다. 비밀값은 반환하지 않습니다.
- `POST /api/llm/primary`: 1차 모델 호출.
- `POST /api/llm/fallback`: 2차 모델 호출.

성공 응답:

```json
{ "text": "모델 응답 텍스트", "provider": "모델 식별자" }
```

오류 응답:

```json
{ "error": { "code": "INPUT_TOO_LARGE", "message": "오류 설명", "retryable": false } }
```

## 요청 및 서버 측 검증

```json
{
  "messages": [{ "role": "user", "content": "요청 내용" }],
  "max_tokens": 500
}
```

허용 role은 `system`, `user`, `assistant`입니다. 메시지는 1~20개, 총 content는 12,000자 이하, HTTP body는 64 KiB 이하입니다. 요청에서 받은 제한값이나 모델 설정은 권한 있는 설정으로 취급하지 않습니다.

| 항목 | 서버 강제 제한 |
|---|---:|
| 입력 | `js-tiktoken` tokenizer 기준 2,000 토큰 |
| 출력 | 최대 500 토큰 |
| Provider timeout | 시도당 10초 |
| 1차 재시도 | 최초 호출 후 최대 2회 |
| 2차 폴백 | 1회 |
| 서버 세션 전체 모델 시도 | 20회 |

각 retry와 fallback은 개별 모델 시도로 세션 한도에 포함됩니다. 서버가 HttpOnly, SameSite=Strict 쿠키로 세션을 식별하고 요청 전에 호출 수를 선점합니다. 브라우저 sessionStorage 카운터는 UI용 보조 수단일 뿐입니다.

## 보안 설정

- `PRIMARY_LLM_API_KEY`, `FALLBACK_LLM_API_KEY`는 서버 `.env` 또는 배포 플랫폼 secret store에만 저장합니다.
- 요청 Origin은 `PUBLIC_ORIGIN`과 일치해야 합니다. `Sec-Fetch-Site`가 제공되면 `same-origin`만 허용합니다.
- Provider endpoint는 서버 환경변수에서만 읽으며 HTTPS URL만 허용합니다.
- 정적 파일은 allowlist로만 노출합니다. `.env` 및 임의 파일 경로는 제공하지 않습니다.
- CSP, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`를 적용합니다.
- Provider의 원문 오류 메시지나 응답 본문을 사용자 오류 메시지에 노출하지 않습니다.

## 실행

1. Node.js 20.6 이상을 설치합니다.
2. `npm install`을 실행합니다.
3. `.env.example`을 `.env`로 복사합니다.
4. Primary/Fallback endpoint, API key, model, encoding을 설정합니다.
5. 운영 환경은 `NODE_ENV=production`, `PUBLIC_ORIGIN=https://실제-도메인`, `COOKIE_SECURE=true`를 설정합니다.
6. `npm start` 후 `/api/health`를 확인합니다.

Chat Completions 호환 공급자를 기준으로 합니다. 두 환경변수에 동일한 공급자·키·모델을 설정하면 실질적인 장애 분산 효과는 없습니다.

## 운영 한계

세션과 호출 카운터는 현재 단일 Node 프로세스 메모리에 저장됩니다. 프로세스 재시작 또는 다중 인스턴스 운영 사이에는 상태가 공유되지 않습니다. 확장 운영 시 Redis 등 공용 원자 카운터를 연결해야 합니다.

GitHub Pages와 같은 순수 정적 호스팅에서는 Node API가 실행되지 않습니다. Node 서버를 배포하거나 동일 origin reverse proxy를 구성해야 합니다.

자동 검사는 `npm test`로 실행합니다. 테스트는 mock provider/tokenizer를 사용하며 실제 API 과금 호출, 운영 HTTPS, 실제 공급자 폴백을 증명하지 않습니다.
