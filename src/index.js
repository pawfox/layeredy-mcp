import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { loadConfig } from "./config.js";
import { LayeredyClient, LayeredyApiError } from "./client.js";
import { tools, rawRequestTool, organizationIdSchema } from "./tools.js";

const require = createRequire(import.meta.url);
const { version } = require("../package.json");

function annotationsFor(tool) {
  const readOnly = tool.kind === "read";
  return {
    title: tool.title,
    readOnlyHint: readOnly,
    destructiveHint: tool.kind === "destructive",
    idempotentHint: readOnly || Boolean(tool.idempotent),
    openWorldHint: true,
  };
}

function formatResult(result) {
  const payload =
    result && typeof result === "object" && "data" in result
      ? result.rateLimit
        ? { ...wrap(result.data), _rateLimit: result.rateLimit }
        : result.data
      : result;
  const text =
    typeof payload === "string" ? payload : JSON.stringify(payload ?? { success: true }, null, 2);
  return { content: [{ type: "text", text }] };
}

function wrap(data) {
  return data && typeof data === "object" && !Array.isArray(data) ? data : { data };
}

function formatError(err) {
  const lines = [err instanceof LayeredyApiError ? err.message : `Error: ${err?.message || err}`];
  if (err instanceof LayeredyApiError && err.body && typeof err.body === "object") {
    lines.push(JSON.stringify(err.body, null, 2));
  }
  return { isError: true, content: [{ type: "text", text: lines.join("\n") }] };
}

function isOrganizationScoped(tool) {
  return tool.auth === "apiKey" && tool.organizationScoped !== false;
}

export function inputSchemaFor(tool) {
  return isOrganizationScoped(tool)
    ? { ...tool.inputSchema, organizationId: organizationIdSchema }
    : tool.inputSchema;
}

export function callTool(tool, client, args = {}) {
  if (!isOrganizationScoped(tool)) return tool.handler(client.withOrganization(undefined), args);
  const { organizationId, ...rest } = args;
  return tool.handler(organizationId ? client.withOrganization(organizationId) : client, rest);
}

export function selectTools(config) {
  let selected = tools.filter((t) => !t.agent || config.enableAgentTools);
  if (config.enableRawRequest) selected.push(rawRequestTool);
  if (config.readOnly) selected = selected.filter((t) => t.kind === "read");
  return selected;
}

export function createServer(config = loadConfig()) {
  const client = new LayeredyClient(config);
  const server = new McpServer(
    { name: "layeredy-mcp", version },
    {
      instructions: [
        "Tools for the Layeredy platform (announcement bars, uptime monitors, incidents & maintenance, documentation sites, short links, status pages, servers, logs and webhooks).",
        "Most tools need LAYEREDY_API_KEY; tools marked public work without it.",
        "List tools accept `all: true` to walk every page.",
        "With a global key (ldg_...), call layeredy_list_organizations and pass `organizationId` to pick a workspace.",
        "Ingest tools use a per-install/per-source agent token, not the API key.",
      ].join(" "),
    },
  );

  for (const tool of selectTools(config)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: inputSchemaFor(tool),
        annotations: annotationsFor(tool),
      },
      async (args) => {
        try {
          return formatResult(await callTool(tool, client, args ?? {}));
        } catch (err) {
          return formatError(err);
        }
      },
    );
  }

  return server;
}

export async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.error(`layeredy-mcp v${version} — MCP server for the Layeredy API (stdio)

Usage: npx -y layeredy-mcp [--read-only] [--enable-agent-tools]

Environment:
  LAYEREDY_API_KEY              API key (ldy_... or ldg_...) for authenticated tools
  LAYEREDY_ORGANIZATION_ID      default organization for a global (ldg_...) key
  LAYEREDY_AUTH_HEADER          bearer (default) | x-api-key
  LAYEREDY_AGENT_TOKEN          agent token for server-metric / log ingest tools
  LAYEREDY_BASE_URL             default https://app.layeredy.com
  LAYEREDY_DOCS_BASE_URL        default https://page.lyrdy.co
  LAYEREDY_READ_ONLY            true = only register read-only tools
  LAYEREDY_ENABLE_AGENT_TOOLS   true = register ingest tools (auto if token set)
  LAYEREDY_ENABLE_RAW_REQUEST   false = hide layeredy_api_request
  LAYEREDY_TIMEOUT_MS           request timeout (default 30000)`);
    return;
  }
  if (argv.includes("--version") || argv.includes("-v")) {
    console.error(version);
    return;
  }

  const config = loadConfig(argv);
  if (!config.apiKey) {
    console.error(
      "[layeredy-mcp] LAYEREDY_API_KEY is not set — only public tools will succeed.",
    );
  }

  const server = createServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[layeredy-mcp] v${version} ready (${selectTools(config).length} tools${config.readOnly ? ", read-only" : ""})`,
  );
}
