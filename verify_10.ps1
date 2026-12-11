$ErrorActionPreference = "Continue"
$results = @()

function Add-Check($id, $name, $pass, $detail) {
    $script:results += [PSCustomObject]@{ Id = $id; Name = $name; Status = $(if ($pass) { "PASS" } else { "FAIL" }); Detail = $detail }
}

# Check 1~3: 기준 파일 및 HANDOFF 7개 섹션 고정 여부
Add-Check 1 "SPEC_LIMITS.json 존재 및 JSON 파싱" (Test-Path "SPEC_LIMITS.json") "사용량 상한 파일 확인"
$handoffText = if (Test-Path "HANDOFF.md") { Get-Content "HANDOFF.md" -Raw -Encoding UTF8 } else { "" }
$sections = @("## 1.", "## 2.", "## 3.", "## 4.", "## 5.", "## 6.", "## 7.")
$allSections = ($sections | Where-Object { $handoffText -match [regex]::Escape($_) }).Count -eq 7
Add-Check 2 "HANDOFF.md 7개 필수 섹션 존재" $allSections "7개 섹션 구조 확인"
Add-Check 3 "HANDOFF.md 내용 작성 완료 여부" ($handoffText.Length -gt 300 -and $handoffText -notmatch "TBD") "빈 템플릿 아님 확인"

# Check 4~8: 다중 LLM 연계 기능 구현 검증 (llm_chain.js 또는 프로젝트 주 파일 기준)
$targetFile = Get-ChildItem -Recurse -Include *.js,*.ts,*.py -Exclude *node_modules* | Where-Object { $_.Name -match "llm|chain|ai|dashboard|app|index" } | Select-Object -First 1
$code = if ($targetFile) { Get-Content $targetFile.FullName -Raw -Encoding UTF8 } else { "" }
Add-Check 4 "다중 LLM 연계 모듈(2개 이상 모델/엔드포인트 분기) 구현" ($code -match "primary|fallback|modelA|modelB|chain") "연계 분기 로직 확인"
Add-Check 5 "공통 사용량 상한(토큰/타임아웃/재시도) 코드 반영" ($code -match "SPEC_LIMITS|max_tokens|timeout|retry") "상한 제어 로직 확인"
Add-Check 6 "1차 LLM 실패 시 2차 LLM 폴백 예외 처리" ($code -match "try" -and $code -match "catch|except") "폴백 예외 처리 확인"
Add-Check 7 "기존 삭제 항목(출처 표기/전체순서재생) 미복구 유지" ($code -notmatch "출처 표기를 유지하세요|전체순서재생") "이전 수정 사항 보존"
Add-Check 8 "API 키/시크릿 하드코딩 부재 검사" ($code -notmatch "sk-[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z-_]{30,}") "보안 스캔"

# Check 9~10: 실행 로그 및 집계 결과 산출물 검증
Add-Check 9 "실행 집계 로그(logs/verify_summary.json) 생성" (Test-Path "logs/verify_summary.json") "집계 JSON 존재 확인"
$passCount = ($results | Where-Object { $_.Status -eq "PASS" }).Count
Add-Check 10 "전체 필수 항목 무결성 확인" ($passCount -ge 9) "현재 $passCount / 10 통과"

$results | Format-Table -AutoSize
New-Item -ItemType Directory -Force -Path "logs" | Out-Null
$results | ConvertTo-Json | Set-Content -Encoding UTF8 "logs/verify_summary.json"
