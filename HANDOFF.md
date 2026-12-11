# Session Handoff Note (7-Item Standard)

## 1. 작업 목표 및 완료 기준
- TBD

## 2. 현재 완료된 구현 및 커밋 해시
- TBD

## 3. 고정 검사 10개 실행 방법 및 현재 결과
- 실행 명령: `powershell -ExecutionPolicy Bypass -File .\verify_10.ps1`
- 현재 결과: TBD

## 4. 공통 사용량 상한 및 환경 설정
- `SPEC_LIMITS.json` 참조 (입력 2000토큰 / 출력 500토큰 / 타임아웃 10초 / 재시도 2회 / 세션당 20회)

## 5. 다음 세션(B)이 수행할 남은 작업
- TBD

## 6. 제약 사항 및 보존해야 할 기존 수정 사항
- 출처 표기 안내문 삭제 및 전체순서재생 항목 삭제 상태를 반드시 유지할 것

## 7. 새 환경 재현 절차
1. `git clone https://github.com/dry-squid/Dashboard-proj.git`
2. `cd Dashboard-proj`
3. `powershell -ExecutionPolicy Bypass -File .\verify_10.ps1`
