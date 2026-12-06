<#
.SYNOPSIS
  Safe Windows PowerShell installer for AI PR Delivery Workflow CLI, AI Skill & Global Trigger Rules.
.USAGE
  .\install.ps1
  .\install.ps1 -Check
  .\install.ps1 -Uninstall
#>

[CmdletBinding()]
param(
  [switch]$Check,
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"

$RepoDir = (Resolve-Path $PSScriptRoot).Path
$SkillSrc = Join-Path $RepoDir "skills\pr-delivery"
$RuleSrc = Join-Path $RepoDir "rules\global-triggers.md"
$BinSrc = Join-Path $RepoDir "bin\pr-delivery.mjs"
$HomeRoot = if ($env:PR_DELIVERY_HOME) { $env:PR_DELIVERY_HOME } else { $env:USERPROFILE }
$LocalBinDir = Join-Path $HomeRoot ".local\bin"
$CliShim = Join-Path $LocalBinDir "pr-delivery.cmd"

$SkillTargets = @(
  @{ Path = (Join-Path $HomeRoot ".gemini\config\skills\pr-delivery"); Label = "Antigravity CLI" },
  @{ Path = (Join-Path $HomeRoot ".claude\skills\pr-delivery"); Label = "Claude Code" }
)

$RuleTargets = @(
  @{ Path = (Join-Path $HomeRoot ".gemini\config\rules\pr-delivery-triggers.md"); Label = "Antigravity Global Rule" },
  @{ Path = (Join-Path $HomeRoot ".claude\rules\pr-delivery-triggers.md"); Label = "Claude Code Global Rule" }
)

if (-not (Test-Path (Join-Path $SkillSrc "SKILL.md"))) {
  Write-Error "Missing $SkillSrc\SKILL.md"
  exit 1
}

function Remove-LinkSafely([string]$TargetPath) {
  $item = Get-Item $TargetPath -Force
  if ($item.LinkType) {
    # Never use Remove-Item -Recurse on a Directory Junction in Windows PowerShell 5.1
    # because it can traverse and delete target repository files.
    if ($item.PSIsContainer) {
      [System.IO.Directory]::Delete($TargetPath, $false)
    } else {
      [System.IO.File]::Delete($TargetPath)
    }
  } else {
    Remove-Item $TargetPath -Force -Recurse
  }
}

function Backup-IfRealPath([string]$TargetPath, [string]$Timestamp) {
  if (-not (Test-Path $TargetPath)) { return }
  $item = Get-Item $TargetPath -Force
  if ($item.LinkType) {
    Remove-LinkSafely $TargetPath
  } else {
    $backup = "$TargetPath.bak.$Timestamp"
    Move-Item $TargetPath $backup
    Write-Host "[BACKUP] Preserved existing path at $TargetPath -> $backup"
  }
}

function New-SafeLink([string]$LinkPath, [string]$TargetPath, [switch]$IsDir) {
  $parent = Split-Path -Parent $LinkPath
  New-Item -ItemType Directory -Path $parent -Force | Out-Null
  try {
    if ($IsDir) {
      New-Item -ItemType Junction -Path $LinkPath -Target $TargetPath | Out-Null
    } else {
      New-Item -ItemType SymbolicLink -Path $LinkPath -Target $TargetPath | Out-Null
    }
  } catch {
    if ($IsDir) {
      Copy-Item -Path $TargetPath -Destination $LinkPath -Recurse -Force
      Write-Host "[WARN] Junction unavailable; copied $TargetPath -> $LinkPath"
    } else {
      try {
        New-Item -ItemType HardLink -Path $LinkPath -Target $TargetPath | Out-Null
      } catch {
        Copy-Item -Path $TargetPath -Destination $LinkPath -Force
        Write-Host "[WARN] Symlink/HardLink unavailable without Developer Mode; copied $TargetPath -> $LinkPath"
      }
    }
  }
}

function Do-Install {
  $ts = Get-Date -Format "yyyyMMddHHmmss"
  foreach ($entry in $SkillTargets) {
    Backup-IfRealPath $entry.Path $ts
    New-SafeLink -LinkPath $entry.Path -TargetPath $SkillSrc -IsDir
    Write-Host "[OK] Installed pr-delivery skill for $($entry.Label) -> $($entry.Path)"
  }
  if (Test-Path $RuleSrc) {
    foreach ($entry in $RuleTargets) {
      Backup-IfRealPath $entry.Path $ts
      New-SafeLink -LinkPath $entry.Path -TargetPath $RuleSrc
      Write-Host "[OK] Installed shorthand trigger rule for $($entry.Label) -> $($entry.Path)"
    }
  }
  New-Item -ItemType Directory -Path $LocalBinDir -Force | Out-Null
  if (Test-Path $CliShim) {
    $existingShim = Get-Content -Path $CliShim -Raw -ErrorAction SilentlyContinue
    if (-not ($existingShim -and $existingShim.Contains($BinSrc))) {
      $shimBackup = "$CliShim.bak.$ts"
      Move-Item $CliShim $shimBackup
      Write-Host "[BACKUP] Preserved existing CLI shim at $CliShim -> $shimBackup"
    }
  }
  $shimContent = "@echo off`r`nnode `"$BinSrc`" %*`r`n"
  Set-Content -Path $CliShim -Value $shimContent -Encoding ASCII
  Write-Host "[OK] Created Windows CLI shim -> $CliShim"
  if (($env:PATH -split ";") -notcontains $LocalBinDir) {
    Write-Host "[INFO] Add '$LocalBinDir' to your User PATH to run 'pr-delivery' from any terminal."
  }
  Write-Host ""
  Write-Host "Done! Next: yarn install && yarn setup:video && yarn console"
}

function Do-Check {
  $failed = $false
  foreach ($entry in $SkillTargets) {
    if (Test-Path (Join-Path $entry.Path "SKILL.md")) {
      Write-Host "[OK] $($entry.Label): $($entry.Path)"
    } else {
      Write-Host "[FAIL] $($entry.Label): missing $($entry.Path)"
      $failed = $true
    }
  }
  foreach ($entry in $RuleTargets) {
    if (Test-Path $entry.Path) {
      Write-Host "[OK] $($entry.Label): $($entry.Path)"
    } else {
      Write-Host "[FAIL] $($entry.Label): missing $($entry.Path)"
      $failed = $true
    }
  }
  if (Test-Path $CliShim) {
    Write-Host "[OK] Windows CLI shim: $CliShim"
  } else {
    Write-Host "[FAIL] Missing CLI shim: $CliShim"
    $failed = $true
  }
  foreach ($bin in @("git", "gh", "node", "yarn")) {
    $cmd = Get-Command $bin -ErrorAction SilentlyContinue
    if ($cmd) {
      Write-Host "[OK] ${bin}: $($cmd.Source)"
    } else {
      Write-Host "[FAIL] Missing binary: $bin"
      $failed = $true
    }
  }
  $distCli = Join-Path $RepoDir "dist\src\cli.js"
  if (Test-Path $distCli) {
    Write-Host "[OK] Compiled CLI: $distCli"
  } else {
    Write-Host "[FAIL] Compiled CLI missing ($distCli). Run 'yarn install && yarn build'."
    $failed = $true
  }
  if ($failed) { exit 1 }
}

function Do-Uninstall {
  foreach ($entry in ($SkillTargets + $RuleTargets)) {
    if (-not (Test-Path $entry.Path)) { continue }
    $item = Get-Item $entry.Path -Force
    if ($item.LinkType) {
      $targets = @($item.Target)
      $pointsHere = $targets | Where-Object { $_ -and ($_ -like "$RepoDir*") }
      if ($pointsHere) {
        Remove-LinkSafely $entry.Path
        Write-Host "[OK] Removed link for $($entry.Label): $($entry.Path)"
      } else {
        Write-Host "[SKIP] $($entry.Path) does not point to this repo; leaving untouched."
      }
    } else {
      Write-Host "[SKIP] $($entry.Path) is not a managed link; leaving untouched."
    }
  }
  if (Test-Path $CliShim) {
    $shimRaw = Get-Content -Path $CliShim -Raw -ErrorAction SilentlyContinue
    if ($shimRaw -and $shimRaw.Contains($BinSrc)) {
      Remove-Item $CliShim -Force
      Write-Host "[OK] Removed Windows CLI shim: $CliShim"
    } else {
      Write-Host "[SKIP] $CliShim does not reference this repo; leaving untouched."
    }
  }
}

if ($Uninstall) {
  Do-Uninstall
} elseif ($Check) {
  Do-Check
} else {
  Do-Install
}
