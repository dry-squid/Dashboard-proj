$ErrorActionPreference = "Continue"
$results = @()

function Add-Check($id, $name, $pass, $detail) {
    $script:results += [PSCustomObject]@{ Id = $id; Name = $name; Status = $(if ($pass) { "PASS" } else { "FAIL" }); Detail = $detail }
}

# 1. Central limits configuration
$limitsValid = $false
try {
    $limits = Get-Content "SPEC_LIMITS.json" -Raw -Encoding UTF8 | ConvertFrom-Json -ErrorAction Stop
    $limitsValid = $limits.max_input_tokens_per_call -eq 2000 -and
        $limits.max_output_tokens_per_call -eq 500 -and
        $limits.timeout_seconds -eq 10 -and
        $limits.max_retries -eq 2 -and
        $limits.max_calls_per_session -eq 20
} catch { $limitsValid = $false }
Add-Check 1 "SPEC_LIMITS.json 및 공통 한도 확인" $limitsValid "입력 2000 / 출력 500 / timeout 10초 / retry 2 / 세션 20"

# 2~3. Handoff and package scripts
$handoffText = if (Test-Path "HANDOFF.md") { Get-Content "HANDOFF.md" -Raw -Encoding UTF8 } else { "" }
$sections = @("## 1.", "## 2.", "## 3.", "## 4.", "## 5.", "## 6.", "## 7.")
$allSections = ($sections | Where-Object { $handoffText -match [regex]::Escape($_) }).Count -eq 7
Add-Check 2 "HANDOFF.md 7개 섹션 존재" $allSections "7개 섹션 구조 확인"
$packageValid = $false
try {
    $package = Get-Content "package.json" -Raw -Encoding UTF8 | ConvertFrom-Json -ErrorAction Stop
    $packageValid = $package.type -eq "module" -and $package.scripts.start -and $package.scripts.test -and $package.dependencies.'js-tiktoken'
} catch { $packageValid = $false }
Add-Check 3 "package.json 실행·테스트·tokenizer 설정 확인" $packageValid "ES module, npm start, npm test, js-tiktoken"

# 4~6. Backend, limits, browser chain, secret hygiene
$server = if (Test-Path "server.mjs") { Get-Content "server.mjs" -Raw -Encoding UTF8 } else { "" }
$routes = $server -match "/api/health" -and $server -match "/api/llm/primary" -and $server -match "/api/llm/fallback"
Add-Check 4 "LLM 서버 1차·2차 및 health endpoint 존재" $routes "server.mjs 라우트 확인"
$serverGuards = $server -match "originAllowed" -and $server -match "maxInputTokens: 2000" -and $server -match "maxOutputTokens: 500" -and $server -match "timeoutSeconds: 10" -and $server -match "maxCallsPerSession: 20" -and $server -match "readProviderJson"
Add-Check 5 "서버 출처·토큰·timeout·세션·응답 크기 방어 확인" $serverGuards "서버측 검증 코드 확인"
$client = if (Test-Path "llm_chain.js") { Get-Content "llm_chain.js" -Raw -Encoding UTF8 } else { "" }
$clientReady = $client -match "PRIMARY_ENDPOINT" -and $client -match "FALLBACK_ENDPOINT" -and $client -match "/api/health" -and $client -match "callEndpoint\(FALLBACK_ENDPOINT"
$noSecrets = $server -notmatch "sk-[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z-_]{30,}" -and $client -notmatch "sk-[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z-_]{30,}"
Add-Check 6 "브라우저 체인 연결 및 소스 내 API key 패턴 부재" ($clientReady -and $noSecrets) "1차·2차 호출, health 및 기본 secret 패턴 검사"

# 7. Existing UI and test/CI assets
$index = if (Test-Path "index.html") { Get-Content "index.html" -Raw -Encoding UTF8 } else { "" }
$testAssets = (Test-Path "test/server.test.mjs") -and (Test-Path ".github/workflows/ci.yml")
$uiPreserved = $index -match "fetch-live" -and $index -match "fixture-history" -and $index -notmatch "전체순서재생"
Add-Check 7 "기존 온도 조회·fixture UI 및 자동 테스트/CI 자산 보존" ($testAssets -and $uiPreserved) "테스트와 기존 UI 확인"

# 8. Execute integration tests; requires npm install first
$testsPassed = $false
$testDetail = "Node/npm 실행 환경 또는 dependencies가 필요합니다."
try {
    if (Get-Command npm -ErrorAction SilentlyContinue) {
        npm test
        $testsPassed = $LASTEXITCODE -eq 0
        $testDetail = "npm test 종료 코드: $LASTEXITCODE"
    }
} catch { $testDetail = $_.Exception.Message }
Add-Check 8 "Node 서버 통합 테스트 실행" $testsPassed $testDetail

# 9. Persist verification report
$logPath = "logs/verify_summary.json"
$logReady = $false
try {
    New-Item -ItemType Directory -Force -Path "logs" | Out-Null
    $results | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 $logPath
    $logReady = Test-Path $logPath
} catch { $logReady = $false }
Add-Check 9 "검증 집계 로그 생성" $logReady $logPath

# 10. Require all nine previous checks
$passCount = ($results | Where-Object { $_.Status -eq "PASS" }).Count
Add-Check 10 "전체 필수 항목 무결성" ($passCount -eq 9) "선행 검사 $passCount / 9 통과"

$results | Format-Table -AutoSize
try { $results | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 $logPath }
catch { Write-Error "최종 검사 집계 로그를 저장하지 못했습니다: $_" }
if (($results | Where-Object { $_.Status -eq "FAIL" }).Count -gt 0) { exit 1 }
