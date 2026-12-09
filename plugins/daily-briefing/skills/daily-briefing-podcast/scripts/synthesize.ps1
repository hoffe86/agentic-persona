#requires -Version 5.1
<#
.SYNOPSIS
    Synthesize an SSML document to MP3 via Azure Speech REST with Microsoft Entra ID.

.DESCRIPTION
    Helper for the daily-briefing-podcast skill. Reads SSML from a file, gets a
    Microsoft Entra access token for the Speech resource from the signed-in
    Azure CLI, POSTs the SSML to the regional Azure Speech endpoint and writes
    the audio response to disk. Azure RBAC authorizes the request; resource keys
    are not used.

    The token stays in memory. The helper never signs in, prompts, retries or
    changes Azure settings. Missing settings, Azure CLI, sign-in, tenant match
    or Speech access throw a blocked error: its exception Data contains the key
    "DailyBriefingPodcast.Blocked" and its message is a fixed, non-sensitive reason.

.PARAMETER SsmlPath
    Path to the SSML file to synthesize.

.PARAMETER OutPath
    Path to write the resulting MP3.

.PARAMETER TenantId
    Microsoft Entra tenant ID of the Speech resource. The token must belong to it.

.PARAMETER ResourceId
    Azure resource ID of the Speech resource (Microsoft.CognitiveServices/accounts).
    The token request uses this resource's subscription, not the Azure CLI default.

.PARAMETER Region
    Azure region of the Speech resource, for example westeurope.

.PARAMETER Format
    Azure Speech output format. Defaults to audio-24khz-48kbitrate-mono-mp3.

.PARAMETER SpeechApproved
    Confirms that sending this transcript to the configured Azure Speech resource is approved.

.EXAMPLE
    .\synthesize.ps1 -SsmlPath .\briefing.ssml -OutPath .\briefing.mp3 -SpeechApproved `
        -TenantId $tenantId -ResourceId $resourceId -Region westeurope
#>

[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$SsmlPath,

    [Parameter(Mandatory)]
    [string]$OutPath,

    # Not Mandatory: PowerShell must never prompt for a value in an unattended run.
    [string]$TenantId,

    [string]$ResourceId,

    [string]$Region,

    [ValidateSet("audio-24khz-48kbitrate-mono-mp3")]
    [string]$Format = "audio-24khz-48kbitrate-mono-mp3",

    [switch]$SpeechApproved
)

$ErrorActionPreference = "Stop"

function Stop-Blocked([string]$Reason) {
    $exception = New-Object System.InvalidOperationException $Reason
    $exception.Data["DailyBriefingPodcast.Blocked"] = $true
    throw $exception
}

function Get-SpeechAccessToken([string]$SubscriptionId, [string]$ExpectedTenantId) {
    if (-not (Get-Command az -ErrorAction SilentlyContinue)) {
        Stop-Blocked "Azure CLI (az) is not available to the runner."
    }
    # Azure CLI stderr can name accounts; discard it and decide by the exit code.
    $ErrorActionPreference = "Continue"
    try {
        $output = @(& az account get-access-token --subscription $SubscriptionId `
            --scope "https://cognitiveservices.azure.com/.default" `
            --query accessToken --output tsv --only-show-errors 2>$null)
        $exitCode = $LASTEXITCODE
    }
    finally { $ErrorActionPreference = "Stop" }
    if ($exitCode -ne 0) {
        Stop-Blocked "Azure CLI has no valid sign-in for the Speech subscription. Sign in with az login during setup."
    }
    $lines = @($output | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
    $tenant = $null
    if ($lines.Count -eq 1) {
        $jwt = [regex]::Match($lines[0], '^[A-Za-z0-9_-]+\.(?<claims>[A-Za-z0-9_-]+)\.[A-Za-z0-9_-]*\z')
        if ($jwt.Success) {
            try {
                $claims = $jwt.Groups["claims"].Value.Replace('-', '+').Replace('_', '/')
                $claims = $claims.PadRight($claims.Length + (4 - $claims.Length % 4) % 4, '=')
                $tenant = [string]([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($claims)) | ConvertFrom-Json).tid
            }
            catch { $tenant = $null }
        }
    }
    if (-not $tenant) { Stop-Blocked "Azure CLI did not return a usable access token." }
    if ($tenant -ne $ExpectedTenantId) {
        Stop-Blocked "The Azure CLI token belongs to a different tenant than the configured Speech tenant."
    }
    $lines[0]
}

if (-not $SpeechApproved) { throw "Azure Speech processing is not approved for this transcript." }
# Strict formats keep the settings from injecting into the URL, header or Azure CLI arguments.
$resource = [regex]::Match([string]$ResourceId,
    '^/subscriptions/(?<subscription>[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})/resourceGroups/[-A-Za-z0-9_.()]{1,90}/providers/Microsoft\.CognitiveServices/accounts/[A-Za-z0-9][A-Za-z0-9_.-]{1,63}\z',
    [Text.RegularExpressions.RegexOptions]::IgnoreCase)
if ([string]$TenantId -notmatch '^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\z' -or
    -not $resource.Success -or
    [string]$Region -cnotmatch '^[a-z][a-z0-9]{1,39}\z') {
    Stop-Blocked "Azure Speech settings (tenant ID, resource ID, region) are missing or invalid."
}
if (-not (Test-Path -LiteralPath $SsmlPath -PathType Leaf)) { throw "SSML file not found." }
if ([IO.Path]::GetFullPath($SsmlPath) -eq [IO.Path]::GetFullPath($OutPath)) {
    throw "SSML and audio paths must differ."
}

$ssml = Get-Content -LiteralPath $SsmlPath -Raw -Encoding UTF8
# Same voice-aware guardrail that validates model-written SSML (references/ssml-generation.md).
. (Join-Path $PSScriptRoot "ssml-tools.ps1")
$null = Test-BriefingSsml -Ssml $ssml
$uri = "https://$($Region).tts.speech.microsoft.com/cognitiveservices/v1"

$token = Get-SpeechAccessToken -SubscriptionId $resource.Groups["subscription"].Value -ExpectedTenantId $TenantId
$headers = @{
    "Authorization"            = 'Bearer aad#{0}#{1}' -f $ResourceId, $token
    "Content-Type"             = "application/ssml+xml"
    "X-Microsoft-OutputFormat" = $Format
    "User-Agent"               = "daily-briefing-plugin/1.0"
}
$token = $null

$outDir = Split-Path -Parent $OutPath
if ($outDir) {
    [IO.Directory]::CreateDirectory($outDir) | Out-Null
}
$temporaryPath = "$OutPath.$([guid]::NewGuid().ToString('N')).partial"

Write-Host "Synthesizing -> $OutPath" -ForegroundColor Cyan

try {
    Invoke-RestMethod `
        -Uri        $uri `
        -Method     Post `
        -Headers    $headers `
        -Body       ([System.Text.Encoding]::UTF8.GetBytes($ssml)) `
        -OutFile    $temporaryPath `
        -MaximumRedirection 0 `
        -TimeoutSec 60 | Out-Null
    if (-not (Test-Path -LiteralPath $temporaryPath) -or (Get-Item -LiteralPath $temporaryPath).Length -lt 1KB) {
        throw "Synthesis produced no usable audio."
    }
    $bytes = [IO.File]::ReadAllBytes($temporaryPath)
    $isId3 = $bytes[0] -eq 0x49 -and $bytes[1] -eq 0x44 -and $bytes[2] -eq 0x33
    $isFrame = $bytes[0] -eq 0xFF -and ($bytes[1] -band 0xE0) -eq 0xE0
    if (-not ($isId3 -or $isFrame)) { throw "Synthesis did not return MP3 data." }
    Move-Item -LiteralPath $temporaryPath -Destination $OutPath -Force
}
catch {
    # Do not log service bodies or exception text: they can contain source text.
    $status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { $null }
    if ($status -eq 401 -or $status -eq 403) {
        Stop-Blocked "Azure Speech rejected the Microsoft Entra token (HTTP $status). Check the Speech role assignment and the custom domain."
    }
    if ($null -eq $status) { $status = "unavailable" }
    throw "Azure Speech synthesis failed (HTTP status: $status). Check quota, network and SSML locally."
}
finally {
    $headers = $null
    if (Test-Path -LiteralPath $temporaryPath) { Remove-Item -LiteralPath $temporaryPath }
}

$size = (Get-Item -LiteralPath $OutPath).Length
Write-Host "Wrote $OutPath ($([math]::Round($size / 1KB,1)) KB)" -ForegroundColor Green
