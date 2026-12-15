#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$DataPath,
    [Parameter(Mandatory)][string]$RunId
)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "publication-paths.ps1")
Assert-BriefingRunId $RunId
$layout = Get-BriefingPublicationLayout $DataPath
$briefings = $layout.Root
$publication = Join-Path $briefings $RunId
# Check both before creating either; never follow a redirected ancestor.
$null = Assert-BriefingLocalPath $publication
foreach ($directory in @($briefings, $publication)) {
    $null = Assert-BriefingLocalPath $directory
    if (-not (Test-Path -LiteralPath $directory -PathType Container)) {
        # DATA was checked separately; only the selected publication tree is created.
        New-Item -ItemType Directory -Path $directory -ErrorAction Stop | Out-Null
    }
    $null = Assert-BriefingLocalPath $directory
}
$publication
