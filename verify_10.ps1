$ErrorActionPreference = "Continue"
$results = @()

function Add-Check($id, $name, $pass, $detail) {
    $script:results += [PSCustomObject]@{ Id = $id; Name = $name; Status = $(if ($pass) { "PASS" } else { "FAIL" }); Detail = $detail }
}

# Check 1~3: 기준 파일 및 HANDOFF 7개 섹션 고정 여부
$limitsValid = $false
try {
    if (Test-Path "SPEC_LIMITS.json") {
        $limits = Get-Content "SPEC_LIMITS.json" -Raw -Encoding UTF8 | ConvertFrom-Json -ErrorAction Stop
        $limitsValid = $limits.max_input_tokens_per_call -eq 2000 -and $limits.max_output_tokens_per_call -eq 500 -and $limits.timeout_seconds -eq 10 -and $limits.max_retries -eq 2 -and $limits.max_calls_per_session -eq 20
    }
} catch { $limitsValid = $false }
Add-Check 1 "SPEC_LIMITS.json 존재·JSON 및 공통 한도 확인" $limitsValid "입력 2000 / 출력 500 / timeout 10초 / 재시도 2 / 세션 20 확인"
$handoffText = if (Test-Path "HANDOFF.md") { Get-Content "HANDOFF.md" -Raw -Encoding UTF8 } else { "" }
$sections = @("## 1.", "## 2.", "## 3.", "## 4.", "## 5.", "## 6.", "## 7.")
$allSections = ($sections | Where-Object { $handoffText -match [regex]::Escape($_) }).Count -eq 7
Add-Check 2 "HANDOFF.md 7개 필수 섹션 존재" $allSections "7개 섹션 구조 확인"
Add-Check 3 "HANDOFF.md 내용 작성 완료 여부" ($handoffText.Length -gt 300 -and $handoffText -notmatch "TBD") "빈 템플릿 아님 확인"

# Check 4~8: 이 프로젝트에서 실제 추가한 LLM 호출 모듈을 지정 검사
$targetPath = "llm_chain.js"
$code = if (Test-Path $targetPath) { Get-Content $targetPath -Raw -Encoding UTF8 } else { "" }
$hasTwoEndpoints = $code -match "PRIMARY_ENDPOINT" -and $code -match "FALLBACK_ENDPOINT" -and $code -match "callChain"
Add-Check 4 "다중 LLM 연계 모듈(1차·2차 endpoint 분기) 구현" $hasTwoEndpoints "llm_chain.js의 두 endpoint 및 순차 체인 확인"
$hasLimits = $code -match "maxInputTokens\s*:\s*2000" -and $code -match "maxOutputTokens\s*:\s*500" -and $code -match "timeoutSeconds\s*:\s*10" -and $code -match "maxRetries\s*:\s*2" -and $code -match "maxCallsPerSession\s*:\s*20"
Add-Check 5 "공통 입력·출력·timeout·재시도·세션 상한 코드 반영" $hasLimits "SPEC_LIMITS.json 대응 상수 확인"
$hasFallback = $code -match "try" -and $code -match "catch" -and $code -match "callEndpoint\(FALLBACK_ENDPOINT"
Add-Check 6 "1차 LLM 실패 시 2차 LLM 폴백 예외 처리" $hasFallback "1차 오류 후 fallback 호출 경로 확인"
Add-Check 7 "기존 전체순서재생 항목 미복구 유지" ((Test-Path "index.html") -and (Get-Content "index.html" -Raw -Encoding UTF8) -notmatch "전체순서재생") "기존 UI 보존 확인"
$hasNoHardcodedKey = $code -notmatch "sk-[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z-_]{30,}"
Add-Check 8 "LLM 호출 모듈의 API 키/시크릿 하드코딩 부재" $hasNoHardcodedKey "LLM 모듈만 대상으로 기본 패턴 스캔"

# Check 9~10: 집계 산출물 생성 후 통과 상태 집계
$logPath = "logs/verify_summary.json"
$logReady = $false
try {
    New-Item -ItemType Directory -Force -Path "logs" | Out-Null
    $results | ConvertTo-Json | Set-Content -Encoding UTF8 $logPath
    $logReady = Test-Path $logPath
} catch { $logReady = $false }
Add-Check 9 "실행 집계 로그(logs/verify_summary.json) 생성 가능" $logReady "현재 검사 결과 JSON 저장 여부 확인"
$passCount = ($results | Where-Object { $_.Status -eq "PASS" }).Count
Add-Check 10 "전체 필수 항목 무결성 확인" ($passCount -ge 9) "현재 $passCount / 10 통과"

$results | Format-Table -AutoSize
try { $results | ConvertTo-Json | Set-Content -Encoding UTF8 $logPath }
catch { Write-Error "최종 검사 집계 로그를 저장하지 못했습니다: $_" }

