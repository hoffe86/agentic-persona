#requires -Version 5.1
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$scripts = Join-Path $root "skills\daily-briefing-podcast\scripts"
$synthesize = Join-Path $scripts "synthesize.ps1"
$publishPodcast = Join-Path $scripts "publish-podcast.ps1"
$temp = Join-Path ([IO.Path]::GetTempPath()) ("briefing-test-" + [guid]::NewGuid().ToString("N"))
[IO.Directory]::CreateDirectory($temp) | Out-Null
$oldPath = $env:PATH
$tenantId = "00000000-0000-4000-8000-00000000000a"
$subscriptionId = "00000000-0000-4000-8000-00000000000b"
$resourceId = "/subscriptions/$subscriptionId/resourceGroups/rg-synthetic/providers/Microsoft.CognitiveServices/accounts/speech-synthetic"
$speech = @{ TenantId = $tenantId; ResourceId = $resourceId; Region = "westeurope" }
$speechConfig = @{ tenant_id = $tenantId; resource_id = $resourceId; region = "westeurope" }
# Mocks read only $testState: PowerShell scoping is dynamic, so other names could resolve to the helpers' variables.
$testState = @{ Requests = 0; ResponseMode = "ok"; LastBody = $null; LastHeaders = $null; AzCalls = 0; AzMode = "ok"; LastAzArgs = $null; Token = $null }

function Assert($condition, [string]$message) {
    if (-not $condition) { throw $message }
}

function Assert-Throws([scriptblock]$action, [string]$message) {
    $threw = $false
    try { & $action }
    catch { $threw = $true }
    Assert $threw $message
}

function Get-Failure([scriptblock]$action) {
    try { $null = & $action }
    catch { return $_ }
    $null
}

function Test-Blocked($failure) {
    $null -ne $failure -and $failure.Exception.Data.Contains("DailyBriefingPodcast.Blocked")
}

function ConvertTo-Base64Url([string]$text) {
    [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

# Built at run time, so the repository contains no token-like literal.
function New-SyntheticToken([string]$tenant) {
    (ConvertTo-Base64Url '{"alg":"none","typ":"JWT"}') + "." +
        (ConvertTo-Base64Url ('{"aud":"https://cognitiveservices.azure.com","tid":"' + $tenant + '"}')) + ".synthetic-signature"
}
$testState.Token = New-SyntheticToken $tenantId

function az {
    $testState.AzCalls++
    $testState.LastAzArgs = @($args)
    switch ($testState.AzMode) {
        "ok" { $global:LASTEXITCODE = 0; $testState.Token }
        "wrong-tenant" { $global:LASTEXITCODE = 0; New-SyntheticToken "00000000-0000-4000-8000-00000000000c" }
        "malformed" { $global:LASTEXITCODE = 0; "not-a-token" }
        "signed-out" { Write-Error "SYNTHETIC AZ ERROR - must not be logged"; $global:LASTEXITCODE = 1 }
    }
}

function Invoke-RestMethod {
    param($Uri, $Method, $Headers, $Body, $OutFile, $MaximumRedirection, $TimeoutSec)
    $testState.Requests++
    Assert ($Uri -eq "https://westeurope.tts.speech.microsoft.com/cognitiveservices/v1") "Unexpected Speech destination."
    Assert ($Method -eq "Post") "Expected one POST."
    Assert ($MaximumRedirection -eq 0) "Speech requests must not follow redirects."
    $testState.LastHeaders = $Headers.Clone()
    $testState.LastBody = [Text.Encoding]::UTF8.GetString($Body)
    if ($testState.ResponseMode -in @("unauthorized", "forbidden")) {
        $exception = New-Object System.Exception "SYNTHETIC PRIVATE RESPONSE - must not be logged"
        $statusCode = if ($testState.ResponseMode -eq "unauthorized") { 401 } else { 403 }
        Add-Member -InputObject $exception -NotePropertyName Response -NotePropertyValue ([pscustomobject]@{ StatusCode = $statusCode })
        throw $exception
    }
    if ($testState.ResponseMode -eq "fail") {
        [IO.File]::WriteAllText($OutFile, "partial synthetic response")
        throw "SYNTHETIC PRIVATE RESPONSE - must not be logged"
    }
    $bytes = New-Object byte[] 2048
    if ($testState.ResponseMode -eq "ok") {
        $bytes[0] = 0x49; $bytes[1] = 0x44; $bytes[2] = 0x33
    }
    if ($testState.ResponseMode -eq "short") { $bytes = New-Object byte[] 8 }
    [IO.File]::WriteAllBytes($OutFile, $bytes)
}

function New-TestSsml([string[]]$paragraphs) {
    '<speak version="1.0" xml:lang="de-DE" xmlns="http://www.w3.org/2001/10/synthesis"><voice name="de-DE-ConradNeural"><prosody rate="medium"><p>' +
        ($paragraphs -join '</p><break time="600ms"/><p>') + '</p></prosody></voice></speak>'
}

# Stands in for model-written SSML; $attempts lists the attempt files to write (1 and optionally 2).
function New-Fixture([string]$name, [string]$mode, $podcast, [string]$configMode = $mode, [string]$sourceStatus = "ok", [object[]]$attempts = @($null)) {
    $dataPath = Join-Path $temp $name
    $runPath = Join-Path $dataPath "runs\2026-12-08"
    $outputRoot = Join-Path $temp "$name-output"
    $briefingsPath = Join-Path $outputRoot "2026-12-08"
    [IO.Directory]::CreateDirectory($runPath) | Out-Null
    [IO.Directory]::CreateDirectory($briefingsPath) | Out-Null
    @{ mode = $configMode; podcast = $podcast; local_output_folder = $outputRoot } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $dataPath "config.json") -Encoding UTF8
    @{ run_id = "2026-12-08"; mode = $mode } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dataPath "current-run.json") -Encoding UTF8
    foreach ($phase in @("01-collect.json", "02-classify.json")) {
        @{ run_id = "2026-12-08"; status = $sourceStatus } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runPath $phase) -Encoding UTF8
    }
    $briefingPath = Join-Path $briefingsPath "2026-12-08.md"
    Set-Content -LiteralPath $briefingPath -Value "Synthetic English briefing. Keep this output." -Encoding UTF8
    Set-Content -LiteralPath (Join-Path $briefingsPath "2026-12-08.podcast.md") -Value "Guten Morgen. Dies ist ein synthetischer Test." -Encoding UTF8
    $valid = New-TestSsml @("Guten Morgen. Dies ist ein synthetischer Test.")
    for ($i = 0; $i -lt $attempts.Count; $i++) {
        $content = if ($null -eq $attempts[$i]) { $valid } else { [string]$attempts[$i] }
        if ($content -ne "skip") {
            [IO.File]::WriteAllText((Join-Path $runPath "04-podcast.attempt-$($i + 1).ssml"), $content, (New-Object Text.UTF8Encoding($false)))
        }
    }
    @{ DataPath = $dataPath; BriefingPath = $briefingPath }
}

function Get-OutputRoot($fixture) {
    Split-Path -Parent (Split-Path -Parent $fixture.BriefingPath)
}

function Assert-RejectedPublication($fixture, [string]$message) {
    $requests = $testState.Requests
    $tokens = $testState.AzCalls
    Assert-Throws { & $publishPodcast @fixture } $message
    Assert ($testState.Requests -eq $requests -and $testState.AzCalls -eq $tokens) "Rejected paths must not call Speech or request tokens."
}

try {
    $env:PATH = $temp
    Assert (-not (Get-Command az -CommandType Application -ErrorAction SilentlyContinue)) "Offline tests must not reach an installed Azure CLI."
    $ssml = Join-Path $temp "2026-12-08.dry-run-1035.podcast.ssml"
    $mp3 = Join-Path $temp "2026-12-08.dry-run-1035.podcast.mp3"
    [IO.File]::WriteAllText($ssml, (New-TestSsml @("Guten Morgen. A &amp; B sind wichtig.", 'Termin am <say-as interpret-as="date" format="dmy">08.12.2026</say-as>.')), (New-Object Text.UTF8Encoding($false)))
    Assert-Throws { & $synthesize -SsmlPath $ssml -OutPath $mp3 @speech } "Missing approval must block audio."
    foreach ($invalid in @(
        @{ TenantId = "" },
        @{ TenantId = "not-a-tenant" },
        @{ ResourceId = "" },
        @{ ResourceId = "$resourceId#injected" },
        @{ ResourceId = "$resourceId`r`nX-Injected: 1" },
        @{ ResourceId = $resourceId.Replace("Microsoft.CognitiveServices/accounts", "Microsoft.Storage/storageAccounts") },
        @{ Region = "" },
        @{ Region = "example.invalid/path" },
        @{ Region = "westeurope`n" }
    )) {
        $settings = $speech.Clone()
        foreach ($name in $invalid.Keys) { $settings[$name] = $invalid[$name] }
        $failure = Get-Failure { & $synthesize -SsmlPath $ssml -OutPath $mp3 -SpeechApproved @settings }
        Assert (Test-Blocked $failure) "Missing or injected Speech settings must block audio."
    }
    $unsafe = Join-Path $temp "unsafe.ssml"
    foreach ($payload in @(
        '<!DOCTYPE speak [<!ENTITY x SYSTEM "file:///synthetic">]><speak>&x;</speak>',
        '<speak version="1.0" xml:lang="de-DE" xmlns="http://www.w3.org/2001/10/synthesis"><audio src="https://example.invalid"/></speak>',
        '<speak>'
    )) {
        [IO.File]::WriteAllText($unsafe, $payload)
        Assert-Throws { & $synthesize -SsmlPath $unsafe -OutPath $mp3 -SpeechApproved @speech } "Unsafe or invalid SSML must fail."
    }
    Assert ($testState.Requests -eq 0 -and $testState.AzCalls -eq 0) "Rejected inputs must not request a token or call Speech."


    foreach ($mode in @("signed-out", "wrong-tenant", "malformed")) {
        $testState.AzMode = $mode
        $failure = Get-Failure { & $synthesize -SsmlPath $ssml -OutPath $mp3 -SpeechApproved @speech }
        Assert (Test-Blocked $failure) "Azure CLI result '$mode' must block audio."
        Assert ($failure.ToString() -notmatch "SYNTHETIC AZ ERROR") "Azure CLI error output leaked."
    }
    $testState.AzMode = "ok"
    $azMock = ${function:az}
    Remove-Item function:az
    try { $failure = Get-Failure { & $synthesize -SsmlPath $ssml -OutPath $mp3 -SpeechApproved @speech } }
    finally { Set-Item function:az -Value $azMock }
    Assert (Test-Blocked $failure) "A missing Azure CLI must block audio."
    Assert ($testState.AzCalls -eq 3 -and $testState.Requests -eq 0) "Speech must not be called without a verified token."

    $streams = & $synthesize -SsmlPath $ssml -OutPath $mp3 -SpeechApproved @speech *>&1 | Out-String
    Assert ($testState.Requests -eq 1 -and $testState.AzCalls -eq 4) "Expected one token request and one mocked Speech request."
    Assert (($testState.LastAzArgs -join " ") -ceq "account get-access-token --subscription $subscriptionId --scope https://cognitiveservices.azure.com/.default --query accessToken --output tsv --only-show-errors") "The token request must use the Speech subscription and the Cognitive Services scope."
    Assert ($testState.LastHeaders["Authorization"] -ceq "Bearer aad#$resourceId#$($testState.Token)") "Speech must receive the Entra token for the configured resource."
    Assert (-not $testState.LastHeaders.ContainsKey("Ocp-Apim-Subscription-Key")) "Resource keys must not be sent."
    Assert (-not $streams.Contains($testState.Token)) "The access token must never be output."
    Assert ((Get-Item -LiteralPath $mp3).Length -eq 2048) "Audio was not persisted."
    Assert ($testState.LastBody -ceq (Get-Content -LiteralPath $ssml -Raw -Encoding UTF8)) "Request must contain the saved UTF-8 SSML."
    $originalAudio = [Convert]::ToBase64String([IO.File]::ReadAllBytes($mp3))
    foreach ($mode in @("short", "not-mp3", "fail", "unauthorized", "forbidden")) {
        $testState.ResponseMode = $mode
        $before = $testState.Requests
        $failure = Get-Failure { & $synthesize -SsmlPath $ssml -OutPath $mp3 -SpeechApproved @speech }
        Assert ($null -ne $failure) "Invalid synthesis must fail."
        Assert ((Test-Blocked $failure) -eq ($mode -in @("unauthorized", "forbidden"))) "Only a Speech 401/403 blocks; other errors fail."
        Assert ($failure.ToString() -notmatch "SYNTHETIC PRIVATE RESPONSE") "Service response leaked into error."
        Assert ($testState.Requests -eq $before + 1) "Failed synthesis must not retry."
        Assert ([Convert]::ToBase64String([IO.File]::ReadAllBytes($mp3)) -ceq $originalAudio) "Failed synthesis must preserve prior audio."
        Assert (@(Get-ChildItem -LiteralPath $temp -Filter "*.partial").Count -eq 0) "Partial audio was not cleaned up."
    }

    $testState.ResponseMode = "ok"
    $before = $testState.Requests
    $beforeAz = $testState.AzCalls
    $approved = @{ enabled = $true; speech_approved = $true; speech = $speechConfig }
    $fixture = New-Fixture "flat-path" "persist" $approved
    $flat = Join-Path (Get-OutputRoot $fixture) "2026-12-08.md"
    Copy-Item -LiteralPath $fixture.BriefingPath -Destination $flat
    $fixture.BriefingPath = $flat
    Assert-RejectedPublication $fixture "Flat publication paths must be rejected."

    $fixture = New-Fixture "other-run" "persist" $approved
    $other = Join-Path (Join-Path (Get-OutputRoot $fixture) "2026-12-08-094501") "2026-12-08.md"
    [IO.Directory]::CreateDirectory((Split-Path -Parent $other)) | Out-Null
    Copy-Item -LiteralPath $fixture.BriefingPath -Destination $other
    $fixture.BriefingPath = $other
    Assert-RejectedPublication $fixture "Another run's report must be rejected."

    $fixture = New-Fixture "nested-path" "persist" $approved
    $nested = Join-Path (Join-Path (Split-Path -Parent $fixture.BriefingPath) "nested") "2026-12-08.md"
    [IO.Directory]::CreateDirectory((Split-Path -Parent $nested)) | Out-Null
    Copy-Item -LiteralPath $fixture.BriefingPath -Destination $nested
    $fixture.BriefingPath = $nested
    Assert-RejectedPublication $fixture "Nested paths must not pass the exact-parent guard."

    $fixture = New-Fixture "traversal-path" "persist" $approved
    $fixture.BriefingPath = Join-Path (Split-Path -Parent $fixture.BriefingPath) "../2026-12-08/2026-12-08.md"
    Assert-RejectedPublication $fixture "Traversal must be rejected even when it normalizes inside the output root."

    $fixture = New-Fixture "invalid-run" "persist" $approved
    @{ run_id = "../escape"; mode = "persist" } | ConvertTo-Json |
        Set-Content -LiteralPath (Join-Path $fixture.DataPath "current-run.json") -Encoding UTF8
    Assert-RejectedPublication $fixture "Invalid current run IDs must be rejected before publication."

    $fixture = New-Fixture "redirected-publication" "persist" $approved
    $outside = Join-Path $temp "outside-publication"
    $originalFolder = Split-Path -Parent $fixture.BriefingPath
    Move-Item -LiteralPath $originalFolder -Destination $outside
    $linkType = if ([IO.Path]::DirectorySeparatorChar -eq '\') { "Junction" } else { "SymbolicLink" }
    New-Item -ItemType $linkType -Path $originalFolder -Target $outside | Out-Null
    Assert-RejectedPublication $fixture "Redirected publication ancestors must be rejected."
    # Delete only the link. Windows PowerShell 5.1 Remove-Item has a junction bug.
    [IO.Directory]::Delete($originalFolder)
    Assert (Test-Path -LiteralPath $outside -PathType Container) "Link cleanup must preserve the target."

    $fixture = New-Fixture "dry-run" "dry_run" $approved
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "dry_run" -and $null -eq $outcome.audio) "Dry run must validate SSML without audio."
    Assert (Test-Path -LiteralPath $outcome.ssml) "Dry run must persist the validated SSML."
    Assert ($testState.Requests -eq $before -and $testState.AzCalls -eq $beforeAz) "Dry run requested a token or called Speech despite valid approval and settings."
    Assert-Throws { & $publishPodcast @fixture } "The same run must not synthesize twice."
    $fixture = New-Fixture "mode-changed" "persist" $approved -configMode "dry_run"
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "dry_run") "Mode changes must fail safe to dry run."
    $fixture = New-Fixture "disabled" "persist" @{ enabled = $false; speech_approved = $true; speech = $speechConfig }
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "disabled" -and $null -eq $outcome.ssml) "Disabled podcast must not validate or synthesize."

    # Model SSML attempt protocol: one retry, no fallback, no Speech request on failure.
    $invalid = New-TestSsml @("Guten Morgen. Dies ist ein <emphasis>synthetischer</emphasis> Test.")
    $changed = New-TestSsml @("Guten Morgen. Dies ist ein anderer Test.")
    $fixture = New-Fixture "retry-ok" "dry_run" $approved -attempts @($invalid, $null)
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "dry_run" -and $null -ne $outcome.ssml) "A valid second attempt must be accepted."
    $fixture = New-Fixture "retry-failed" "persist" $approved -attempts @($invalid, $changed)
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "failed" -and $null -eq $outcome.ssml -and $outcome.reason -match "after 2 attempt") "Two invalid attempts must stop the podcast step."
    Assert ((@($outcome.ssml_errors) -join ",") -eq "transcript_mismatch") "The outcome must report the final attempt's error codes."
    Assert (-not (Test-Path -LiteralPath (Join-Path (Get-OutputRoot $fixture) "2026-12-08/2026-12-08.podcast.ssml"))) "Invalid SSML must not be published or wrapped as plain text."
    $fixture = New-Fixture "first-invalid" "persist" $approved -attempts @($invalid)
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "failed" -and @($outcome.ssml_errors) -contains "element_not_allowed") "An invalid attempt without retry must fail."
    $fixture = New-Fixture "missing-attempt" "persist" $approved -attempts @()
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "failed" -and $outcome.reason -match "missing") "Missing model SSML must fail."
    $fixture = New-Fixture "third-attempt" "persist" $approved -attempts @($invalid, $invalid, $null)
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "failed" -and $outcome.reason -match "single retry") "A third attempt exceeds the retry budget."
    $fixture = New-Fixture "gap-attempt" "persist" $approved -attempts @("skip", $null)
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "failed") "A retry without a first attempt must fail."
    $fixture = New-Fixture "protected" "persist" $approved
    $collectPath = Join-Path $fixture.DataPath "runs\2026-12-08\01-collect.json"
    @{ run_id = "2026-12-08"; status = "ok"; signals = @(@{ labelled = $true; sensitivity = "confidential"; context = "Dies ist ein synthetischer Test" }) } |
        ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $collectPath -Encoding UTF8
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "failed" -and @($outcome.ssml_errors) -contains "protected_content") "Spoken labelled passages must fail the podcast step."
    Assert ($testState.Requests -eq $before -and $testState.AzCalls -eq $beforeAz) "Failed SSML validation must not request a token or call Speech."
    $fixture = New-Fixture "old-config" "persist" $null
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "blocked" -and $outcome.reason -match "approval") "Older configs must require processing approval."
    $fixture = New-Fixture "failed-source" "persist" $approved -sourceStatus "blocked"
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "skipped" -and $null -eq $outcome.ssml) "Blocked sources must not become an audio success."
    $fixture = New-Fixture "missing-settings" "persist" @{ enabled = $true; speech_approved = $true }
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "blocked" -and $outcome.reason -match "settings") "Missing Speech settings must be explicit."
    $testState.AzMode = "signed-out"
    $fixture = New-Fixture "signed-out" "persist" $approved
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "blocked" -and $outcome.reason -match "sign-in") "A missing Azure CLI sign-in must be explicit."
    $testState.AzMode = "ok"
    Assert ($testState.Requests -eq $before) "Blocked, disabled or dry-run publication issued a Speech request."
    Assert ($testState.AzCalls -eq $beforeAz + 1) "Only the signed-out publication may request a token."
    $testState.ResponseMode = "forbidden"
    $fixture = New-Fixture "forbidden" "persist" $approved
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "blocked" -and $outcome.reason -match "role" -and $null -eq $outcome.audio) "A missing Speech role must be explicit, not success-shaped."
    Assert ($testState.Requests -eq $before + 1) "A rejected token must not be retried."
    $testState.ResponseMode = "ok"
    $fixture = New-Fixture "ready" "persist" $approved
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "ready" -and $null -ne $outcome.audio) "Approved publish must produce verified audio."
    $outputRun = Split-Path -Parent $fixture.BriefingPath
    foreach ($artifact in @($outcome.transcript, $outcome.ssml, $outcome.audio)) {
        Assert ([IO.Path]::IsPathRooted($artifact) -and (Split-Path -Parent $artifact) -eq $outputRun) "Outcome references must identify the actual output run folder."
        Assert (Test-Path -LiteralPath $artifact -PathType Leaf) "Every reported artifact must exist."
    }
    Assert ($testState.Requests -eq $before + 2) "Approved publish must issue one request."
    $persisted = Get-Content -LiteralPath (Join-Path $fixture.DataPath "runs\2026-12-08\04-podcast.json") -Raw -Encoding UTF8 | ConvertFrom-Json
    Assert ($persisted.audio -eq $outcome.audio) "Persisted outcome must identify this run's audio."
    Assert (-not (Test-Path -LiteralPath (Join-Path $fixture.DataPath "Briefings"))) "Reports and podcasts must never be written to DATA."
    $outputRoot = Get-OutputRoot $fixture
    Assert (-not (Test-Path -LiteralPath (Join-Path $outputRoot "runs"))) "Private runs must never be copied into output."
    Assert (-not (Test-Path -LiteralPath (Join-Path $outputRoot "config.json"))) "Private config must never be copied into output."
    $filesBefore = @{}
    foreach ($path in @($fixture.BriefingPath, $outcome.transcript, $outcome.ssml, $outcome.audio,
            (Join-Path $fixture.DataPath "runs/2026-12-08/04-podcast.json"))) {
        $filesBefore[$path] = [Convert]::ToBase64String([IO.File]::ReadAllBytes($path))
    }
    Assert-RejectedPublication $fixture "A completed run must not publish twice."
    foreach ($path in $filesBefore.Keys) {
        Assert ([Convert]::ToBase64String([IO.File]::ReadAllBytes($path)) -ceq $filesBefore[$path]) "A rejected rerun changed an existing output."
    }

    # DATA holds only config, lock, state and temporary run files: no fallback publication there.
    $fixture = New-Fixture "no-output-root" "persist" $approved
    @{ mode = "persist"; podcast = $approved } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $fixture.DataPath "config.json") -Encoding UTF8
    $dataRun = Join-Path (Join-Path $fixture.DataPath "Briefings") "2026-12-08"
    [IO.Directory]::CreateDirectory((Split-Path -Parent $dataRun)) | Out-Null
    Move-Item -LiteralPath (Split-Path -Parent $fixture.BriefingPath) -Destination $dataRun
    $fixture.BriefingPath = Join-Path $dataRun "2026-12-08.md"
    Assert-RejectedPublication $fixture "A missing output root must not publish into DATA."
    $fixture = New-Fixture "output-in-data" "persist" $approved
    $dataOutput = Join-Path $fixture.DataPath "Briefings"
    @{ mode = "persist"; podcast = $approved; local_output_folder = $dataOutput } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $fixture.DataPath "config.json") -Encoding UTF8
    [IO.Directory]::CreateDirectory($dataOutput) | Out-Null
    Move-Item -LiteralPath (Split-Path -Parent $fixture.BriefingPath) -Destination (Join-Path $dataOutput "2026-12-08")
    $fixture.BriefingPath = Join-Path (Join-Path $dataOutput "2026-12-08") "2026-12-08.md"
    Assert-RejectedPublication $fixture "An output root inside DATA must be rejected."
    Assert (-not (Test-Path -LiteralPath (Join-Path $fixture.DataPath "runs/2026-12-08/04-podcast.json"))) "Rejected publication must not record an outcome."

    $fixture = New-Fixture "ssml-collision" "persist" $approved
    $collision = [IO.Path]::ChangeExtension($fixture.BriefingPath, "podcast.ssml")
    [IO.File]::WriteAllText($collision, "old SSML")
    Assert-RejectedPublication $fixture "Existing SSML must never be overwritten."
    Assert ([IO.File]::ReadAllText($collision) -ceq "old SSML") "SSML collision changed the old output."
    $fixture = New-Fixture "audio-collision" "persist" $approved
    $collision = [IO.Path]::ChangeExtension($fixture.BriefingPath, "podcast.mp3")
    [IO.File]::WriteAllText($collision, "old audio")
    Assert-RejectedPublication $fixture "Existing audio must never be overwritten."
    Assert ([IO.File]::ReadAllText($collision) -ceq "old audio") "Audio collision changed the old output."
    $testState.ResponseMode = "fail"
    $fixture = New-Fixture "service-failure" "persist" $approved
    $outcome = & $publishPodcast @fixture
    Assert ($outcome.status -eq "failed" -and $null -eq $outcome.audio) "A service failure must be explicit, not success-shaped."
    Assert ((Get-Content -LiteralPath $fixture.BriefingPath -Raw) -match "Keep this output") "Podcast failure must preserve the English briefing."
    Assert (Test-Path -LiteralPath (Join-Path $fixture.DataPath "runs\2026-12-08\04-podcast.json")) "Podcast failure must persist an outcome."
    foreach ($outcomeFile in Get-ChildItem -LiteralPath $temp -Filter "04-podcast.json" -Recurse) {
        $content = Get-Content -LiteralPath $outcomeFile.FullName -Raw -Encoding UTF8
        Assert (-not $content.Contains($testState.Token) -and $content -notmatch "SYNTHETIC") "Podcast outcomes must not contain tokens, Azure CLI output or service responses."
    }

    $rules = Join-Path $root "skills\daily-briefing\references"
    $runner = Get-Content -LiteralPath (Join-Path $rules "run-local.md") -Raw -Encoding UTF8
    Assert ($runner.Contains("shared-rules.md")) "Local runner must load the shared rules."
    $phases = @("phase-1-collect.md", "phase-2-classify.md", "phase-3-persist-tasks.md", "phase-4-publish-briefing.md")
    $lastPosition = -1
    for ($index = 0; $index -lt $phases.Count; $index++) {
        $phase = $phases[$index]
        Assert (Test-Path -LiteralPath (Join-Path $rules $phase) -PathType Leaf) "Missing shared phase: $phase."
        $position = $runner.IndexOf($phase)
        Assert ($position -gt $lastPosition) "Local runner must load $phase in order."
        $lastPosition = $position
    }

    $entryPath = Join-Path $root "docs\hosts\local.md"
    $entry = Get-Content -LiteralPath $entryPath -Raw -Encoding UTF8
    Assert ($entry.Contains("daily-briefing:daily-briefing") -and $entry.Contains("references/run-local.md")) "Local hosts must use the agent and shared runner."
    Assert ($entry.Contains("standard per-user folder") -and -not $entry.Contains("DAILY_BRIEFING_DATA") -and -not $entry.Contains("DATA =")) "Local entry must use only the standard per-user folder without binding DATA."
    Assert ($entry.Contains("caller supplies no bindings")) "Local callers must not supply DATA, host relay or plugin path bindings."
    Assert ($entry -notmatch 'C:\\Users\\') "Local host setup must not depend on a user's profile path."

    $documents = @(
        (Join-Path $root "README.md")
    ) + @(Get-ChildItem -LiteralPath (Join-Path $root "docs"), (Join-Path $root "skills") -Filter "*.md" -Recurse | Select-Object -ExpandProperty FullName)
    foreach ($document in $documents) {
        $text = [regex]::Replace((Get-Content -LiteralPath $document -Raw -Encoding UTF8), '(?s)```.*?```|`[^`\r\n]*`', '')
        foreach ($link in [regex]::Matches($text, '\]\((?<path>[^)\r\n]+)\)')) {
            $target = $link.Groups["path"].Value
            if ($target -match '^[a-zA-Z]+:|^#') { continue }
            $target = [Uri]::UnescapeDataString(($target -split '#', 2)[0]).Replace('/', '\')
            Assert (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $document) $target)) "Broken local link in ${document}: $target."
        }
    }
    Write-Host "PASS: offline preparation, dry-run/approval policy, Entra ID token handling, mocked synthesis/failures and host prompt wiring."
}
finally {
    $env:PATH = $oldPath
    Remove-Item -LiteralPath $temp -Recurse -Force
}
