# Connects the FarmBot MCP server to your real FarmBot account.
# Asks for your my.farm.bot login in a Windows sign-in box, gets a token,
# and saves it into Claude Desktop and Claude Code. The token is never printed.
#
#   powershell -ExecutionPolicy Bypass -File "$HOME\farmbot-mcp\scripts\connect-farmbot.ps1"
#   ... -Live     turn dry run OFF (the bot really moves)
#   ... -DryRun   turn dry run back ON
param([switch]$Live, [switch]$DryRun)
$ErrorActionPreference = 'Stop'

$server = Join-Path $HOME 'farmbot-mcp\dist\mcp.js'
$node = (Get-Command node).Source
$desktopConfig = Get-ChildItem "$env:LOCALAPPDATA\Claude-Data" -Recurse -Depth 2 -Filter claude_desktop_config.json -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $desktopConfig) { $desktopConfig = Get-Item "$env:APPDATA\Claude\claude_desktop_config.json" -ErrorAction SilentlyContinue }
$claude = Get-ChildItem "$env:LOCALAPPDATA\Claude-Data" -Recurse -Depth 5 -Filter claude.exe -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
$claude = if ($claude) { $claude.FullName } else { (Get-Command claude -ErrorAction SilentlyContinue).Source }

if (-not (Test-Path $server)) { throw "Build first: cd $HOME\farmbot-mcp; npm run build" }
if (-not $desktopConfig) { throw "Could not find the Claude Desktop config file." }

# Keep the current token unless we're only switching modes
$token = $null
if (-not ($Live -or $DryRun)) {
  # Ask in the terminal (pop-up sign-in boxes don't open in every terminal)
  Write-Host 'Sign in with the email and password you use at my.farm.bot'
  $email = (Read-Host 'Email').Trim()
  $secure = Read-Host 'Password (hidden as you type)' -AsSecureString
  if (-not $email -or $secure.Length -eq 0) { throw 'Email and password are both needed.' }
  $plain = [System.Net.NetworkCredential]::new('', $secure).Password
  $body = @{ user = @{ email = $email; password = $plain } } | ConvertTo-Json
  $plain = $null
  try {
    $resp = Invoke-RestMethod -Method Post -Uri 'https://my.farm.bot/api/tokens' -ContentType 'application/json' -Body $body
  } catch {
    throw "my.farm.bot refused the login. Check the email and password. ($($_.Exception.Message))"
  }
  $token = $resp.token.encoded
  if (-not $token) { throw 'No token came back from my.farm.bot.' }
  Write-Host "Signed in. Your bot: $($resp.token.unencoded.bot)"
}

# Update the Claude Desktop config with Node so the rest of the file keeps its formatting
$env:FB_CONFIG = $desktopConfig.FullName
$env:FB_SERVER = $server
$env:FB_NODE = $node
$env:FB_TOKEN = if ($token) { $token } else { '' }
$env:FB_MODE = if ($Live) { 'live' } elseif ($DryRun) { 'dry' } else { 'keep' }
$js = @'
const fs = require("fs");
const f = process.env.FB_CONFIG;
fs.copyFileSync(f, f + ".bak-farmbot-connect");
const j = JSON.parse(fs.readFileSync(f, "utf8"));
j.mcpServers = j.mcpServers || {};
const s = j.mcpServers.farmbot || { command: process.env.FB_NODE, args: [process.env.FB_SERVER], env: { FARMBOT_DRY_RUN: "1" } };
s.env = s.env || {};
if (process.env.FB_TOKEN) s.env.FARMBOT_TOKEN = process.env.FB_TOKEN;
if (process.env.FB_MODE === "live") delete s.env.FARMBOT_DRY_RUN;
if (process.env.FB_MODE === "dry") s.env.FARMBOT_DRY_RUN = "1";
j.mcpServers.farmbot = s;
fs.writeFileSync(f, JSON.stringify(j, null, 2));
console.log(s.env.FARMBOT_TOKEN ? (s.env.FARMBOT_DRY_RUN ? "dry run" : "LIVE") : "sample garden");
'@
$mode = $js | & $node -
$hasToken = $mode -ne 'sample garden'
Remove-Item Env:FB_TOKEN, Env:FB_CONFIG, Env:FB_SERVER, Env:FB_NODE, Env:FB_MODE -ErrorAction SilentlyContinue
Write-Host "Claude Desktop: $mode"

# Claude Code: re-register with the same settings (reads the token back from the Desktop config)
if ($claude) {
  $cfg = Get-Content $desktopConfig.FullName -Raw | ConvertFrom-Json
  $envArgs = @()
  foreach ($p in $cfg.mcpServers.farmbot.env.PSObject.Properties) { $envArgs += @('-e', "$($p.Name)=$($p.Value)") }
  & $claude mcp remove farmbot -s user *> $null
  & $claude mcp add farmbot --scope user @envArgs -- $node $server *> $null
  Write-Host "Claude Code:    $mode"
} else {
  Write-Host 'Claude Code: claude.exe not found, skipped.'
}

Write-Host ''
if ($hasToken) {
  Write-Host 'Done. Fully quit Claude Desktop (tray icon > Quit), reopen it, and ask "How is the garden?"'
} else {
  Write-Host 'No token saved yet. Run this script without -Live/-DryRun to sign in first.'
}
