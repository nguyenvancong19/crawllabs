param([switch]$SkipContainers)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

function Invoke-Checked {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed with exit code $LASTEXITCODE" }
}

Push-Location (Split-Path $PSScriptRoot -Parent)
$previousRequired = $env:REQUIRE_TEST_SERVICES
try {
    if (-not $SkipContainers) {
        Invoke-Checked docker @("compose", "--env-file", ".env", "-f", "deploy/compose.dev.yml", "up", "-d", "--wait", "postgres", "minio")
    }
    $endpoint = if ($env:TEST_S3_ENDPOINT) { $env:TEST_S3_ENDPOINT.TrimEnd("/") } else { "http://127.0.0.1:59000" }
    $ready = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        try {
            $response = Invoke-WebRequest -UseBasicParsing -Uri "$endpoint/minio/health/live" -TimeoutSec 2
            if ($response.StatusCode -eq 200) { $ready = $true; break }
        } catch { }
        Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw "MinIO test is unavailable. Set TEST_S3_ENDPOINT for a custom port." }
    $env:REQUIRE_TEST_SERVICES = "1"
    Invoke-Checked pnpm @("typecheck")
    Invoke-Checked pnpm @("lint")
    Invoke-Checked pnpm @("-r", "--workspace-concurrency=1", "test", "--maxWorkers=2")
    Invoke-Checked pnpm @("--filter", "@sourcinghub/api", "exec", "node", "--import", "tsx", "src/cli.ts", "openapi-check")
    Invoke-Checked pnpm @("--filter", "sourcinghub-web", "build")
    Write-Host "All automated checks passed. Follow docs/COMPANY-SEARCH-1688-2026-10-21.md for the live 1688 test."
} finally {
    $env:REQUIRE_TEST_SERVICES = $previousRequired
    Pop-Location
}
