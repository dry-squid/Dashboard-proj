# Dashboard-proj 서버 실행 안내

이 업데이트는 기존 대시보드에 Node.js 기반 LLM API 프록시를 추가합니다.

## 로컬 실행

```bash
npm install
cp .env.example .env
# .env 파일에 1차/2차 API key와 model을 설정
npm start
```

브라우저에서 `http://localhost:3000`을 열면 기존 서울 기온 대시보드가 제공됩니다. `http://localhost:3000/api/health`에서 API 서버 상태 및 모델 설정 여부를 확인합니다.

## 테스트

```bash
npm test
node --check server.mjs
node --check llm_chain.js
```

자동 테스트는 실제 모델 API를 호출하지 않고 mock 공급자와 mock tokenizer를 사용합니다. 실제 과금 호출 없이 서버 검증, 오류 처리, 쿠키 세션 상한을 확인합니다.

## 운영 배포 필수 설정

- `NODE_ENV=production`
- `PUBLIC_ORIGIN=https://서비스-도메인`
- `COOKIE_SECURE=true`
- 1차/2차 `*_LLM_API_KEY`, `*_LLM_MODEL`, `*_LLM_ENDPOINT`, `*_LLM_ENCODING`

공급자 키는 서버의 `.env` 또는 배포 플랫폼 secret store에만 설정합니다. `.env`는 Git에 커밋하지 않습니다. HTTPS reverse proxy를 사용하는 경우 외부 origin을 `PUBLIC_ORIGIN`에 정확히 지정해야 합니다.

**주의:** 현재 서버 세션/호출 카운터는 단일 Node 프로세스 메모리 기반입니다. 다중 인스턴스 또는 재시작을 넘어서 상한을 보장하려면 Redis 기반 공용 저장소가 추가로 필요합니다. GitHub Pages 같은 순수 정적 호스팅에서는 Node API가 실행되지 않습니다.
