# farmbot-agent

Agent-native CLI and MCP server for [FarmBot](https://farm.bot) hardware control.

Control your FarmBot from the terminal or let AI agents manage your garden through the [Model Context Protocol](https://modelcontextprotocol.io).

## Talk to the FarmBot in plain language (this fork)

This fork adds a **garden mode** to the original project. Instead of 90 low-level tools, Claude gets 13 plain-language ones and answers in sentences:

| Say something like… | Tool |
|---|---|
| "How's the garden?" / "Is the FarmBot OK?" | `garden_overview` |
| "What's growing?" / "Where is the basil?" | `list_plants`, `find_plant` |
| "Water the tomatoes" / "Water everything" | `water` |
| "Take a picture of the lettuce" / "Show me recent photos" | `photo_of`, `recent_photos` |
| "Any weeds?" / "Scan for weeds" | `weeds` |
| "What has the FarmBot been doing?" | `what_happened` |
| "Water the carrots every day at 7am" / "What's scheduled?" | `schedule_watering`, `show_schedule` |
| "Go home" / **"STOP!"** / "OK, it's safe, resume" | `go_home`, `stop`, `resume` |

If a name matches several plants, Claude asks which one. It won't act while the bot is stopped or busy. Watering or scheduling more than 10 plants at once needs a second "yes". `stop` always works, even in dry run.

### Modes (environment variables)

| Variable | Effect |
|---|---|
| *(no `FARMBOT_TOKEN`)* | **Sample garden**: a pretend bed for demos. Nothing real is read or moved. |
| `FARMBOT_TOKEN` + `FARMBOT_DRY_RUN=1` | **Dry run**: reads your real garden, but only says what it *would* do. `stop` is real. |
| `FARMBOT_TOKEN` alone | **Live**: actually waters, moves and takes photos. |
| `FARMBOT_MODE=full` | Also turns on all the original `farmbot_*` tools (Lua, firmware, pins…). For the tech lead only. |

### Windows setup

The package isn't on npm, so build it from this repo (Node 20+):

```powershell
cd $HOME\farmbot-mcp
npm install
npm run build
npm run smoke   # asks the sample garden a few questions to check it works
```

**Easiest: sign in once.** This asks for your my.farm.bot email and password (the password stays hidden) and saves the sign-in in `~/.farmbot-agent`. Claude Desktop and Claude Code both read it from there, so nothing else needs editing. Restart Claude afterwards.

```powershell
cd $HOME\farmbot-mcp; npm run login
```

To let the bot really move, remove `FARMBOT_DRY_RUN` from the Claude config. Or run `scripts\connect-farmbot.ps1 -Live`, which updates both apps (`-DryRun` switches back).

Or do it by hand. **Get your FarmBot token yourself.** It is tied to your my.farm.bot login, so keep it private. Run this and type your password when asked:

```powershell
$cred = Get-Credential -Message "my.farm.bot login"; (Invoke-RestMethod -Method Post -Uri https://my.farm.bot/api/tokens -ContentType 'application/json' -Body (@{user=@{email=$cred.UserName; password=$cred.GetNetworkCredential().Password}} | ConvertTo-Json)).token.encoded | Set-Clipboard; "Token copied to clipboard"
```

**Claude Desktop:** open Settings → Developer → Edit Config. Add this to `claude_desktop_config.json` (at `%APPDATA%\Claude\`), paste the token, then fully quit and reopen Claude:

```json
{
  "mcpServers": {
    "farmbot": {
      "command": "node",
      "args": ["C:\\Users\\YOU\\farmbot-mcp\\dist\\mcp.js"],
      "env": {
        "FARMBOT_TOKEN": "paste-token-here",
        "FARMBOT_DRY_RUN": "1"
      }
    }
  }
}
```

Leave out `FARMBOT_TOKEN` to try the sample garden first. Remove `FARMBOT_DRY_RUN` when you're ready for the bot to really move.

**Claude Code:**

```powershell
claude mcp add farmbot --scope user -e FARMBOT_DRY_RUN=1 -- node "$HOME\farmbot-mcp\dist\mcp.js"
```

### Before going live

Watering uses your garden's sequence named **"Water plant"** (or any sequence with "water" in its name). It should have a location variable so it can be aimed at each plant (check it in the web app's Sequences page). Without one, `water` moves over each plant and then runs the sequence. Weed scans use a sequence with "weed" in its name, for example "Weed Detection Grid".

The first live test should be `garden_overview`, then one `photo_of`, before any watering.

---

## Install (original project)

```bash
npm install -g farmbot-agent
```

## Quick Start (CLI)

```bash
# Authenticate
farmbot login --email you@example.com --password yourpassword

# Check status
farmbot status

# Move the gantry
farmbot move --x 100 --y 200 --z 0

# Go home
farmbot home

# Emergency stop
farmbot e-stop

# Unlock after e-stop
farmbot unlock

# Execute Lua on device
farmbot lua 'toast("Hello from the CLI!")'
```

All commands support `--json` for structured output and `--timeout <ms>` (default: 30s).

## Quick Start (MCP Server)

### Claude Desktop

Add to your Claude Desktop config (`~/Library/Application Support/Claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "farmbot": {
      "command": "npx",
      "args": ["-y", "farmbot-agent", "mcp"],
      "env": {
        "FARMBOT_TOKEN": "your-jwt-token-here"
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add farmbot -- npx -y farmbot-agent mcp
```

### Environment Variable Auth

For MCP mode, set `FARMBOT_TOKEN` as an environment variable. Get your token:

```bash
curl -s -X POST https://my.farm.bot/api/tokens \
  -H "Content-Type: application/json" \
  -d '{"user":{"email":"you@example.com","password":"yourpassword"}}' \
  | jq -r '.token.encoded'
```

## MCP Tools

| Tool | Description |
|------|-------------|
| `farmbot_status` | Device status: position, state, firmware |
| `farmbot_get_position` | Current X, Y, Z position (lightweight) |
| `farmbot_get_device_info` | Device config and identification |
| `farmbot_move` | Move gantry to absolute or relative position |
| `farmbot_home` | Home one or all axes |
| `farmbot_emergency_stop` | Immediately halt all movement |
| `farmbot_unlock` | Unlock after emergency stop |
| `farmbot_lua` | Execute Lua code on the device |

## MCP Resources

| URI | Description |
|-----|-------------|
| `farmbot://device/status` | Current device state as JSON |

## CLI Commands

| Command | Description |
|---------|-------------|
| `farmbot login` | Authenticate and store token |
| `farmbot logout` | Remove stored token |
| `farmbot status` | Show device status |
| `farmbot move` | Move to position (`--x`, `--y`, `--z`, `--speed`, `--relative`) |
| `farmbot home` | Go home (`--axis`, `--speed`) |
| `farmbot e-stop` | Emergency stop |
| `farmbot unlock` | Unlock after e-stop |
| `farmbot lua <code>` | Execute Lua on device |

## How It Works

```
farmbot-agent
├── CLI (Commander)      → Human-friendly terminal commands
├── MCP Server (stdio)   → AI agent tool interface
└── Shared Services      → farmbot-js (MQTT) + FarmBot REST API
```

FarmBot communication uses MQTT over the `farmbot` npm package. Commands are sent as CeleryScript RPC requests and responses are matched by UUID. The JWT token contains MQTT broker credentials.

## Safety

- **Coordinate bounds validation** on all movement commands
- **Rate limiting**: max 30 move commands per minute (prevents runaway agent loops)
- **Emergency stop** is always available with short timeout
- **Structured errors** with codes, retry hints, and recovery suggestions

## Development

```bash
git clone https://github.com/kieranklaassen/farmbot-agent
cd farmbot-agent
npm install
npm run build
npm test
```

## License

MIT
