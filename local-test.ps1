# Forge: run the whole thing on THIS computer for testing, without touching the shared Vercel demo.
#   - installs the web app's packages (first run only)
#   - checks web\.env.local has the keys
#   - starts Forge at http://localhost:3000 and prints the VoiceOS launch command
# Local runs use their own scene (row 3) and Onshape link (row 4), so Abhim's live model is safe.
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
$values = @{}
if (Test-Path $envFile) {
  foreach ($line in Get-Content $envFile) {
    if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)$') { $values[$Matches[1]] = $Matches[2].Trim().Trim('"') }
  }
}
$missing = $required | Where-Object { -not $values[$_] }
if ($missing) {
  Say "web\.env.local is missing: $($missing -join ', ')" Yellow
  Say "Copy the values from Vercel (Project > Settings > Environment Variables) or ask Abhim, paste them in, save, then run this again." Yellow
  Start-Process notepad.exe $envFile
  Read-Host "Press Enter to close"
  exit 1
}
if ($values["NEXT_PUBLIC_FORGE_SCENE_ROW"] -in @($null, "", "1")) {
  Say "Warning: NEXT_PUBLIC_FORGE_SCENE_ROW isn't set to a test row, so this would edit the LIVE demo model." Red
  Say "Set NEXT_PUBLIC_FORGE_SCENE_ROW=3 and FORGE_LINK_ROW=4 in web\.env.local to keep them apart." Red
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
Start-Process "http://localhost:3000"
npm run dev
Pop-Location
