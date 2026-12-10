# Claude AI — Autonomous Film Series Episodes

## Setup

1. Run `npm run build`, then restart Flow Studio (`npm run studio`) so port 8787 serves the new API methods.
2. Open **Settings → Claude AI**.
3. Paste your Anthropic API key (`sk-ant-…`) → **Save key** (stored at `~/.flow-mcp/claude-key`, mode `0600`).
4. Click **Test connection**. Generation is blocked until a test succeeds (`~/.flow-mcp/claude-config.json` records `tested_at`).
5. In **Model**, pick from **active** models returned for your account (e.g. **Claude Sonnet 5.5** ★ recommended). Press **Refresh models** to reload from Anthropic `GET /v1/models`. If the list cannot load, your saved model is preserved.

## Writing episodes

1. **Film Series** → open a saved series.
2. Fill **Creative bible** (premise & rules) → **Save creative bible**.
3. **Generate Next Episode** (autonomous) or **Create Episode from My Idea** (guided).
4. Review title, synopsis, V3 script, validation, and estimated cost.
5. **Save episode draft** → opens the normal Episode editor. Start **Generate film** only when you are ready (spends Flow credits).

## Storage

| File | Purpose |
|------|---------|
| `~/.flow-mcp/claude-key` | API key (never returned to the browser after save) |
| `~/.flow-mcp/claude-config.json` | Model, token limits, target length, last test time |
| `~/.flow-mcp/film-series-creative.json` | Per-series bible, episode summaries (draft), creative history |

Canonical continuity updates only when you call **series_creative_confirm** (e.g. after merge/publish workflow) — not when a draft is generated.

## Estimated cost

Rough budget UI uses env overrides `FLOW_MCP_CLAUDE_PRICE_IN_M` / `FLOW_MCP_CLAUDE_PRICE_OUT_M` (USD per million tokens). A typical episode uses three Claude calls (showrunner, scriptwriter, director) plus optional one repair pass — often roughly **$0.05–$0.25** on Sonnet-class pricing depending on context size and scene count.

## API (Studio HTTP)

- `claude_settings_get`, `set_claude_key`, `claude_config_save`, `claude_test`
- `series_creative_get`, `series_creative_save`, `series_creative_confirm`
- `ai_episode_generate` — runs without Chrome (same host as narration)