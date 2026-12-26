# Compatibility entry point. Pi's desktop helper uses the same WASAPI implementation directly.
param([Parameter(Mandatory)][double]$Seconds, [Parameter(Mandatory)][string]$Path)
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot '..\native\desktop-host\Audio.cs')
[PiLoopback]::Record($Seconds, $Path)
