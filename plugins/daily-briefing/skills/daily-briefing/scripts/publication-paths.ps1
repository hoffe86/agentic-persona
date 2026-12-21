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

function Assert-BriefingDataPath([string]$Path) {
    $data = Assert-BriefingLocalPath $Path
    $plugin = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "../../..")).TrimEnd('\', '/')
    $inside = $plugin + [IO.Path]::DirectorySeparatorChar
    if ($data.TrimEnd('\', '/') -eq $plugin -or $data.StartsWith($inside, [StringComparison]::OrdinalIgnoreCase)) {
        throw "DATA must live outside the plugin."
    }
    # A linked worktree has a .git file, not a directory. DATA itself need not exist yet.
    for ($dir = [IO.DirectoryInfo]::new($data); $dir; $dir = $dir.Parent) {
        if (Test-Path -LiteralPath $dir.FullName -PathType Leaf -ErrorAction Stop) {
            throw "DATA and its parents must be folders."
        }
        if (Test-Path -LiteralPath (Join-Path $dir.FullName ".git") -ErrorAction Stop) {
            throw "DATA must live outside Git repositories."
        }
    }
    return $data
}

# Keep selection in sync with the config canvas's dataFolder.
function Resolve-BriefingDataPath([switch]$RequireConfig) {
    if ([IO.Path]::DirectorySeparatorChar -eq '\') {
        $base = $env:LOCALAPPDATA
        if ([string]::IsNullOrWhiteSpace($base)) { throw "LOCALAPPDATA is not set." }
        if ($base -notmatch '^[A-Za-z]:[\\/]' -or $base -match '\s$') {
            throw "LOCALAPPDATA must be an absolute local path without surrounding whitespace."
        }
        $candidate = [IO.Path]::Combine($base, "Daily Briefing")
    } elseif ((Get-Variable IsMacOS -ValueOnly -ErrorAction SilentlyContinue) -eq $true) {
        if (-not $HOME) { throw "The home directory is unavailable." }
        $candidate = [IO.Path]::Combine($HOME, "Library/Application Support/Daily Briefing")
    } else {
        throw "This platform has no standard DATA folder."
    }
    $data = Assert-BriefingDataPath $candidate
    $configPath = Assert-BriefingLocalPath (Join-Path $data "config.json")
    if (Test-Path -LiteralPath $configPath -PathType Container) { throw "config.json must be a file." }
    if ($RequireConfig -and -not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
        throw "DATA is not set up. Open the Daily Briefing config canvas and save the configuration."
    }
    return $data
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
    $data = Assert-BriefingDataPath $DataPath
    if (-not (Test-Path -LiteralPath $data -PathType Container)) {
        throw "Configured DATA must already exist."
    }
    $configPath = Assert-BriefingLocalPath (Join-Path $data "config.json")
    if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
        throw "config.json is missing; set local_output_folder in the config canvas."
    }
    $text = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8
    if ([string]::IsNullOrWhiteSpace($text) -or -not $text.TrimStart().StartsWith("{")) {
        throw "Publication config must be a JSON object."
    }
    $config = $text | ConvertFrom-Json
    # DATA holds only config, lock, state and temporary run files; reports never go there.
    if ($null -eq $config.PSObject.Properties["local_output_folder"]) {
        throw "local_output_folder is not set; reports and podcasts are never written to DATA."
    }
    if ($config.local_output_folder -isnot [string] -or [string]::IsNullOrWhiteSpace($config.local_output_folder)) {
        throw "local_output_folder must be an absolute local path."
    }
    $root = Assert-BriefingLocalPath $config.local_output_folder
    $comparison = if ([IO.Path]::DirectorySeparatorChar -eq '\') { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
    $dataRoot = $data.TrimEnd('\', '/')
    $outputRoot = $root.TrimEnd('\', '/')
    if ([string]::Equals($outputRoot, $dataRoot, $comparison) -or
        $outputRoot.StartsWith($dataRoot + [IO.Path]::DirectorySeparatorChar, $comparison)) {
        throw "local_output_folder must be outside DATA."
    }
    [pscustomobject]@{ Root = $root }
}
