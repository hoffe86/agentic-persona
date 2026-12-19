#requires -Version 5.1
# Prints the resolved DATA folder for skills and agents; never creates it.
[CmdletBinding()]
param([switch]$RequireConfig)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "publication-paths.ps1")
Resolve-BriefingDataPath -RequireConfig:$RequireConfig
