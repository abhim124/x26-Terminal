# Forge: run the whole thing on THIS computer for testing, without touching the shared Vercel demo.
#   - installs the web app's packages (first run only)
#   - no accounts needed: without Supabase keys the model is saved in web\.forge-local
#   - starts Forge at http://localhost:3000 and prints the VoiceOS launch command
# Abhim's live model is never touched: local mode saves to a file on this computer.
# Run it by double-clicking local-test.cmd, or: powershell -ExecutionPolicy Bypass -File local-test.ps1

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$repo = (Get-Location).Path

function Say($text, $color = "Cyan") { Write-Host $text -ForegroundColor $color }

# 1. Node.js
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Say "Node.js isn't installed. Installing the LTS version with winget..." Yellow
  winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
  Say "Node.js installed. Close this window and run local-test.cmd again (so the new PATH loads)." Yellow
  Read-Host "Press Enter to close"
  exit 1
}
Say "Node.js $(node --version) found."

# 2. Keys
$envFile = Join-Path $repo "web\.env.local"
$required = "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"
if (-not (Test-Path $envFile)) {
  # First run: create the key file (git-ignored) with the local test rows already set.
  @"
# Forge local test settings. This file is git-ignored: never commit it.
# Leave the Supabase keys empty to save the model on this computer (local test mode).

NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=

# Optional: Export to Onshape
ONSHAPE_ACCESS_KEY=
ONSHAPE_SECRET_KEY=

# Keep local tests away from the live demo: own scene row and own Onshape link row.
NEXT_PUBLIC_FORGE_SCENE_ROW=3
FORGE_LINK_ROW=4
"@ | Set-Content -Path $envFile -Encoding ascii
}
$values = @{}
if (Test-Path $envFile) {
  foreach ($line in Get-Content $envFile) {
    if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)$') { $values[$Matches[1]] = $Matches[2].Trim().Trim('"') }
  }
}
$missing = $required | Where-Object { -not $values[$_] }
if ($missing) {
  # No Supabase keys: Forge saves the model to web\.forge-local\scene.json instead. Nothing to set up.
  Say "Local test mode: no Supabase keys, so the model is saved on this computer (web\.forge-local)." Green
} elseif ($values["NEXT_PUBLIC_FORGE_SCENE_ROW"] -in @($null, "", "1")) {
  Say "Warning: Supabase keys are set but NEXT_PUBLIC_FORGE_SCENE_ROW isn't a test row, so this would edit the LIVE demo model." Red
  Say "Set NEXT_PUBLIC_FORGE_SCENE_ROW=3 and FORGE_LINK_ROW=4 in web\.env.local, or remove the Supabase keys for local test mode." Red
  Read-Host "Press Enter to continue anyway, or close this window to stop"
}
if (-not $values["ONSHAPE_ACCESS_KEY"]) { Say "(No Onshape keys: everything works except Export to Onshape.)" DarkGray }

# 3. Packages (first run, or after package.json changes)
Push-Location (Join-Path $repo "web")
$stamp = "node_modules\.forge-installed"
if (-not (Test-Path $stamp) -or (Get-Item "package-lock.json").LastWriteTime -gt (Get-Item $stamp).LastWriteTime) {
  Say "Installing packages (first run takes a minute or two)..."
  npm install
  if ($LASTEXITCODE -ne 0) { Say "npm install failed (see above)." Red; Read-Host "Press Enter to close"; exit 1 }
  New-Item -ItemType File -Force $stamp | Out-Null
}

# 4. VoiceOS
$server = Join-Path $repo "integration\server.node.mjs"
$launch = "node `"$server`" --api http://localhost:3000"
Set-Clipboard -Value $launch
Say ""
Say "VoiceOS > Settings > Integrations > Custom Integrations > Add, name it 'Forge (local)', launch command:" Green
Say "  $launch" Green
Say "(Copied to your clipboard. Turn the normal Forge integration off while testing, so VoiceOS doesn't pick the live one.)" Green
Say ""
Say "Starting Forge at http://localhost:3000 ... (Ctrl+C to stop)"
Start-Process "http://localhost:3000/connect"
npm run dev
Pop-Location
