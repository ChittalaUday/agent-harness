# Installs harness for the current user on Windows:
#   irm https://raw.githubusercontent.com/ChittalaUday/agent-harness/main/install.ps1 | iex
# No Node.js needed: it downloads a bundle that includes its own Node.js (falls back to git + Node if there is none).
# Re-running it updates an existing install. harness also updates itself each time it starts.
$ErrorActionPreference = 'Stop'

$Repo = if ($env:HARNESS_REPO) { $env:HARNESS_REPO } else { 'https://github.com/ChittalaUday/agent-harness.git' }
$HomeDir = if ($env:HARNESS_HOME) { $env:HARNESS_HOME } else { Join-Path $HOME '.harness' }
$App = Join-Path $HomeDir 'app'
$Bin = Join-Path $HomeDir 'bin'

function Say($text) { Write-Host "◆ $text" -ForegroundColor Magenta }
function Die($text) { Write-Host "✗ $text" -ForegroundColor Red; exit 1 }

# Preferred: a prebuilt bundle with its own Node.js, so Node and npm are not needed ($env:HARNESS_FROM_SOURCE = 1 skips it).
$Base = if ($env:HARNESS_RELEASE_BASE) { $env:HARNESS_RELEASE_BASE } else { 'https://github.com/ChittalaUday/agent-harness/releases/latest/download' }
$Name = 'harness-win-x64.zip'
function Install-Bundle {
  if ($env:HARNESS_FROM_SOURCE -eq '1') { return $false }
  try {
    $Tmp = Join-Path ([IO.Path]::GetTempPath()) ("harness-" + [Guid]::NewGuid())
    New-Item -ItemType Directory -Force -Path $Tmp | Out-Null
    Say 'downloading harness (windows, includes Node.js)'
    Invoke-WebRequest "$Base/$Name" -OutFile (Join-Path $Tmp $Name) -UseBasicParsing
    Invoke-WebRequest "$Base/SHA256SUMS" -OutFile (Join-Path $Tmp 'SHA256SUMS') -UseBasicParsing
    $Want = ((Get-Content (Join-Path $Tmp 'SHA256SUMS')) | Where-Object { $_ -match "  $([regex]::Escape($Name))$" }) -split '\s+' | Select-Object -First 1
    $Got = (Get-FileHash (Join-Path $Tmp $Name) -Algorithm SHA256).Hash.ToLower()
    if ($Want -ne $Got) { Say 'checksum mismatch, not installing the bundle'; return $false }
    Expand-Archive -Path (Join-Path $Tmp $Name) -DestinationPath $Tmp -Force
    New-Item -ItemType Directory -Force -Path $HomeDir | Out-Null
    if (Test-Path "$App.old") { Remove-Item -Recurse -Force "$App.old" }
    if (Test-Path $App) { Move-Item $App "$App.old" }
    Move-Item (Join-Path $Tmp 'harness') $App
    Remove-Item -Recurse -Force $Tmp, "$App.old" -ErrorAction SilentlyContinue
    return $true
  } catch { return $false }
}

# harness runs commands through bash: Git for Windows provides it.
$GitCmd = Get-Command git -ErrorAction SilentlyContinue
if (-not $GitCmd) {
  $Yes = $env:HARNESS_GIT
  if (-not $Yes) { $Yes = Read-Host '◆ Git for Windows (it provides the bash harness needs) is not installed. Install it with winget now? [y/N]' }
  if ($Yes -match '^(1|y)' -and (Get-Command winget -ErrorAction SilentlyContinue)) {
    winget install --id Git.Git -e --source winget --accept-package-agreements --accept-source-agreements
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    $GitCmd = Get-Command git -ErrorAction SilentlyContinue
  }
}
$Bash = ''
if ($GitCmd) {
  $GitRoot = (Resolve-Path (Join-Path (git --exec-path) '..\..\..')).Path
  $Bash = Join-Path $GitRoot 'bin\bash.exe'
}
if (-not ($Bash -and (Test-Path $Bash))) { Say 'Git Bash not found: harness will start, but its bash tool will not work until Git for Windows is installed (https://git-scm.com/download/win).'; $Bash = '' }

$Bundled = Install-Bundle
if ($Bundled) {
  $env:Path = "$App\node;$env:Path" # npx for the browser/mobile tool servers comes from the bundled Node
} else {
  Say 'no prebuilt bundle available: installing from source (needs git and Node.js)'
  if (-not $GitCmd) { Die 'Git for Windows is required: https://git-scm.com/download/win' }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Die 'Node.js 22.18 or newer is required: https://nodejs.org' }
  node -e 'const [a,b]=process.versions.node.split(\".\").map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)'
  if ($LASTEXITCODE -ne 0) { Die "Node.js $(node -v) is too old; harness needs 22.18 or newer." }
  if (Test-Path (Join-Path $App '.git')) {
    Say "updating $App"
    git -C $App pull --ff-only --quiet
  } else {
    Say "downloading harness into $App"
    New-Item -ItemType Directory -Force -Path $HomeDir | Out-Null
    if (Test-Path $App) { Move-Item $App "$App.old-$PID" }
    git clone --quiet --depth 1 $Repo $App
  }
  if ($LASTEXITCODE -ne 0) { Die 'git failed; check your network and try again.' }
  Say 'installing packages'
  Push-Location $App
  npx --yes pnpm@9.15.9 install --frozen-lockfile --prod --silent
  Pop-Location
  if ($LASTEXITCODE -ne 0) { Die 'package install failed; try again.' }
}

New-Item -ItemType Directory -Force -Path $Bin | Out-Null
$BashLine = if ($Bash) { "set `"HARNESS_BASH=$Bash`"" } else { 'rem no Git Bash found' }
if ($Bundled) {
@"
@echo off
set "PATH=$App\node;%PATH%"
$BashLine
"$App\node\node.exe" --disable-warning=ExperimentalWarning "$App\src\main.mjs" %*
"@ | Set-Content -Encoding ASCII (Join-Path $Bin 'harness.cmd')
} else {
@"
@echo off
$BashLine
node --disable-warning=ExperimentalWarning "$App\src\main.ts" %*
"@ | Set-Content -Encoding ASCII (Join-Path $Bin 'harness.cmd')
}

$UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not (($UserPath -split ';') -contains $Bin)) {
  [Environment]::SetEnvironmentVariable('Path', "$Bin;$UserPath", 'User')
  $env:Path = "$Bin;$env:Path"
  Say "added $Bin to your PATH (new terminals pick it up automatically)"
}

# Visible browser (the headful group) drives Google Chrome. Without Chrome, use Playwright's own Chromium instead.
$Chrome = @($env:PROGRAMFILES, ${env:PROGRAMFILES(X86)}, $env:LOCALAPPDATA) | Where-Object { $_ -and (Test-Path (Join-Path $_ 'Google\Chrome\Application\chrome.exe')) }
if (-not $Chrome) {
  Say 'Google Chrome not found: installing Chromium for the visible browser (about 150 MB)'
  npx --yes -p @playwright/mcp@latest playwright install chromium *> $null
  if ($LASTEXITCODE -eq 0) {
    $EnvFile = Join-Path $HomeDir '.env'
    if (-not ((Test-Path $EnvFile) -and (Select-String -Path $EnvFile -Pattern '^HARNESS_HEADFUL_BROWSER=' -Quiet))) { Add-Content -Path $EnvFile -Value "HARNESS_HEADFUL_BROWSER='chromium'" }
  } else { Say 'could not install Chromium; the visible browser needs Google Chrome (https://google.com/chrome)' }
}

# Desktop control (the computer group) needs cua-driver (https://cua.ai). Installed only if you agree
# ($env:HARNESS_DESKTOP = 1 agrees, 0 skips). Its installer is told NOT to connect Claude Code, Codex or Cursor.
if (-not (Get-Command cua-driver -ErrorAction SilentlyContinue)) {
  $Yes = $env:HARNESS_DESKTOP
  if (-not $Yes) { $Yes = Read-Host '◆ Install cua-driver so harness can control desktop apps? (https://cua.ai) [y/N]' }
  if ($Yes -match '^(1|y)') {
    $env:CUA_DRIVER_NO_CONNECT = '1'; $env:CUA_DRIVER_NO_TEST = '1'
    try { Invoke-RestMethod https://cua.ai/driver/install.ps1 | Invoke-Expression; Say 'check it with: harness doctor' }
    catch { Say 'cua-driver install failed; desktop control is skipped (harness doctor shows the steps)' }
  } else { Say 'skipped desktop control; to add it later run: harness doctor' }
}

Say 'done. Open a project folder in a terminal and run:  harness     (a tool not working? harness doctor)'
