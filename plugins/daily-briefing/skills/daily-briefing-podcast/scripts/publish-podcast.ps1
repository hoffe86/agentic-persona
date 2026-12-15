#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$DataPath,

    [Parameter(Mandatory)]
    [string]$BriefingPath
)

$ErrorActionPreference = "Stop"
$publicationScripts = Join-Path (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) "daily-briefing") "scripts"
. (Join-Path $publicationScripts "publication-paths.ps1")
$data = Assert-BriefingLocalPath $DataPath
$briefing = Assert-BriefingLocalPath $BriefingPath
$currentRunPath = Assert-BriefingLocalPath (Join-Path $data "current-run.json")
$run = Get-Content -LiteralPath $currentRunPath -Raw -Encoding UTF8 | ConvertFrom-Json
Assert-BriefingRunId $run.run_id
$layout = Get-BriefingPublicationLayout $data
$briefings = Join-Path $layout.Root $run.run_id
$comparison = if ([IO.Path]::DirectorySeparatorChar -eq '\') { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
if (-not [string]::Equals((Split-Path -Parent $briefing), $briefings, $comparison) -or
    -not (Test-Path -LiteralPath $briefing -PathType Leaf) -or
    [IO.Path]::GetExtension($briefing) -ne ".md") {
    throw "Expected an existing Markdown briefing directly in the configured publication root's current run folder."
}
$runPath = Assert-BriefingLocalPath (Join-Path (Join-Path $data "runs") $run.run_id)
if (-not (Test-Path -LiteralPath $runPath -PathType Container)) { throw "Current run folder is missing." }
$outcomePath = Assert-BriefingLocalPath (Join-Path $runPath "04-podcast.json")
$stem = [IO.Path]::GetFileNameWithoutExtension($briefing)
$transcript = Join-Path $briefings "$stem.podcast.md"
$ssml = Join-Path $briefings "$stem.podcast.ssml"
$mp3 = Join-Path $briefings "$stem.podcast.mp3"
foreach ($path in @($transcript, $ssml, $mp3, (Join-Path $data "config.json"),
        (Join-Path $runPath "01-collect.json"), (Join-Path $runPath "02-classify.json"))) {
    $null = Assert-BriefingLocalPath $path
}
if (Test-Path -LiteralPath $outcomePath) { throw "This run already has a podcast outcome; do not retry automatically." }
if ((Test-Path -LiteralPath $ssml) -or (Test-Path -LiteralPath $mp3)) { throw "Podcast output already exists; choose a fresh briefing stem." }
$outcome = [ordered]@{
    run_id = $run.run_id
    status = "blocked"
    transcript = $null
    ssml = $null
    audio = $null
    reason = $null
    ssml_errors = @()
}

try {
    $config = Get-Content -LiteralPath (Join-Path $data "config.json") -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($run.mode -notin @("persist", "dry_run") -or $config.mode -notin @("persist", "dry_run")) {
        throw "Invalid run mode."
    }
    if (($null -ne $config.podcast.enabled -and $config.podcast.enabled -isnot [bool]) -or
        ($null -ne $config.podcast.speech_approved -and $config.podcast.speech_approved -isnot [bool])) {
        throw "Podcast settings must be JSON booleans."
    }
    if ($config.podcast.enabled -eq $false) {
        $outcome.status = "disabled"
    }
    else {
        $sourceReady = $true
        foreach ($file in @("01-collect.json", "02-classify.json")) {
            $path = Join-Path $runPath $file
            if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { $sourceReady = $false; break }
            $source = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($source.run_id -ne $run.run_id -or $source.status -notin @("ok", "partial")) {
                $sourceReady = $false
            }
        }
        if (-not $sourceReady) {
            $outcome.status = "skipped"
            $outcome.reason = "Current source briefing is missing or blocked."
        }
        else {
            # The host model writes the SSML (references/ssml-generation.md); this step only accepts a validated attempt.
            . (Join-Path $PSScriptRoot "ssml-tools.ps1")
            if (-not (Test-Path -LiteralPath $transcript -PathType Leaf)) { throw "Podcast transcript is missing." }
            $voice = if ($env:BRIEFING_VOICE) { $env:BRIEFING_VOICE } else { "de-DE-ConradNeural" }
            $attempts = @(Get-ChildItem -LiteralPath $runPath -File -Filter "04-podcast.attempt-*.ssml" |
                Where-Object { $_.Name -match '^04-podcast\.attempt-\d+\.ssml$' } |
                Sort-Object { [int]($_.Name -replace '^04-podcast\.attempt-(\d+)\.ssml$', '$1') })
            $numbers = @($attempts | ForEach-Object { [int]($_.Name -replace '^04-podcast\.attempt-(\d+)\.ssml$', '$1') })
            foreach ($attempt in $attempts) { $null = Assert-BriefingLocalPath $attempt.FullName }
            $result = $null
            if ($attempts.Count -eq 0 -or $attempts.Count -gt 2 -or $numbers[0] -ne 1 -or
                ($attempts.Count -eq 2 -and $numbers[1] -ne 2)) {
                $failure = "Model SSML attempts are missing or exceed the single retry."
            }
            else {
                $result = Test-BriefingSsmlCandidate -Ssml ([IO.File]::ReadAllText($attempts[-1].FullName)) `
                    -Transcript ([IO.File]::ReadAllText($transcript)) -Voice $voice `
                    -ProtectedText (Get-BriefingSsmlProtectedText -CollectPath (Join-Path $runPath "01-collect.json"))
                $failure = if ($result.Valid) { $null } else { "Model SSML failed validation after $($attempts.Count) attempt(s)." }
            }
            $outcome.transcript = if ($layout.Explicit) { $transcript } else { "Briefings/$($run.run_id)/$stem.podcast.md" }
            if ($failure) {
                $outcome.status = "failed"
                $outcome.reason = $failure
                $outcome.ssml_errors = if ($result) { @($result.Errors | ForEach-Object { $_.code } | Select-Object -Unique) } else { @() }
            }
            else {
                Copy-Item -LiteralPath $attempts[-1].FullName -Destination $ssml
                $outcome.ssml = if ($layout.Explicit) { $ssml } else { "Briefings/$($run.run_id)/$stem.podcast.ssml" }
            }
            if (-not $failure -and ($run.mode -eq "dry_run" -or $config.mode -ne $run.mode)) {
                $outcome.status = "dry_run"
                $outcome.reason = "Validated SSML only; no Speech request."
            }
            elseif (-not $failure -and $config.podcast.speech_approved -ne $true) {
                $outcome.reason = "Azure Speech processing approval is missing."
            }
            elseif (-not $failure) {
                $speech = $config.podcast.speech
                try {
                    & (Join-Path $PSScriptRoot "synthesize.ps1") -SsmlPath $ssml -OutPath $mp3 -SpeechApproved `
                        -TenantId $speech.tenant_id -ResourceId $speech.resource_id -Region $speech.region
                    $outcome.status = "ready"
                    $outcome.audio = if ($layout.Explicit) { $mp3 } else { "Briefings/$($run.run_id)/$stem.podcast.mp3" }
                }
                catch {
                    # Only the helper's fixed prerequisite reasons are recorded; everything else is a failure.
                    if (-not $_.Exception.Data.Contains("DailyBriefingPodcast.Blocked")) { throw }
                    $outcome.reason = $_.Exception.Message
                }
            }
        }
    }
}
catch {
    $outcome.status = "failed"
    $outcome.reason = "Podcast validation or synthesis failed. Check local configuration and the audio helpers."
    Write-Warning $outcome.reason
}

$json = $outcome | ConvertTo-Json
$null = $json | ConvertFrom-Json
[IO.File]::WriteAllText($outcomePath, $json, (New-Object Text.UTF8Encoding($false)))
[pscustomobject]$outcome
