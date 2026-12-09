#requires -Version 5.1
<#
.SYNOPSIS
    Validate model-written briefing SSML against the transcript, voice and current run.
.DESCRIPTION
    Prints one JSON line {"valid":bool,"errors":[{"code","detail"}]} and exits 0 when valid, 2 when invalid.
    Errors carry fixed codes and positions only, never transcript or source content, so they can be
    handed back to the model for its single retry. The script writes no files.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$SsmlPath,

    [Parameter(Mandatory)]
    [string]$TranscriptPath,

    [string]$Voice = $(if ($env:BRIEFING_VOICE) { $env:BRIEFING_VOICE } else { "de-DE-ConradNeural" }),

    # Optional DATA folder; adds the current run's labelled and unknown-sensitivity passages as protected text.
    [string]$DataPath
)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "ssml-tools.ps1")

$protected = @()
if ($DataPath) {
    $run = Get-Content -LiteralPath (Join-Path $DataPath "current-run.json") -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($run.run_id -notmatch '^\d{4}-\d{2}-\d{2}(?:-\d{6})?$') { throw "Invalid current run id." }
    $protected = Get-BriefingSsmlProtectedText -CollectPath (Join-Path (Join-Path (Join-Path $DataPath "runs") $run.run_id) "01-collect.json")
}
$result = Test-BriefingSsmlCandidate `
    -Ssml (Get-Content -LiteralPath $SsmlPath -Raw -Encoding UTF8) `
    -Transcript (Get-Content -LiteralPath $TranscriptPath -Raw -Encoding UTF8) `
    -Voice $Voice -ProtectedText $protected
[pscustomobject]@{ valid = $result.Valid; errors = @($result.Errors) } | ConvertTo-Json -Compress -Depth 4
if (-not $result.Valid) { exit 2 }
