<#
Checks build block 1 from a clean Docker state and writes a report you can paste back.

Run from the repo root in PowerShell:

    powershell -ExecutionPolicy Bypass -File scripts\verify.ps1

Options:
    -InstallDocker   If Docker is missing, install Docker Desktop with winget (you confirm the prompts).
    -Down            Stop the stack when the checks end. Without it the stack is left running.
    -ApiPort 3001    Use another port for the API if 3000 is taken.

What it does: wipes this project's containers and database volume, builds the images,
starts everything, and checks that the seed and the API behave as docs/spec.md says.
It runs the seed a second time and restarts the stack to prove nothing is duplicated or lost.

The report goes to verify-report.txt and to the clipboard. It never reads .env.
Written for Windows PowerShell 5.1 and later. Plain ASCII on purpose.
#>
param(
    [switch]$InstallDocker,
    [switch]$Down,
    [int]$ApiPort = 3000
)

$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$reportPath = Join-Path $root "verify-report.txt"
$report = New-Object System.Collections.Generic.List[string]
$checks = New-Object System.Collections.Generic.List[string]
$failed = 0
$env:API_PORT = "$ApiPort"

function Redact([string]$text) {
    # Nothing here should print a key, but a report that gets pasted around is worth one cheap guard.
    return ($text -replace "sk-ant-[A-Za-z0-9_\-]+", "sk-ant-(hidden)")
}

function Say([string]$text) {
    Write-Host $text
    $script:report.Add($text)
}

function Check([string]$name, [bool]$ok, [string]$detail) {
    $mark = "PASS"
    if (-not $ok) { $mark = "FAIL"; $script:failed++ }
    $line = "[$mark] $name"
    if ($detail) { $line = "$line -- $detail" }
    $script:checks.Add($line)
    Say $line
}

# Runs one command, logs the last lines of its output, and returns the exit code with every line.
function Run([string[]]$Command, [int]$Tail = 20) {
    Say ""
    Say ("$ " + ($Command -join " "))
    $exe = $Command[0]
    $rest = @()
    if ($Command.Count -gt 1) { $rest = $Command[1..($Command.Count - 1)] }
    $lines = @(& $exe @rest 2>&1 | ForEach-Object { "$_" })
    $code = $LASTEXITCODE
    $shown = $lines
    if ($lines.Count -gt $Tail) {
        $skipped = $lines.Count - $Tail
        Say "  ... ($skipped earlier lines left out)"
        $shown = $lines[($lines.Count - $Tail)..($lines.Count - 1)]
    }
    foreach ($line in $shown) { Say ("  " + (Redact $line)) }
    Say "  exit code: $code"
    return New-Object PSObject -Property @{ Code = $code; Lines = $lines }
}

function Get-Url([string]$url) {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 5
        return New-Object PSObject -Property @{ Ok = $true; Status = [int]$response.StatusCode; Body = [string]$response.Content }
    } catch {
        return New-Object PSObject -Property @{ Ok = $false; Status = 0; Body = [string]$_.Exception.Message }
    }
}

function Wait-Api([int]$seconds) {
    $deadline = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $deadline) {
        $health = Get-Url "http://localhost:$ApiPort/health"
        if ($health.Ok -and $health.Status -eq 200) { return $true }
        Start-Sleep -Seconds 2
    }
    return $false
}

# Row count straight from Postgres, so the check does not rely on the API being right.
function Get-Count([string]$sql) {
    $lines = @(& docker compose exec -T postgres psql -U verbatim -d verbatim -At -c $sql 2>&1 | ForEach-Object { "$_" })
    if ($LASTEXITCODE -ne 0 -or $lines.Count -eq 0) { return -1 }
    $number = 0
    if ([int]::TryParse($lines[$lines.Count - 1].Trim(), [ref]$number)) { return $number }
    return -1
}

function Check-Counts([string]$label) {
    $documents = Get-Count "select count(1) from documents"
    $versions = Get-Count "select count(1) from document_versions"
    $later = Get-Count "select count(1) from document_versions where version <> 1"
    $values = Get-Count "select count(1) from extracted_values"
    Say ""
    Say "Rows in Postgres (${label}): documents=$documents versions=$versions versions_not_1=$later values=$values"
    Check "${label}: 3 documents and 3 versions in Postgres" ($documents -eq 3 -and $versions -eq 3) "documents=$documents versions=$versions"
    Check "${label}: the invoice's version 2 is not seeded" ($later -eq 0) "versions other than 1: $later"
}

function Check-Documents([string]$label) {
    $response = Get-Url "http://localhost:$ApiPort/documents"
    Say ""
    Say "GET /documents (${label}): HTTP $($response.Status)"
    Say ("  " + $response.Body)
    if (-not $response.Ok) {
        Check "${label}: GET /documents answers" $false $response.Body
        return
    }
    $parsed = $null
    try { $parsed = $response.Body | ConvertFrom-Json } catch { }
    if ($null -eq $parsed) { $list = @() } else { $list = @($parsed) }
    $ids = @($list | ForEach-Object { $_.id } | Sort-Object)
    $want = @("doc-invoice-001", "doc-lease-001", "doc-report-001")
    Check "${label}: GET /documents returns three documents" ($list.Count -eq 3) "got $($list.Count)"
    Check "${label}: ids match fixtures/documents.json" (($ids -join ",") -eq ($want -join ",")) ($ids -join ",")
    $wrong = @($list | Where-Object { $_.version -ne 1 -or $_.status -ne "queued" })
    Check "${label}: every document is version 1 and queued" ($list.Count -gt 0 -and $wrong.Count -eq 0) "not matching: $($wrong.Count)"
}

function Finish {
    $top = New-Object System.Collections.Generic.List[string]
    $top.Add("===== VERBATIM BLOCK 1 CHECK: SUMMARY =====")
    if ($script:failed -eq 0 -and $script:checks.Count -gt 0) {
        $top.Add("RESULT: all $($script:checks.Count) checks passed")
    } else {
        $top.Add("RESULT: $($script:failed) of $($script:checks.Count) checks FAILED")
    }
    foreach ($line in $script:checks) { $top.Add($line) }
    $top.Add("")
    $top.Add("===== DETAILS =====")
    $all = @($top) + @($script:report)
    $text = ($all -join "`r`n")
    Set-Content -Path $reportPath -Value $text -Encoding UTF8
    $copied = $false
    try { Set-Clipboard -Value $text; $copied = $true } catch { }
    Write-Host ""
    Write-Host "------------------------------------------------------------"
    Write-Host $top[1]
    Write-Host "Report saved to: $reportPath"
    if ($copied) {
        Write-Host "The report is also on your clipboard. Paste it into the chat."
    } else {
        Write-Host "Open that file, copy all of it, and paste it into the chat."
    }
}

# ---------- what is this machine ----------
Say "Verbatim block 1 check"
Say ("Run at: " + (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd HH:mm:ss") + " UTC")
Say ("System: " + [System.Environment]::OSVersion.VersionString + ", PowerShell " + $PSVersionTable.PSVersion.ToString())

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Check "git is installed" $false "Install Git for Windows, then run this again."
    Finish
    exit 1
}
$commit = (& git rev-parse --short HEAD 2>&1 | Out-String).Trim()
$branch = (& git rev-parse --abbrev-ref HEAD 2>&1 | Out-String).Trim()
$changed = @(& git status --porcelain 2>&1).Count
Say "Repo: commit $commit on branch $branch, $changed changed files"

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    if ($InstallDocker) {
        Say "Docker is not installed. Starting the Docker Desktop install with winget."
        & winget install -e --id Docker.DockerDesktop
        Say "When the install ends: restart Windows, open Docker Desktop once, wait until it says the engine is running, then run this script again."
    } else {
        Say "Docker is not installed. Run this script again with -InstallDocker, or install Docker Desktop from docker.com."
    }
    Check "docker is installed" $false "not found on PATH"
    Finish
    exit 1
}

$engine = Run @("docker", "version", "--format", "client {{.Client.Version}} / server {{.Server.Version}} / {{.Server.Os}} {{.Server.Arch}}") 5
if ($engine.Code -ne 0) {
    Check "docker engine is running" $false "Open Docker Desktop, wait until it says the engine is running, then run this again."
    Finish
    exit 1
}
Check "docker engine is running" $true ""
$compose = Run @("docker", "compose", "version") 3
Check "docker compose is available" ($compose.Code -eq 0) ""
if ($compose.Code -ne 0) { Finish; exit 1 }

# ---------- from a clean state ----------
Say ""
Say "== Step 1: clean state (this project's containers and database volume only) =="
$null = Run @("docker", "compose", "down", "-v", "--remove-orphans") 8

Say ""
Say "== Step 2: build the images =="
$build = Run @("docker", "compose", "build") 30
Check "images build" ($build.Code -eq 0) ""
if ($build.Code -ne 0) { Finish; exit 1 }

Say ""
Say "== Step 3: first docker compose up =="
$up = Run @("docker", "compose", "up", "-d") 25
Check "first run: docker compose up exits 0" ($up.Code -eq 0) ""
if ($up.Code -ne 0) {
    Say "If the output above says a port is already allocated, set another one and run again, for example:"
    Say '  $env:POSTGRES_PORT = "5433"; $env:REDIS_PORT = "6380"; then run this script with -ApiPort 3001'
    $null = Run @("docker", "compose", "logs", "--no-color", "--tail", "40") 60
    Finish
    exit 1
}
$alive = Wait-Api 180
Check "first run: API answers GET /health within 180 seconds" $alive ""
$null = Run @("docker", "compose", "ps", "-a") 12
$migrateLog = Run @("docker", "compose", "logs", "--no-color", "migrate") 25
$seeded = @($migrateLog.Lines | Where-Object { $_ -match "seeded version 1 as queued" }).Count
Check "first run: the seed inserted version 1 of three documents" ($seeded -eq 3) "lines saying seeded: $seeded"
if ($alive) { Check-Documents "first run" }
Check-Counts "first run"
$valuesNow = Get-Count "select count(1) from extracted_values"
Check "first run: no values yet (extraction is a later block)" ($valuesNow -eq 0) "values: $valuesNow"

# ---------- a second run must change nothing ----------
Say ""
Say "== Step 4: second docker compose up, and the seed run again =="
$up2 = Run @("docker", "compose", "up", "-d") 15
Check "second run: docker compose up exits 0" ($up2.Code -eq 0) ""
$reseed = Run @("docker", "compose", "run", "--rm", "migrate") 25
$again = @($reseed.Lines | Where-Object { $_ -match "seeded version 1 as queued" }).Count
$leftAlone = @($reseed.Lines | Where-Object { $_ -match "already has versions, left alone" }).Count
Check "second run: migrate and seed exit 0" ($reseed.Code -eq 0) ""
Check "second run: the seed added nothing" ($again -eq 0 -and $leftAlone -eq 3) "seeded: $again, left alone: $leftAlone"
if (Wait-Api 60) { Check-Documents "second run" } else { Check "second run: API answers GET /health" $false "" }
Check-Counts "second run"

# ---------- a restart must lose nothing ----------
Say ""
Say "== Step 5: docker compose restart =="
$restart = Run @("docker", "compose", "restart") 12
Check "restart: docker compose restart exits 0" ($restart.Code -eq 0) ""
$back = Wait-Api 90
Check "restart: API answers GET /health again within 90 seconds" $back ""
if ($back) { Check-Documents "after restart" }
Check-Counts "after restart"

$null = Run @("docker", "compose", "logs", "--no-color", "--tail", "15", "api") 15

if ($Down) {
    Say ""
    Say "== Stopping the stack (the database volume is kept) =="
    $null = Run @("docker", "compose", "down") 8
} else {
    Say ""
    Say "The stack is still running. Stop it with: docker compose down"
}

Finish
if ($failed -gt 0) { exit 1 }
exit 0
