#requires -Version 5.1
# Local path checks shared by report preparation and podcast publication.
$script:briefingCloudTagHelper = Join-Path $PSScriptRoot "cloud_placeholder.py"

function Assert-BriefingLocalPath([string]$Path) {
    # Reject network/device namespaces and drive-relative forms lexically,
    # before any filesystem inspection can contact a remote host.
    if ($Path -match '^[\\/]{2}' -or $Path -match '^[\\/]\?\?[\\/]' -or
        $Path -match '^[A-Za-z]:(?:$|[^\\/])' -or
        -not [IO.Path]::IsPathRooted($Path) -or
        ([IO.Path]::DirectorySeparatorChar -eq '\' -and [IO.Path]::GetPathRoot($Path) -eq '\') -or
        $Path -match '(^|[\\/])\.\.?([\\/]|$)') {
        throw "Expected an absolute local path without traversal."
    }
    $full = [IO.Path]::GetFullPath($Path)
    $ancestor = $full
    while ($ancestor) {
        $errors = @()
        $item = Get-Item -LiteralPath $ancestor -Force -ErrorAction SilentlyContinue -ErrorVariable errors
        foreach ($errorRecord in $errors) {
            if ($errorRecord.CategoryInfo.Category -ne "ObjectNotFound") {
                throw "Cannot inspect publication path."
            }
        }
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            # OneDrive Cloud Files placeholders are reparse points, not redirects.
            # Inspect metadata only; unknown tags and unreadable paths fail closed.
            if ([IO.Path]::DirectorySeparatorChar -ne '\' -or $item.LinkType) {
                throw "Redirected publication paths are not allowed."
            }
            & python -B $script:briefingCloudTagHelper $ancestor
            if ($LASTEXITCODE -ne 0) { throw "Unsupported or redirected publication path." }
        }
        $parent = [IO.Directory]::GetParent($ancestor)
        $ancestor = if ($parent) { $parent.FullName } else { $null }
    }
    return $full
}

function Assert-BriefingRunId([string]$RunId) {
    if ($RunId -cnotmatch '^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:-[0-9]{6})?$') {
        throw "Invalid current run id."
    }
    $format = if ($RunId.Length -eq 10) { "yyyy-MM-dd" } else { "yyyy-MM-dd-HHmmss" }
    $parsed = [datetime]::MinValue
    if (-not [datetime]::TryParseExact($RunId, $format,
            [Globalization.CultureInfo]::InvariantCulture,
            [Globalization.DateTimeStyles]::None, [ref]$parsed)) {
        throw "Invalid current run id."
    }
}

function Get-BriefingPublicationLayout([string]$DataPath) {
    $data = Assert-BriefingLocalPath $DataPath
    if (-not (Test-Path -LiteralPath $data -PathType Container)) {
        throw "Configured DATA must already exist."
    }
    $configPath = Assert-BriefingLocalPath (Join-Path $data "config.json")
    $config = if (Test-Path -LiteralPath $configPath) {
        $text = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8
        if ([string]::IsNullOrWhiteSpace($text) -or -not $text.TrimStart().StartsWith("{")) {
            throw "Publication config must be a JSON object."
        }
        $text | ConvertFrom-Json
    } else { $null }
    $explicit = $null -ne $config -and $null -ne $config.PSObject.Properties["local_output_folder"]
    if ($explicit) {
        if ($config.local_output_folder -isnot [string] -or [string]::IsNullOrWhiteSpace($config.local_output_folder)) {
            throw "local_output_folder must be an absolute local path."
        }
        $root = Assert-BriefingLocalPath $config.local_output_folder
    } else {
        $root = Assert-BriefingLocalPath (Join-Path $data "Briefings")
    }
    [pscustomobject]@{ Root = $root; Explicit = $explicit }
}
