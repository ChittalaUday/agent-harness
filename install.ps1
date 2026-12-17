# Installs harness for the current user on Windows:
#   irm https://raw.githubusercontent.com/ChittalaUday/agent-harness/main/install.ps1 | iex
# Re-running it updates an existing install. harness also updates itself each time it starts.
$ErrorActionPreference = 'Stop'

$Repo = if ($env:HARNESS_REPO) { $env:HARNESS_REPO } else { 'https://github.com/ChittalaUday/agent-harness.git' }
$HomeDir = if ($env:HARNESS_HOME) { $env:HARNESS_HOME } else { Join-Path $HOME '.harness' }
$App = Join-Path $HomeDir 'app'
$Bin = Join-Path $HomeDir 'bin'

function Say($text) { Write-Host "◆ $text" -ForegroundColor Magenta }
function Die($text) { Write-Host "✗ $text" -ForegroundColor Red; exit 1 }

if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Die 'Git for Windows is required: https://git-scm.com/download/win (it also provides the bash that harness uses).' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Die 'Node.js 22.18 or newer is required: https://nodejs.org' }
node -e 'const [a,b]=process.versions.node.split(\".\").map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)'
if ($LASTEXITCODE -ne 0) { Die "Node.js $(node -v) is too old; harness needs 22.18 or newer." }

$GitRoot = (Resolve-Path (Join-Path (git --exec-path) '..\..\..')).Path
$Bash = Join-Path $GitRoot 'bin\bash.exe'
if (-not (Test-Path $Bash)) { Die "Could not find Git Bash at $Bash. Reinstall Git for Windows." }

if (Test-Path (Join-Path $App '.git')) {
  Say "updating $App"
  git -C $App pull --ff-only --quiet
} else {
  Say "downloading harness into $App"
  New-Item -ItemType Directory -Force -Path $HomeDir | Out-Null
  git clone --quiet --depth 1 $Repo $App
}
if ($LASTEXITCODE -ne 0) { Die 'git failed; check your network and try again.' }

Say 'installing packages'
Push-Location $App
npx --yes pnpm@9.15.9 install --frozen-lockfile --prod --silent
Pop-Location
if ($LASTEXITCODE -ne 0) { Die 'package install failed; try again.' }

New-Item -ItemType Directory -Force -Path $Bin | Out-Null
@"
@echo off
set "HARNESS_BASH=$Bash"
node --disable-warning=ExperimentalWarning "$App\src\main.ts" %*
"@ | Set-Content -Encoding ASCII (Join-Path $Bin 'harness.cmd')

$UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not (($UserPath -split ';') -contains $Bin)) {
  [Environment]::SetEnvironmentVariable('Path', "$Bin;$UserPath", 'User')
  $env:Path = "$Bin;$env:Path"
  Say "added $Bin to your PATH (new terminals pick it up automatically)"
}

Say 'done. Open a project folder in a terminal and run:  harness'
