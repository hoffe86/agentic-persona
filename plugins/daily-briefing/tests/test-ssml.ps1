#requires -Version 5.1
<#
Offline guardrail tests for model-written briefing SSML. The fixtures stand in for model output:
each entity type has accepted and rejected samples, plus structure, fidelity, markup and protected-content cases.
No model, network or Speech call is made. The file stays ASCII for Windows PowerShell 5.1.
#>
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$skill = Join-Path $root "skills\daily-briefing-podcast"
. (Join-Path $skill "scripts\ssml-tools.ps1")
$cli = Join-Path $skill "scripts\Test-BriefingSsmlFile.ps1"

$failures = New-Object System.Collections.Generic.List[string]
function Assert([bool]$condition, [string]$message) { if (-not $condition) { $failures.Add($message) } }

$voice = "de-DE-ConradNeural"
$multi = "de-DE-SeraphinaMultilingualNeural"
function New-Ssml([string[]]$paragraphs, [string]$voiceName = $voice, [string]$rate = "medium") {
    '<speak version="1.0" xml:lang="de-DE" xmlns="http://www.w3.org/2001/10/synthesis"><voice name="' + $voiceName +
        '"><prosody rate="' + $rate + '"><p>' + ($paragraphs -join '</p><break time="600ms"/><p>') + '</p></prosody></voice></speak>'
}
function Get-Codes($result) { @($result.Errors | ForEach-Object { $_.code }) }

# Each case: transcript paragraph(s), model SSML paragraph body, voice, expected error code ($null = valid).
$cases = @(
    # Dates
    @{ Name = "date dmy";           T = "Abgabe am 14.03.2025.";     B = 'Abgabe am <say-as interpret-as="date" format="dmy">14.03.2025</say-as>.'; E = $null }
    @{ Name = "date dm";            T = "Termin am 14.03.";          B = 'Termin am <say-as interpret-as="date" format="dm">14.03.</say-as>'; E = $null }
    @{ Name = "date year";          T = "Plan fuer 2026.";           B = 'Plan fuer <say-as interpret-as="date" format="y">2026</say-as>.'; E = $null }
    @{ Name = "date mdy rejected";  T = "Abgabe am 14.03.2025.";     B = 'Abgabe am <say-as interpret-as="date" format="mdy">14.03.2025</say-as>.'; E = "say_as_invalid" }
    @{ Name = "date spelled inline"; T = "Abgabe am 14.03.2025.";    B = 'Abgabe am vierzehnten Maerz.'; E = "transcript_mismatch" }
    # Times and durations
    @{ Name = "time hms24";         T = "Start um 09:30 Uhr.";       B = 'Start um <say-as interpret-as="time" format="hms24">09:30</say-as> Uhr.'; E = $null }
    @{ Name = "time hms12 rejected"; T = "Start um 09:30 Uhr.";      B = 'Start um <say-as interpret-as="time" format="hms12">09:30</say-as> Uhr.'; E = "say_as_invalid" }
    @{ Name = "duration sub";       T = "Dauer 90 Min.";             B = 'Dauer <sub alias="neunzig Minuten">90 Min.</sub>'; E = $null }
    @{ Name = "duration say-as rejected"; T = "Dauer 90 Min.";       B = 'Dauer <say-as interpret-as="duration">90 Min.</say-as>'; E = "say_as_invalid" }
    # Numbers
    @{ Name = "cardinal";           T = "Es gibt 1.250 Tickets.";    B = 'Es gibt <say-as interpret-as="cardinal">1.250</say-as> Tickets.'; E = $null }
    @{ Name = "ordinal";            T = "Der 3. Termin folgt.";      B = 'Der <say-as interpret-as="ordinal">3.</say-as> Termin folgt.'; E = $null }
    @{ Name = "cardinal format rejected"; T = "Es gibt 12 Tickets."; B = 'Es gibt <say-as interpret-as="cardinal" format="x">12</say-as> Tickets.'; E = "say_as_invalid" }
    @{ Name = "percent sub";        T = "Plus 20 % im Quartal.";     B = 'Plus <sub alias="zwanzig Prozent">20 %</sub> im Quartal.'; E = $null }
    @{ Name = "currency sub";       T = "Budget 1.200 EUR.";         B = 'Budget <sub alias="eintausendzweihundert Euro">1.200 EUR</sub>.'; E = $null }
    @{ Name = "currency say-as rejected"; T = "Budget 1.200 EUR.";   B = 'Budget <say-as interpret-as="currency">1.200 EUR</say-as>.'; E = "say_as_invalid" }
    @{ Name = "range sub";          T = "Slot 10-12 Uhr.";           B = 'Slot <sub alias="zehn bis zwoelf Uhr">10-12 Uhr</sub>.'; E = $null }
    @{ Name = "version sub";        T = "Version 2.4.1 ist live.";   B = 'Version <sub alias="zwei Punkt vier Punkt eins">2.4.1</sub> ist live.'; E = $null }
    @{ Name = "telephone";          T = "Ruf +49 89 1234567 an.";    B = 'Ruf <say-as interpret-as="telephone">+49 89 1234567</say-as> an.'; E = $null }
    @{ Name = "id characters";      T = "Ticket INC0012345 ist offen."; B = 'Ticket <say-as interpret-as="characters">INC0012345</say-as> ist offen.'; E = $null }
    @{ Name = "id digits";          T = "Raum 4711.";                B = 'Raum <say-as interpret-as="number_digit">4711</say-as>.'; E = $null }
    # Foreign words and acronyms
    @{ Name = "acronym sub";        T = "Neu in M365.";              B = 'Neu in <sub alias="M drei sechs fuenf">M365</sub>.'; E = $null }
    @{ Name = "acronym spelled";    T = "Thema KI.";                 B = 'Thema <say-as interpret-as="characters">KI</say-as>.'; E = $null }
    @{ Name = "english lang multilingual"; T = "Ein Pull Request wartet."; B = 'Ein <lang xml:lang="en-US">Pull Request</lang> wartet.'; V = $multi; E = $null }
    @{ Name = "english lang plain voice";  T = "Ein Pull Request wartet."; B = 'Ein <lang xml:lang="en-US">Pull Request</lang> wartet.'; E = "element_not_allowed" }
    @{ Name = "english alias plain voice"; T = "Ein Pull Request wartet."; B = 'Ein <sub alias="Pull Rikwest">Pull Request</sub> wartet.'; E = $null }
    @{ Name = "lang de-DE rejected"; T = "Ein Pull Request wartet."; B = 'Ein <lang xml:lang="de-DE">Pull Request</lang> wartet.'; V = $multi; E = "lang_invalid" }
    @{ Name = "phoneme ipa";        T = "Treffen mit Teams.";        B = 'Treffen mit <phoneme alphabet="ipa" ph="ti:mz">Teams</phoneme>.'; E = $null }
    @{ Name = "phoneme sapi rejected"; T = "Treffen mit Teams.";     B = 'Treffen mit <phoneme alphabet="sapi" ph="t iy m z">Teams</phoneme>.'; E = "phoneme_invalid" }
    # Aliases
    @{ Name = "alias empty";        T = "Neu in M365.";              B = 'Neu in <sub alias="">M365</sub>.'; E = "sub_alias_invalid" }
    @{ Name = "alias too long";     T = "Neu in M365.";              B = ('Neu in <sub alias="' + ('a' * 121) + '">M365</sub>.'); E = "sub_alias_invalid" }
    @{ Name = "alias markup";       T = "Neu in M365.";              B = 'Neu in <sub alias="&lt;b&gt;M365">M365</sub>.'; E = "raw_markup" }
    @{ Name = "alias url";          T = "Neu in M365.";              B = 'Neu in <sub alias="https://contoso.example">M365</sub>.'; E = "link_present" }
    # Content fidelity, markup and links
    @{ Name = "added sentence";     T = "Kurzer Tag.";               B = 'Kurzer Tag. Viel Erfolg!'; E = "transcript_mismatch" }
    @{ Name = "dropped paragraph";  T = @("Erster Punkt.", "Zweiter Punkt."); B = @('Erster Punkt.'); E = "transcript_mismatch" }
    @{ Name = "two paragraphs";     T = @("Erster Punkt.", "Zweiter Punkt."); B = @('Erster Punkt.', 'Zweiter Punkt.'); E = $null }
    @{ Name = "escaped ampersand";  T = "A & B sind bereit.";        B = 'A &amp; B sind bereit.'; E = $null }
    @{ Name = "raw markup text";    T = "Text <script> hier.";       B = 'Text &lt;script&gt; hier.'; E = "raw_markup" }
    @{ Name = "entity text";        T = "Text &amp; hier.";          B = 'Text &amp;amp; hier.'; E = "raw_markup" }
    @{ Name = "url text";           T = "Siehe www.contoso.example."; B = 'Siehe www.contoso.example.'; E = "link_present" }
    @{ Name = "mail text";          T = "Mail an a.b@contoso.example."; B = 'Mail an a.b@contoso.example.'; E = "link_present" }
    # Elements outside the voice profile and structure
    @{ Name = "emphasis";           T = "Wichtig.";                  B = '<emphasis>Wichtig.</emphasis>'; E = "element_not_allowed" }
    @{ Name = "audio";              T = "Ton.";                      B = 'Ton.<audio src="x.wav"/>'; E = "element_not_allowed" }
    @{ Name = "mstts";              T = "Froh.";                     B = '<mstts:express-as xmlns:mstts="http://www.w3.org/2001/mstts" style="cheerful">Froh.</mstts:express-as>'; E = "element_not_allowed" }
    @{ Name = "nested inline";      T = "Am 14.03.2025.";            B = 'Am <sub alias="x"><say-as interpret-as="date" format="dmy">14.03.2025</say-as></sub>.'; E = "structure_invalid" }
    @{ Name = "comment";            T = "Hallo.";                    B = 'Hallo.<!-- note -->'; E = "node_not_allowed" }
    @{ Name = "processing instruction"; T = "Hallo.";                B = 'Hallo.<?pi x?>'; E = "node_not_allowed" }
)

foreach ($case in $cases) {
    $voiceName = if ($case.V) { $case.V } else { $voice }
    $result = Test-BriefingSsmlCandidate -Ssml (New-Ssml @($case.B) $voiceName) -Transcript (@($case.T) -join "`n`n") -Voice $voiceName
    $codes = Get-Codes $result
    if ($null -eq $case.E) { Assert $result.Valid "$($case.Name): expected valid, got $($codes -join ', ')." }
    else { Assert (-not $result.Valid -and $codes -contains $case.E) "$($case.Name): expected $($case.E), got $($codes -join ', ')." }
}

# Document-level cases.
$plain = New-Ssml @("Hallo.")
$documentCases = @(
    @{ Name = "malformed";        S = $plain.Replace("</p>", ""); E = "xml_malformed" }
    @{ Name = "dtd";              S = '<!DOCTYPE speak [<!ENTITY x "y">]>' + $plain; E = "xml_malformed" }
    @{ Name = "wrong root lang";  S = $plain.Replace('xml:lang="de-DE"', 'xml:lang="en-US"'); E = "root_invalid" }
    @{ Name = "non-German voice"; S = (New-Ssml @("Hallo.") "en-US-JennyNeural"); E = "voice_invalid" }
    @{ Name = "two voices";       S = $plain.Replace('</voice>', '</voice><voice name="de-DE-KatjaNeural"/>'); E = "voice_count" }
    @{ Name = "long break";       S = $plain.Replace('<p>', '<break time="5000ms"/><p>'); E = "break_invalid" }
    @{ Name = "fast prosody";     S = (New-Ssml @("Hallo.") $voice "+50%"); E = "prosody_rate_invalid" }
    @{ Name = "text outside p";   S = $plain.Replace('<p>', 'Lose<p>'); E = "text_outside_paragraph" }
)
foreach ($case in $documentCases) {
    $codes = Get-Codes (Test-BriefingSsmlCandidate -Ssml $case.S -Transcript "Hallo." -Voice $voice)
    Assert ($codes -contains $case.E) "$($case.Name): expected $($case.E), got $($codes -join ', ')."
}
Assert ((Get-Codes (Test-BriefingSsmlCandidate -Ssml (New-Ssml @("Hallo.") "de-DE-KatjaNeural") -Transcript "Hallo." -Voice $voice)) -contains "voice_mismatch") "Configured voice must be enforced."
Assert ((Get-Codes (Test-BriefingSsmlCandidate -Ssml $plain -Transcript "Text <b> hier." -Voice $voice)) -contains "raw_markup") "Transcript markup must be rejected."

# Error details never echo transcript content.
$secret = "Vertrauliche Zahl 98765 bleibt intern."
$leak = Test-BriefingSsmlCandidate -Ssml (New-Ssml @("Etwas anderes.")) -Transcript $secret -Voice $voice
Assert (-not (($leak.Errors | ConvertTo-Json -Compress) -match '98765|Vertrauliche')) "Errors must not contain content."

# Protected content: labelled and unknown-sensitivity signal passages must not be spoken, also not via aliases.
$protectedPassage = "Die Fusion mit Contoso wird am Freitag verkuendet"
$protected = @($protectedPassage)
$spoken = "Heute: Die Fusion mit Contoso wird am Freitag verkuendet."
$codes = Get-Codes (Test-BriefingSsmlCandidate -Ssml (New-Ssml @($spoken)) -Transcript $spoken -Voice $voice -ProtectedText $protected)
Assert ($codes -contains "protected_content") "Protected passage in text must be rejected."
$aliasBody = 'Heute: <sub alias="die Fusion mit Contoso wird am Freitag verkuendet">Neuigkeit</sub>.'
$codes = Get-Codes (Test-BriefingSsmlCandidate -Ssml (New-Ssml @($aliasBody)) -Transcript "Heute: Neuigkeit." -Voice $voice -ProtectedText $protected)
Assert ($codes -contains "protected_content") "Protected passage in an alias must be rejected."
$safe = Test-BriefingSsmlCandidate -Ssml (New-Ssml @("Heute gibt es Neuigkeiten zur Fusion.")) -Transcript "Heute gibt es Neuigkeiten zur Fusion." -Voice $voice -ProtectedText $protected
Assert $safe.Valid "A short topic mention without the protected passage must pass."

$work = Join-Path ([IO.Path]::GetTempPath()) ("ssml-test-" + [guid]::NewGuid().ToString("N"))
try {
    $runPath = Join-Path $work "runs\2026-01-05"
    $null = New-Item -ItemType Directory -Path $runPath -Force
    '{"run_id":"2026-01-05","mode":"dry_run"}' | Set-Content -LiteralPath (Join-Path $work "current-run.json") -Encoding UTF8
    $collect = [ordered]@{ run_id = "2026-01-05"; status = "ok"; signals = @(
        [ordered]@{ labelled = $true; sensitivity = "confidential"; user_words = $protectedPassage; request = ""; deadline_text = ""; context = "" }
        [ordered]@{ labelled = $false; sensitivity = "unknown"; user_words = ""; request = "Bitte Budget fuer Q3 freigeben"; deadline_text = ""; context = "" }
        [ordered]@{ labelled = $false; sensitivity = "unlabelled"; user_words = "Offenes Thema fuer alle Kollegen heute"; request = ""; deadline_text = ""; context = "" }
    ) }
    $collect | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $runPath "01-collect.json") -Encoding UTF8
    $texts = Get-BriefingSsmlProtectedText -CollectPath (Join-Path $runPath "01-collect.json")
    Assert (@($texts).Count -eq 2 -and $texts -contains $protectedPassage -and $texts -contains "Bitte Budget fuer Q3 freigeben") "Labelled and unknown signals must be protected; unlabelled must not."
    Assert (@(Get-BriefingSsmlProtectedText -CollectPath (Join-Path $runPath "missing.json")).Count -eq 0) "Missing collect file yields no protected text."

    # CLI: JSON result with exit codes 0 (valid) and 2 (invalid).
    $transcriptPath = Join-Path $work "t.podcast.md"
    $ssmlPath = Join-Path $work "attempt.ssml"
    $engine = (Get-Process -Id $PID).Path
    "Plan fuer heute.`n`nZweiter Absatz." | Set-Content -LiteralPath $transcriptPath -Encoding UTF8
    (New-Ssml @("Plan fuer heute.", "Zweiter Absatz.")) | Set-Content -LiteralPath $ssmlPath -Encoding UTF8
    $output = & $engine -NoProfile -ExecutionPolicy Bypass -File $cli -SsmlPath $ssmlPath -TranscriptPath $transcriptPath -DataPath $work
    Assert ($LASTEXITCODE -eq 0 -and ($output | ConvertFrom-Json).valid -eq $true) "CLI must accept valid SSML with exit 0."
    (New-Ssml @($spoken)) | Set-Content -LiteralPath $ssmlPath -Encoding UTF8
    $spoken | Set-Content -LiteralPath $transcriptPath -Encoding UTF8
    $output = & $engine -NoProfile -ExecutionPolicy Bypass -File $cli -SsmlPath $ssmlPath -TranscriptPath $transcriptPath -DataPath $work
    $parsed = $output | ConvertFrom-Json
    Assert ($LASTEXITCODE -eq 2 -and $parsed.valid -eq $false -and @($parsed.errors.code) -contains "protected_content") "CLI must reject protected content with exit 2."
    Assert (-not ([string]$output -match 'Fusion|Contoso')) "CLI output must not contain content."
}
finally { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }

# The synthesis-time wrapper throws with codes only and returns the voice profile when valid.
Assert ((Test-BriefingSsml -Ssml (New-Ssml @("Hallo.") $multi)).Multilingual) "Wrapper must return the voice profile."
try { $null = Test-BriefingSsml -Ssml (New-Ssml @('Geheim <emphasis>98765</emphasis>.')); $failures.Add("Wrapper must throw on invalid SSML.") }
catch { Assert ($_.Exception.Message -notmatch '98765|Geheim' -and $_.Exception.Message -match 'element_not_allowed') "Wrapper error must list codes only." }

# The documented example must stay a valid fixture.
$examples = [IO.File]::ReadAllText((Join-Path $skill "references\ssml\examples.md"))
$exampleText = [regex]::Match($examples, '(?s)```text\r?\n(.*?)\r?\n```').Groups[1].Value
$exampleSsml = [regex]::Match($examples, '(?s)```xml\r?\n(.*?)\r?\n```').Groups[1].Value
$exampleResult = Test-BriefingSsmlCandidate -Ssml $exampleSsml -Transcript $exampleText -Voice $voice
Assert ($exampleText -and $exampleResult.Valid) "Documented example must pass: $((Get-Codes $exampleResult) -join ', ')."

# The bundled lexicon is a model reference and must stay well formed.
$lexicon = Read-BriefingSsmlLexicon -Path (Join-Path $skill "references\ssml\lexicon.de-DE.json")
Assert (@($lexicon).Count -ge 10) "Bundled lexicon must load."

if ($failures.Count -gt 0) {
    $failures | ForEach-Object { Write-Host "FAIL: $_" }
    exit 1
}
Write-Host "SSML guardrail tests passed ($($cases.Count + $documentCases.Count) fixtures) on PowerShell $($PSVersionTable.PSVersion)."
