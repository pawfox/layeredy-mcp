# layeredy-mcp

An [MCP](https://modelcontextprotocol.io) server for the [Layeredy API](https://apidocs.layeredy.com) — manage announcement bars, uptime monitors & incidents, documentation sites, short links, status pages, server metrics and logs from Claude (or any MCP client).

Plain ESM JavaScript, no build step — runs straight from `npx`.

## Quick start

```bash
# from npm (once published)
npx -y layeredy-mcp

# straight from GitHub, no publish needed
npx -y github:pawfox/layeredy-mcp
```

### Claude Desktop / Claude Code

```json
{
  "mcpServers": {
    "layeredy": {
      "command": "npx",
      "args": ["-y", "layeredy-mcp"],
      "env": {
        "LAYEREDY_API_KEY": "ldy_your_api_key"
      }
    }
  }
}
```

Claude Code one-liner:

```bash
claude mcp add layeredy -e LAYEREDY_API_KEY=ldy_your_api_key -- npx -y layeredy-mcp
```

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `LAYEREDY_API_KEY` | — | API key (`ldy_...`) for the v2 Edit APIs. Public tools work without it. |
| `LAYEREDY_AUTH_HEADER` | `bearer` | `bearer` → `Authorization: Bearer <key>`, `x-api-key` → `X-API-Key: <key>` |
| `LAYEREDY_AGENT_TOKEN` | — | Per-install / per-source agent token for the ingest tools. Setting it enables those tools. |
| `LAYEREDY_ENABLE_AGENT_TOOLS` | `false` | Register the ingest tools without setting a default token (pass `token` per call). |
| `LAYEREDY_READ_ONLY` | `false` | Only register read-only tools (also `--read-only`). |
| `LAYEREDY_ENABLE_RAW_REQUEST` | `true` | Set `false` to hide `layeredy_api_request`. |
| `LAYEREDY_BASE_URL` | `https://app.layeredy.com` | Main API host. |
| `LAYEREDY_DOCS_BASE_URL` | `https://page.lyrdy.co` | Host for public docs endpoints. |
| `LAYEREDY_TIMEOUT_MS` | `30000` | Request timeout. |

Your API key's permission scopes (`announce:*`, `uptime:read|write`, `docs:read|write`, `links:read|write|delete`) decide which tools succeed. See [API Limits](https://docs.layeredy.com/api-limits) for rate limits and plan quotas.

## Tools

All list tools take `page` / `limit`, or `all: true` (with optional `maxPages`) to walk every page and return a merged result.

### Announcements
| Tool | Auth | Endpoint |
| --- | --- | --- |
| `layeredy_list_announcements` | API key | `GET /api/v2/announcements` |
| `layeredy_create_announcement` | API key | `POST /api/v2/announcements` |
| `layeredy_update_announcement` | API key | `PUT /api/v2/announcements/{id}` |
| `layeredy_delete_announcement` | API key | `DELETE /api/v2/announcements/{id}` (soft delete) |
| `layeredy_get_active_announcement` | public | `GET /api/announcement/{userId}` |
| `layeredy_track_announcement_view` | public | `POST /api/analytics/view` |
| `layeredy_track_announcement_click` | public | `POST /api/analytics/click` |

### Uptime
| Tool | Auth | Endpoint |
| --- | --- | --- |
| `layeredy_list_uptime_monitors` | API key | `GET /api/v2/uptime/monitors` |
| `layeredy_get_uptime_monitor` | API key | `GET /api/v2/uptime/monitors/{id}` |
| `layeredy_list_uptime_incidents` | API key | `GET /api/v2/uptime/incidents` |
| `layeredy_get_uptime_incident` | API key | `GET /api/v2/uptime/incidents/{id}` |
| `layeredy_update_uptime_incident` | API key | `PATCH /api/v2/uptime/incidents/{id}` |
| `layeredy_get_uptime_overview` | API key | monitors + open incidents summary (composite) |

### Status pages (public)
| Tool | Endpoint |
| --- | --- |
| `layeredy_get_status_page` | `GET /api/status/{statusPageId}` |
| `layeredy_list_status_page_monitors` | `GET /api/uptime-monitors/{statusPageId}` |

### Documentation
| Tool | Auth | Endpoint |
| --- | --- | --- |
| `layeredy_list_docs_projects` | API key | `GET /api/v2/docs/projects` |
| `layeredy_get_docs_project` | API key | `GET /api/v2/docs/projects/{id}` |
| `layeredy_list_docs_pages` | API key | `GET /api/v2/docs/projects/{id}/pages` |
| `layeredy_get_docs_page` | API key | `GET /api/v2/docs/projects/{projectId}/pages/{pageId}` |
| `layeredy_update_docs_page` | API key | `PUT /api/v2/docs/projects/{projectId}/pages/{pageId}` |
| `layeredy_list_public_docs_pages` | public | `GET /api/docs/public/{path}/pages` (page.lyrdy.co) |
| `layeredy_search_public_docs` | public | `GET /api/docs/public/{path}/search` (page.lyrdy.co) |

### Short links
| Tool | Auth | Endpoint |
| --- | --- | --- |
| `layeredy_list_link_projects` | API key | `GET /api/v2/links/projects` |
| `layeredy_get_link_project` | API key | `GET /api/v2/links/projects/{id}` |
| `layeredy_list_links` | API key | `GET /api/v2/links/projects/{id}/links` |
| `layeredy_create_link` | API key | `POST /api/v2/links/projects/{id}/links` |
| `layeredy_update_link` | API key | `PUT /api/v2/links/projects/{projectId}/links/{linkId}` |
| `layeredy_delete_link` | API key | `DELETE /api/v2/links/projects/{projectId}/links/{linkId}` (permanent) |

### Agent endpoints (opt-in)
Registered when `LAYEREDY_AGENT_TOKEN` or `LAYEREDY_ENABLE_AGENT_TOOLS=true` is set. These use the per-install / per-source agent token, **not** your API key.

| Tool | Endpoint |
| --- | --- |
| `layeredy_ingest_server_metrics` | `POST /api/servers/ingest` |
| `layeredy_ingest_logs` | `POST /api/logs/ingest` |
| `layeredy_get_log_ruleset` | `GET /api/logs/ruleset` |

### Escape hatch
`layeredy_api_request` — call any `/api/...` path on either host with any method. Disabled in read-only mode or with `LAYEREDY_ENABLE_RAW_REQUEST=false`.

Every tool carries MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`) so clients can auto-approve reads and confirm deletes.

## Development

```bash
npm install
npm run inspect   # opens the MCP Inspector against the local server
```

## License

MIT
