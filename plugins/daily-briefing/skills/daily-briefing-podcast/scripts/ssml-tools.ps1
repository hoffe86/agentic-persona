#requires -Version 5.1
# Shared SSML helpers for German briefing audio. Dot-source this file; it defines functions only.
# The file stays ASCII so Windows PowerShell 5.1 reads it correctly without a BOM.

$script:SsmlNamespace = "http://www.w3.org/2001/10/synthesis"
$script:XmlNamespace = "http://www.w3.org/XML/1998/namespace"
$script:SayAsFormats = @{
    "date"         = @("dmy", "dm", "y")
    "time"         = @("hms24")
    "cardinal"     = @()
    "ordinal"      = @()
    "number_digit" = @()
    "characters"   = @()
    "telephone"    = @()
}
$script:InlineElements = @("say-as", "sub", "phoneme", "lang")

function Get-BriefingSsmlVoiceProfile {
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Voice)
    if ($Voice -cnotmatch '^de-DE-[A-Za-z]+Neural\z') { throw "Use a German Azure neural voice name." }
    $multilingual = $Voice -cmatch 'Multilingual'
    $elements = @("speak", "voice", "prosody", "p", "break", "say-as", "sub", "phoneme")
    # Azure supports <lang> only for multilingual voices; other voices get the lexicon's German alias.
    if ($multilingual) { $elements += "lang" }
    [pscustomobject]@{ Name = $Voice; Multilingual = $multilingual; Elements = $elements }
}

function Test-BriefingSsmlRate([string]$Rate) {
    if ($Rate -cin @("x-slow", "slow", "medium", "fast")) { return $true }
    if ($Rate -cmatch '^[+-]?(\d{1,2})%\z') { return ([int]$Matches[1] -le 30) }
    $false
}

function Read-BriefingSsmlLexicon {
    param([string[]]$Path = @())
    $entries = New-Object 'System.Collections.Generic.Dictionary[string,object]' ([StringComparer]::Ordinal)
    foreach ($file in $Path) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "SSML lexicon not found." }
        try { $doc = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json }
        catch { throw "SSML lexicon is not valid JSON." }
        if ($doc.version -ne 1 -or $doc.locale -cne "de-DE" -or $null -eq $doc.entries) { throw "SSML lexicon must be version 1 for de-DE." }
        foreach ($item in @($doc.entries)) {
            $term = [string]$item.term
            $alias = [string]$item.alias
            $lang = [string]$item.lang
            $ph = [string]$item.ph
            $spell = $item.spell -eq $true
            if ($term -notmatch '^\S(?:[^\x00-\x1F<>]{0,58}\S)?\z') { throw "SSML lexicon term is invalid." }
            if ($alias -and $alias -notmatch '^[^\x00-\x1F<>]{1,120}\z') { throw "SSML lexicon alias is invalid." }
            if ($lang -and ($lang -cnotmatch '^[a-z]{2}-[A-Z]{2}\z' -or $lang -ceq "de-DE" -or -not $alias)) {
                throw "SSML lexicon language entries need a non-German locale and a German alias fallback."
            }
            if ($ph -and $ph -notmatch '^[^\s<>&"]{1,80}\z') { throw "SSML lexicon phoneme is invalid." }
            $modes = @(($alias -and -not $lang), [bool]$lang, [bool]$ph, $spell) | Where-Object { $_ }
            if (@($modes).Count -ne 1) { throw "Each SSML lexicon entry needs exactly one of alias, lang (with alias), ph or spell." }
            $entries[$term] = [pscustomobject]@{ Term = $term; Alias = $alias; Lang = $lang; Ph = $ph; Spell = $spell }
        }
    }
    @($entries.Values | Sort-Object -Property @{ Expression = { $_.Term.Length }; Descending = $true }, Term)
}


function Get-BriefingSsmlTokens([string]$Text) {
    if (-not $Text) { return @() }
    @([regex]::Matches($Text.ToLowerInvariant(), '[\p{L}\p{N}]+') | ForEach-Object { $_.Value })
}

function Get-BriefingSsmlParagraphs([string]$Transcript) {
    $clean = [regex]::Replace($Transcript, '[\x00-\x08\x0B\x0C\x0E-\x1F]', '')
    @([regex]::Split($clean.Trim(), '\r?\n\s*\r?\n') |
        ForEach-Object { ([regex]::Replace($_, '\s+', ' ')).Trim() } |
        Where-Object { $_ })
}

function Get-BriefingSsmlProtectedText {
    # Verbatim fields of collected signals that are not confirmed unlabelled. They must never be spoken.
    param([Parameter(Mandatory)][string]$CollectPath)
    if (-not (Test-Path -LiteralPath $CollectPath -PathType Leaf)) { return @() }
    $collect = Get-Content -LiteralPath $CollectPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $texts = New-Object System.Collections.Generic.List[string]
    foreach ($signal in @($collect.signals)) {
        if ($null -eq $signal) { continue }
        if ($signal.sensitivity -ceq "unlabelled" -and $signal.labelled -ne $true) { continue }
        foreach ($field in @("user_words", "request", "deadline_text", "context")) {
            $value = [string]$signal.$field
            if ($value.Trim()) { $texts.Add($value) }
        }
    }
    , $texts.ToArray()
}

function Test-BriefingSsmlCandidate {
    <#
    Deterministic guardrail around model-written SSML. Returns { Valid, Errors } where every error is
    { code, detail } with fixed codes and content-free details, safe to hand back to the model for one retry.
    Without -Transcript only structure is checked (synthesis-time validation).
    #>
    param(
        [Parameter(Mandatory)][AllowEmptyString()][string]$Ssml,
        [string]$Transcript,
        [string]$Voice,
        [string[]]$ProtectedText = @()
    )
    $errors = New-Object System.Collections.Generic.List[object]
    function Add-Error([string]$code, [string]$detail = "") {
        if ($errors.Count -lt 25) { $errors.Add([pscustomobject]@{ code = $code; detail = $detail }) }
    }
    function Get-SafeName([string]$name) { if ($name -cmatch '^[a-z][a-z-]{0,19}\z') { $name } else { "unknown" } }
    function New-Result { [pscustomobject]@{ Valid = ($errors.Count -eq 0); Errors = $errors.ToArray() } }

    $settings = New-Object System.Xml.XmlReaderSettings
    $settings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $document = New-Object System.Xml.XmlDocument
    $document.XmlResolver = $null
    $document.PreserveWhitespace = $true
    $reader = [System.Xml.XmlReader]::Create((New-Object System.IO.StringReader($Ssml)), $settings)
    try { $document.Load($reader) }
    catch {
        $position = ""
        $xmlError = $_.Exception
        while ($null -ne $xmlError -and $xmlError -isnot [System.Xml.XmlException]) { $xmlError = $xmlError.InnerException }
        if ($xmlError) { $position = "line $($xmlError.LineNumber), position $($xmlError.LinePosition)" }
        Add-Error "xml_malformed" $position
        return New-Result
    }
    finally { $reader.Dispose() }

    $root = $document.DocumentElement
    if ($root.LocalName -cne "speak" -or $root.NamespaceURI -cne $script:SsmlNamespace -or
        $root.GetAttribute("version") -cne "1.0" -or $root.GetAttribute("lang", $script:XmlNamespace) -cne "de-DE") {
        Add-Error "root_invalid" "expected speak version 1.0, xml:lang de-DE, SSML namespace"
        return New-Result
    }
    $voices = @($root.ChildNodes | Where-Object { $_.NodeType -eq [System.Xml.XmlNodeType]::Element })
    if ($voices.Count -ne 1 -or $voices[0].LocalName -cne "voice") {
        Add-Error "voice_count" "expected exactly one voice element"
        return New-Result
    }
    $voiceName = $voices[0].GetAttribute("name")
    try { $voiceProfile = Get-BriefingSsmlVoiceProfile $voiceName }
    catch { Add-Error "voice_invalid" "expected de-DE-<Name>Neural"; return New-Result }
    if ($Voice -and $voiceName -cne $Voice) { Add-Error "voice_mismatch" "use the configured voice" }

    $allowedAttributes = @{
        "speak" = @("version", "xml:lang"); "voice" = @("name"); "prosody" = @("rate"); "p" = @()
        "break" = @("time"); "say-as" = @("interpret-as", "format"); "sub" = @("alias")
        "phoneme" = @("alphabet", "ph"); "lang" = @("xml:lang")
    }
    $textTypes = @([System.Xml.XmlNodeType]::Text, [System.Xml.XmlNodeType]::Whitespace, [System.Xml.XmlNodeType]::SignificantWhitespace)
    $markup = '<\s*/?\s*[A-Za-z!?]|&(?:[A-Za-z]+|#\d+|#x[0-9A-Fa-f]+);|\]\]>'
    $link = '(?i)\b(?:https?://|www\.)|[\w.+-]+@[\w-]+(?:\.[\w-]+)+'
    $prosodyCount = 0
    foreach ($node in $document.SelectNodes("//node()")) {
        if ($node.NodeType -in $textTypes) {
            $parentName = $node.ParentNode.LocalName
            if ($node.NodeType -eq [System.Xml.XmlNodeType]::Text -and $parentName -notin @("p") + $script:InlineElements) {
                Add-Error "text_outside_paragraph" (Get-SafeName $parentName)
            }
            if ($node.Value -match $markup) { Add-Error "raw_markup" "text contains markup or entity syntax" }
            if ($node.Value -match $link) { Add-Error "link_present" "speak no URLs or mail addresses" }
            continue
        }
        if ($node.NodeType -ne [System.Xml.XmlNodeType]::Element) { Add-Error "node_not_allowed" ([string]$node.NodeType); continue }
        $name = $node.LocalName
        $safe = Get-SafeName $name
        if ($node.NamespaceURI -cne $script:SsmlNamespace -or $name -cnotin $voiceProfile.Elements) {
            Add-Error "element_not_allowed" $safe
            continue
        }
        foreach ($attribute in $node.Attributes) {
            if ($attribute.Prefix -eq "xmlns" -or $attribute.Name -eq "xmlns") { continue }
            if ($attribute.Name -cnotin $allowedAttributes[$name]) { Add-Error "attribute_not_allowed" "$safe/$(Get-SafeName $attribute.LocalName)" }
            elseif ($attribute.Value -match $markup) { Add-Error "raw_markup" "$safe attribute" }
            elseif ($attribute.Value -match $link) { Add-Error "link_present" "$safe attribute" }
        }
        $parent = $node.ParentNode.LocalName
        $childElements = @($node.ChildNodes | Where-Object { $_.NodeType -eq [System.Xml.XmlNodeType]::Element })
        switch ($name) {
            "voice" { if ($parent -cne "speak") { Add-Error "structure_invalid" "voice must be inside speak" } }
            "prosody" {
                $prosodyCount++
                if ($parent -cne "voice") { Add-Error "structure_invalid" "prosody must be inside voice" }
                if (-not (Test-BriefingSsmlRate $node.GetAttribute("rate"))) { Add-Error "prosody_rate_invalid" "x-slow, slow, medium, fast or -30% to +30%" }
            }
            "p" { if ($parent -cne "prosody") { Add-Error "structure_invalid" "p must be inside prosody" } }
            "break" {
                if ($parent -cne "prosody" -or $node.HasChildNodes) { Add-Error "structure_invalid" "break must be an empty child of prosody" }
                if ($node.GetAttribute("time") -cnotmatch '^(\d{1,4})ms\z' -or [int]$Matches[1] -gt 3000) { Add-Error "break_invalid" "use 1ms to 3000ms" }
            }
            "say-as" {
                $as = $node.GetAttribute("interpret-as")
                if (-not $script:SayAsFormats.ContainsKey($as)) { Add-Error "say_as_invalid" "unsupported interpret-as" }
                else {
                    $formats = $script:SayAsFormats[$as]
                    if (($formats.Count -eq 0 -and $node.HasAttribute("format")) -or
                        ($formats.Count -gt 0 -and $node.GetAttribute("format") -cnotin $formats)) {
                        Add-Error "say_as_invalid" "unsupported format for $as"
                    }
                }
            }
            "sub" {
                $alias = $node.GetAttribute("alias")
                if ($alias -notmatch '^[^\x00-\x1F]{1,120}\z' -or -not $alias.Trim()) { Add-Error "sub_alias_invalid" "alias of 1 to 120 characters required" }
            }
            "phoneme" {
                if ($node.GetAttribute("alphabet") -cne "ipa" -or $node.GetAttribute("ph") -notmatch '^[^\s<>&"]{1,80}\z') { Add-Error "phoneme_invalid" "alphabet ipa and ph required" }
            }
            "lang" {
                $lang = $node.GetAttribute("lang", $script:XmlNamespace)
                if ($lang -cnotmatch '^[a-z]{2}-[A-Z]{2}\z' -or $lang -ceq "de-DE") { Add-Error "lang_invalid" "use a non-German xx-XX locale" }
            }
        }
        if ($name -cin $script:InlineElements -and ($parent -cne "p" -or $childElements.Count -gt 0 -or -not $node.InnerText.Trim())) {
            Add-Error "structure_invalid" "$safe must be a non-empty, non-nested child of p"
        }
    }
    if ($prosodyCount -ne 1) { Add-Error "structure_invalid" "expected exactly one prosody element" }

    $ns = New-Object System.Xml.XmlNamespaceManager($document.NameTable)
    $ns.AddNamespace("s", $script:SsmlNamespace)
    $paragraphNodes = @($document.SelectNodes("//s:p", $ns))
    if ($paragraphNodes.Count -eq 0) { Add-Error "structure_invalid" "at least one p is required" }

    if ($PSBoundParameters.ContainsKey("Transcript")) {
        $expected = @(Get-BriefingSsmlParagraphs $Transcript)
        if ($expected.Count -eq 0) { Add-Error "transcript_empty" "" }
        foreach ($paragraph in $expected) {
            if ($paragraph -match $markup) { Add-Error "raw_markup" "transcript contains markup or entity syntax"; break }
        }
        $actual = @($paragraphNodes | ForEach-Object { ([regex]::Replace($_.InnerText, '\s+', ' ')).Trim() })
        if ($expected.Count -ne $actual.Count) {
            Add-Error "transcript_mismatch" "expected $($expected.Count) paragraph(s), found $($actual.Count)"
        }
        else {
            for ($i = 0; $i -lt $expected.Count; $i++) {
                if ($expected[$i] -cne $actual[$i]) {
                    $limit = [Math]::Min($expected[$i].Length, $actual[$i].Length)
                    $offset = 0
                    while ($offset -lt $limit -and $expected[$i][$offset] -ceq $actual[$i][$offset]) { $offset++ }
                    Add-Error "transcript_mismatch" "paragraph $($i + 1), character $($offset + 1)"
                }
            }
        }
    }

    if (@($ProtectedText).Count -gt 0) {
        # Compare what is actually spoken: sub aliases replace their written text.
        $spoken = New-Object System.Collections.Generic.List[string]
        foreach ($p in $paragraphNodes) {
            foreach ($child in $p.ChildNodes) {
                if ($child.NodeType -eq [System.Xml.XmlNodeType]::Element -and $child.LocalName -ceq "sub") { $spoken.Add($child.GetAttribute("alias")) }
                else { $spoken.Add($child.InnerText) }
            }
        }
        $spokenText = " " + ((Get-BriefingSsmlTokens ($spoken -join " ")) -join " ") + " "
        $hits = 0
        foreach ($text in $ProtectedText) {
            $tokens = Get-BriefingSsmlTokens $text
            if ($tokens.Count -lt 3) { continue }
            $size = [Math]::Min(5, $tokens.Count)
            for ($i = 0; $i -le $tokens.Count - $size; $i++) {
                if ($spokenText.Contains(" " + ($tokens[$i..($i + $size - 1)] -join " ") + " ")) { $hits++; break }
            }
        }
        if ($hits -gt 0) { Add-Error "protected_content" "$hits labelled or unknown-sensitivity source passage(s) are spoken" }
    }
    New-Result
}

function Test-BriefingSsml {
    # Throwing structural check used before any Speech request; returns the voice profile.
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Ssml)
    $result = Test-BriefingSsmlCandidate -Ssml $Ssml
    if (-not $result.Valid) {
        throw ("SSML failed validation: " + ((@($result.Errors | ForEach-Object { $_.code }) | Select-Object -Unique) -join ", ") + ".")
    }
    $document = New-Object System.Xml.XmlDocument
    $document.LoadXml($Ssml)
    Get-BriefingSsmlVoiceProfile $document.DocumentElement.FirstChild.GetAttribute("name")
}
