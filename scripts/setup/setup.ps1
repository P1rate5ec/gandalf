<#
.SYNOPSIS
  Gandalf: one-time setup of the local test drive on Windows (PowerShell 5.1 or 7).

.DESCRIPTION
  powershell -ExecutionPolicy Bypass -File scripts\setup\setup.ps1 [-Yes] [-NoVoice]
  (or double-click "scripts\setup\Gandalf Setup.cmd")

  The same steps as scripts/setup/setup.sh, skipping whatever is already done:
    1. Node.js 26: yours if it is 26 or newer; otherwise, after asking, the official zip from
       nodejs.org into var\node (SHA-256 checked). Nothing is installed system-wide.
    2. pnpm 10.33.4 through corepack (corepack itself into var\tools when Node has none), shims in
       var\bin, then `pnpm install --frozen-lockfile`.
    3. PostgreSQL 15 or later: found on PATH, by pg_config or under Program Files\PostgreSQL (the
       EDB installer, which winget uses). When none is found it offers
       `winget install --id PostgreSQL.PostgreSQL.17 -e --interactive`; the installer's own
       window asks YOU for its service password. This script never chooses or types one.
    4. The throwaway test cluster var\pg17: initdb --auth=trust, 127.0.0.1 port 54329 only, no
       password. Then the test drive's database and its migrations; the server is stopped again.
    5. Voice: Windows runs in text mode (local voice needs an Apple Silicon Mac).
    6. `pnpm testdrive --check`, then the two steps that are yours: `pnpm admin:set-login` and
       `pnpm testdrive --no-voice`.

  STATE: written on Linux and parse-checked with PowerShell 7 there. It has NOT been run on a
  Windows computer, and neither has `pnpm testdrive` (docs/runbooks/setup.md).
#>
[CmdletBinding()]
param(
	[switch]$Yes,
	[switch]$NoVoice
)
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Started = Get-Date
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $Root

$NodeMajor = 26
$PnpmVersion = '10.33.4'
$CorepackVersion = '0.36.0'
# Forward slashes: Windows takes them, and node and PostgreSQL get the same path everywhere.
$PgData = 'var/pg17'
$PgPort = '54329'
$Database = 'gandalf_testdrive'
# Only Windows tools end in .exe; without it the script can be smoke-run by pwsh elsewhere.
$Exe = if ($env:OS -eq 'Windows_NT') { '.exe' } else { '' }

function Say([string]$Text) { Write-Host ''; Write-Host "==> $Text" }
function Note([string]$Text) { Write-Host "    $Text" }
function Die([string]$Text) { Write-Host ''; Write-Host "setup: $Text" -ForegroundColor Red; exit 1 }
function Ask([string]$Question, [bool]$Default) {
	if ($Yes) { Note "$Question -> yes (-Yes)"; return $true }
	if (-not [Environment]::UserInteractive -or [Console]::IsInputRedirected) {
		Note "$Question -> $(if ($Default) { 'yes' } else { 'no' }) (no console to ask in)"
		return $Default
	}
	$hint = if ($Default) { '[Y/n]' } else { '[y/N]' }
	$reply = Read-Host "    $Question $hint"
	if ([string]::IsNullOrWhiteSpace($reply)) { return $Default }
	return $reply -match '^[Yy]'
}
function Have([string]$Name) { return $null -ne (Get-Command $Name -ErrorAction SilentlyContinue) }
function Prepend-Path([string]$Folder) { $env:Path = "$Folder;$env:Path" }
function Node-Major([string]$Exe) {
	try { return [int](& $Exe -p "process.versions.node.split('.')[0]") } catch { return 0 }
}
# Runs a native command, sends its output to the screen indented, and returns its exit code.
function Run-Indented([string]$Exe, [string[]]$Arguments) {
	& $Exe @Arguments 2>&1 | ForEach-Object { Note "$_" }
	return $LASTEXITCODE
}

if (-not (Select-String -Path 'package.json' -Pattern '"name": "gandalf"' -Quiet -ErrorAction SilentlyContinue)) {
	Die 'run this from inside the Gandalf repository (scripts\setup\setup.ps1).'
}
$Arch = switch ($env:PROCESSOR_ARCHITECTURE) {
	'AMD64' { 'x64' }
	'ARM64' { 'arm64' }
	default { Die "no official Node.js build for this processor ($env:PROCESSOR_ARCHITECTURE)." }
}
Write-Host "Gandalf test drive setup: $Root (Windows $Arch)"
New-Item -ItemType Directory -Force -Path 'var', 'var\bin' | Out-Null

# --- 1. Node.js -------------------------------------------------------------------------------
Say "1/6 Node.js $NodeMajor"
if ((Test-Path 'var\node\node.exe') -and (Node-Major 'var\node\node.exe') -ge $NodeMajor) {
	Prepend-Path (Join-Path $Root 'var\node')
	Note "using var\node ($(node -v))"
} elseif ((Have 'node') -and (Node-Major 'node') -ge $NodeMajor) {
	Note "using your Node.js $(node -v) ($((Get-Command node).Source))"
} else {
	if (Have 'node') { Note "your Node.js is $(node -v); Gandalf needs $NodeMajor or newer." } else { Note 'no Node.js found.' }
	$base = "https://nodejs.org/dist/latest-v$NodeMajor.x"
	Note "will download from ${base}: SHASUMS256.txt and the win-$Arch zip (about 35 MB),"
	Note 'check its SHA-256 and unpack it into var\node (inside this folder only).'
	if (-not (Ask "Download Node.js $NodeMajor now?" $true)) {
		Die "Node.js $NodeMajor is needed. Install it yourself (https://nodejs.org) and run this again."
	}
	[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
	$tmp = Join-Path ([IO.Path]::GetTempPath()) ("gandalf-node-" + [Guid]::NewGuid())
	New-Item -ItemType Directory -Path $tmp | Out-Null
	try {
		$sums = (Invoke-WebRequest -UseBasicParsing "$base/SHASUMS256.txt").Content
		if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
		$match = [regex]::Match($sums, "(?m)^([0-9a-f]{64})\s+(node-v[0-9.]+-win-$Arch\.zip)$")
		if (-not $match.Success) { Die "no win-$Arch zip listed in $base/SHASUMS256.txt." }
		$want = $match.Groups[1].Value
		$file = $match.Groups[2].Value
		Note "downloading $file"
		Invoke-WebRequest -UseBasicParsing "$base/$file" -OutFile (Join-Path $tmp $file)
		$got = (Get-FileHash -Algorithm SHA256 (Join-Path $tmp $file)).Hash.ToLowerInvariant()
		if ($got -ne $want) { Die "checksum mismatch for $file (expected $want, got $got). Nothing was installed." }
		Note "checksum ok ($got)"
		Expand-Archive -Path (Join-Path $tmp $file) -DestinationPath $tmp -Force
		if (Test-Path 'var\node') { Remove-Item -Recurse -Force 'var\node' }
		Move-Item (Join-Path $tmp ($file -replace '\.zip$', '')) 'var\node'
	} finally {
		Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
	}
	Prepend-Path (Join-Path $Root 'var\node')
	Note "installed $(node -v) in var\node"
}

# --- 2. pnpm and the dependencies ------------------------------------------------------------
Say "2/6 pnpm $PnpmVersion and dependencies"
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'
Prepend-Path (Join-Path $Root 'var\bin')
$pnpmNow = if (Have 'pnpm') { (& pnpm --version 2>$null) } else { '' }
if ($pnpmNow -eq $PnpmVersion) {
	Note "pnpm $PnpmVersion ready ($((Get-Command pnpm).Source))"
} else {
	if (-not (Have 'corepack')) {
		if (-not (Test-Path 'var\tools\node_modules\.bin\corepack.cmd')) {
			Note 'your Node.js has no corepack (Node 25 and later do not ship it);'
			Note "installing corepack@$CorepackVersion from the npm registry into var\tools."
			& npm install --prefix var\tools --no-audit --no-fund --loglevel=error "corepack@$CorepackVersion" | Out-Null
			if ($LASTEXITCODE -ne 0) { Die 'npm could not install corepack.' }
		}
		Prepend-Path (Join-Path $Root 'var\tools\node_modules\.bin')
	}
	& corepack enable --install-directory (Join-Path $Root 'var\bin') pnpm
	if ($LASTEXITCODE -ne 0) { Die 'corepack enable failed.' }
	Note 'pnpm shim in var\bin; corepack keeps the pnpm download in its cache (%LOCALAPPDATA%\node\corepack).'
	$pnpmNow = (& pnpm --version)
	if ($pnpmNow -ne $PnpmVersion) { Die "pnpm reports $pnpmNow, expected $PnpmVersion." }
}
Note "pnpm keeps downloaded packages in its shared store: $(& pnpm store path 2>$null)"
& pnpm install --frozen-lockfile --reporter=append-only *> 'var\setup-pnpm-install.log'
if ($LASTEXITCODE -ne 0) {
	Get-Content 'var\setup-pnpm-install.log' -Tail 20 | ForEach-Object { Note $_ }
	Die 'pnpm install failed (full output: var\setup-pnpm-install.log).'
}
Get-Content 'var\setup-pnpm-install.log' -Tail 2 | ForEach-Object { Note $_ }
$Tsx = Join-Path $Root 'node_modules\tsx\dist\cli.mjs'
if (-not (Test-Path $Tsx)) { Die 'pnpm install did not finish (node_modules\tsx is missing).' }

# --- 3. PostgreSQL tools ----------------------------------------------------------------------
Say '3/6 PostgreSQL tools'
function Find-Pg {
	$line = & node $Tsx 'src/cli/testdrive_postgres.ts' $PgData 2>&1
	if ($LASTEXITCODE -eq 0) { return [string]$line }
	Note ([string]($line -join ' '))
	return $null
}
$line = Find-Pg
if (-not $line) {
	if (Test-Path "$PgData/PG_VERSION") { Die "fix the PostgreSQL version above, or move $PgData away to start a new test cluster." }
	if (-not (Have 'winget')) {
		Die 'install PostgreSQL 15 or later (https://www.postgresql.org/download/windows/), or set GANDALF_PG_BIN to its bin folder, then run this again.'
	}
	$install = 'winget install --id PostgreSQL.PostgreSQL.17 -e --interactive'
	Note "this installs PostgreSQL 17 system-wide: $install"
	Note 'Its installer asks you to choose a password for its own Windows service (port 5432).'
	Note 'Gandalf does not use that service or that password; it only needs the tools.'
	if (-not (Ask 'Run it now?' $false)) { Die "install PostgreSQL ($install), then run this again." }
	& winget install --id PostgreSQL.PostgreSQL.17 -e --interactive
	$line = Find-Pg
	if (-not $line) { Die 'PostgreSQL is still not found. Set GANDALF_PG_BIN to its bin folder and run this again.' }
}
$PgBin, $PgMajor, $PgSource = $line.Trim() -split "`t"
Note "PostgreSQL $PgMajor from ${PgSource}: $PgBin"

# --- 4. The test cluster and its database -----------------------------------------------------
Say "4/6 the test PostgreSQL under $PgData (127.0.0.1:$PgPort, loopback only)"
$PgUser = if ($env:GANDALF_PG_USER) { $env:GANDALF_PG_USER } elseif ($env:USER) { $env:USER } else { $env:USERNAME }
$env:GANDALF_PG_USER = $PgUser
if (Test-Path "$PgData/PG_VERSION") {
	Note "already initialised (PostgreSQL $((Get-Content "$PgData/PG_VERSION").Trim())); left as it is."
} else {
	if ((Test-Path $PgData) -and (Get-ChildItem $PgData -Force | Select-Object -First 1)) {
		Die "$PgData exists but is not a PostgreSQL cluster. Move it away and run this again."
	}
	& (Join-Path $PgBin "initdb$Exe") -D $PgData --auth=trust "--username=$PgUser" --encoding=UTF8 --no-locale --no-instructions *> 'var\pg17-initdb.log'
	if ($LASTEXITCODE -ne 0) { Die 'initdb failed; see var\pg17-initdb.log.' }
	Add-Content -Path "$PgData/postgresql.conf" -Value @(
		'',
		'# Gandalf test drive (scripts/setup/setup.ps1): a throwaway local server.',
		"listen_addresses = '127.0.0.1'",
		"port = $PgPort"
	)
	Note "initialised: superuser '$PgUser', trust login from this computer only (127.0.0.1 and ::1)."
	Note 'no password is set or written anywhere; the server listens on 127.0.0.1 only.'
}

& (Join-Path $PgBin "pg_isready$Exe") -h 127.0.0.1 -p $PgPort *> $null
$WasRunning = ($LASTEXITCODE -eq 0)

if ((Run-Indented 'node' @($Tsx, 'src/cli/testdrive.ts', '--check', '--no-voice')) -ne 0) {
	Die "the test drive's database check failed (above). The server's log: $PgData/server.log"
}
Note "applying the database migrations to $Database"
$env:DATABASE_URL = "postgres://${PgUser}@127.0.0.1:$PgPort/$Database"
try {
	if ((Run-Indented 'node' @($Tsx, 'src/db/migrate_cli.ts')) -ne 0) { Die 'the migrations failed (above).' }
} finally {
	Remove-Item Env:\DATABASE_URL -ErrorAction SilentlyContinue
}
if (-not $WasRunning) {
	& (Join-Path $PgBin "pg_ctl$Exe") -D $PgData -m fast -w stop *> $null
	if ($LASTEXITCODE -eq 0) { Note 'stopped the test server again (pnpm testdrive starts it when needed).' }
}

# --- 5. Voice ---------------------------------------------------------------------------------
Say '5/6 local voice'
Note "local voice uses Apple's MLX and runs on Apple Silicon Macs only."
Note 'Here the test drive runs in text mode: start it with  pnpm testdrive --no-voice'

# --- 6. Next steps ----------------------------------------------------------------------------
Say '6/6 checks'
$elapsed = [int]((Get-Date) - $Started).TotalSeconds
Note "setup finished in ${elapsed}s."
$Run = 'pnpm'
if ((Test-Path 'var\node\node.exe') -or (Test-Path 'var\tools\node_modules\.bin\corepack.cmd')) {
	$Run = 'scripts\setup\pnpm.cmd'
	Note 'Node.js or pnpm lives in var\ here, so use scripts\setup\pnpm.cmd in place of pnpm.'
}
Write-Host @"

Done. Two steps are yours, in your own terminal, in ${Root}:

  1. Create the CRM login (you choose the user name and password; nothing else does):
       $Run admin:set-login

  2. Start the test drive (it asks for your Anthropic API key, hidden):
       $Run testdrive --no-voice

  Guide: docs\runbooks\test_day.md   Setup notes: docs\runbooks\setup.md
"@
