# @suninbeta/videoclipper-mcp

Official **Model Context Protocol (MCP) Server** and **Agent Skill** for [VideoClipper](https://videoclipper.co/developers) — the **Creator Video Clipping & 9:16 Shorts Rendering API**.

Cut exact timestamp clips up to **4K 60fps**, render **9:16 vertical Shorts** (AI Auto-Reframe, Smart Podcast 50/50, Gaming 30/70, Ambient Blur, Black Bars), add **word-level Auto Kinetic Captions in 8 languages**, and safely download outputs into a local sandbox with **automatic cloud cleanup** — with zero local `yt-dlp` or `ffmpeg` setup.

> **Authorized Use Only**: VideoClipper is designed for authorized creator clipping and 9:16 rendering of public YouTube, Twitch, and Kick links with explicit `start_ms` and `end_ms` timestamps. API clips are strictly private with a **2-hour TTL**, no public share links, and a **5-download cap**.

---

## Glama MCP Server Listing

[![SunInBeta/videoclipper-mcp MCP server](https://glama.ai/mcp/servers/SunInBeta/videoclipper-mcp/badges/score.svg)](https://glama.ai/mcp/servers/SunInBeta/videoclipper-mcp)

You can visit the [Glama MCP server listing](https://glama.ai/mcp/servers/SunInBeta/videoclipper-mcp) to:

- browse the server's tools and check its quality score
- test the server online using [MCP Inspector](https://glama.ai/mcp/inspector)

---

## Quick Start

### Option 1: Local Stdio MCP (recommended for saving files locally)

Add this to your **Claude Desktop**, **Cursor**, **Windsurf**, **Claude Code**, or **Codex** MCP config:

```json
{
  "mcpServers": {
    "videoclipper": {
      "command": "npx",
      "args": ["-y", "@suninbeta/videoclipper-mcp"],
      "env": {
        "VIDEOCLIPPER_API_KEY": "vc_live_your_api_key_here",
        "VIDEOCLIPPER_OUTPUT_DIR": "./clips",
        "VIDEOCLIPPER_MAX_CREDITS_PER_CLIP": "30",
        "VIDEOCLIPPER_SESSION_MAX_CREDITS": "100"
      }
    }
  }
}
```

### Option 2: Zero-install Remote Streamable HTTP MCP

```json
{
  "mcpServers": {
    "videoclipper": {
      "url": "https://videoclipper.co/api/mcp",
      "headers": {
        "Authorization": "Bearer vc_live_your_api_key_here"
      }
    }
  }
}
```

| Feature | Remote `/api/mcp` | Local `npx @suninbeta/videoclipper-mcp` |
| --- | --- | --- |
| Install required | Zero install | One-line `npx` |
| Unauthenticated discovery | Yes (`tools/list`, etc.) | 3 keyless local tools |
| Local file download | Returns private `curl` command | Built-in sandboxed `download_clip` |
| Auto-delete cloud copy after save | Manual `delete_clip` | Enabled by default (`delete_after_download: true`) |
| Public share links | Never | Never |

---

## Tools (10 total — zero share tools)

### Keyless Tools (no API key required)
| Tool | Description |
| --- | --- |
| `list_templates` | List 5 vertical layout templates, 4 caption styles, 8 caption languages, and export formats |
| `estimate_clip_credits` | Exact local credit estimator matching VideoClipper production rates (0 credits) |
| `open_in_videoclipper_web` | Generate a prefilled web editor URL (try 1 free 720p clip daily in browser) |

### Paid Cloud Tools (requires `VIDEOCLIPPER_API_KEY` + active Creator Pass)
Cloud rendering tools and Remote `/api/mcp` are **included with a paid Creator Pass** (`$5.99 / 30 days` or `$39.99 / 365 days`, one-time payment, no auto-renew; fair-use API/MCP cap: `30 clips / 30 days`, `5 clips / day`, up to `1080p`, `<= 3 min` per clip). This is not a free MCP service for cloud rendering.
| Tool | Description |
| --- | --- |
| `get_credit_balance` | View available/held credits and local session spend guard status |
| `inspect_video` | Resolve metadata and available qualities (requires `>= 1` credit balance) |
| `find_ai_highlights` | Scan YouTube podcasts/interviews for Top 5 highlight timestamps (1 credit) |
| `create_clip` | Quote, enforce budget guard, create, and wait for a clip export |
| `create_vertical_short` | Semantic 9:16 Shorts/TikTok/Reels renderer with layouts and Auto Captions |
| `get_clip_status` | Poll status of an async render task |
| `download_clip` | Stream into sandboxed local path, verify exact byte count, and delete cloud copy by default |

---

## Security & Cost Controls

- **No Key in tool inputs**: API keys are read strictly from `VIDEOCLIPPER_API_KEY` and scrubbed (`vc_live_***REDACTED***`) from all outputs and errors.
- **Hard budget guardrails**: `VIDEOCLIPPER_MAX_CREDITS_PER_CLIP` (default `30`) and `VIDEOCLIPPER_SESSION_MAX_CREDITS` (default `100`) block runaway loops or prompt-injection overspending in code.
- **Indirect prompt injection defense**: Third-party video titles and highlight quotes are control-char-stripped, truncated, and flagged as untrusted data.
- **Download path sandbox**: `download_clip` resolves `realpath` to confine outputs inside `VIDEOCLIPPER_OUTPUT_DIR` (or `cwd`), enforces exact extension match, refuses symlinks/traversal, and prevents overwrites by default (`overwrite: false`).
- **Delete-after-download**: Cloud copies are revoked immediately after verified local download by default (`delete_after_download: true`).
- **Minimal dependencies**: Only `@modelcontextprotocol/sdk` and `zod` (native `fetch`, no `child_process`, no `eval`).

---

## Links

- Developer docs: https://videoclipper.co/developers
- Agent Skill manifest: https://videoclipper.co/skill.md
- OpenAPI 3.1 schema: https://videoclipper.co/openapi.json
- Pricing (one-time Creator Pass, no auto-renew): https://videoclipper.co/pricing
- Source code: https://github.com/SunInBeta/videoclipper-mcp

## License

MIT © 2026 SunInBeta / VideoClipper
