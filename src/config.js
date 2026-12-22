const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v ?? "").trim());

function stripSlash(url) {
  return String(url).replace(/\/+$/, "");
}

/**
 * Reads configuration from environment variables (and a couple of CLI flags).
 *
 *   LAYEREDY_API_KEY        API key (ldy_...) for the v2 Edit APIs
 *   LAYEREDY_AUTH_HEADER    "bearer" (default) or "x-api-key"
 *   LAYEREDY_AGENT_TOKEN    per-install / per-source agent token for ingest tools
 *   LAYEREDY_BASE_URL       default https://app.layeredy.com
 *   LAYEREDY_DOCS_BASE_URL  default https://page.lyrdy.co (public docs endpoints)
 *   LAYEREDY_READ_ONLY      if truthy, only read-only tools are registered
 *   LAYEREDY_ENABLE_AGENT_TOOLS  if truthy, registers server-metric/log ingest tools
 *   LAYEREDY_ENABLE_RAW_REQUEST  if falsy ("false"), hides the raw request tool
 *   LAYEREDY_TIMEOUT_MS     request timeout, default 30000
 */
export function loadConfig(argv = process.argv.slice(2), env = process.env) {
  const flags = new Set(argv);

  const authHeader = String(env.LAYEREDY_AUTH_HEADER || "bearer").toLowerCase();

  return {
    apiKey: env.LAYEREDY_API_KEY?.trim() || undefined,
    authHeader: authHeader === "x-api-key" ? "x-api-key" : "bearer",
    organizationId: env.LAYEREDY_ORGANIZATION_ID?.trim() || undefined,
    agentToken: env.LAYEREDY_AGENT_TOKEN?.trim() || undefined,
    baseUrl: stripSlash(env.LAYEREDY_BASE_URL || "https://app.layeredy.com"),
    docsBaseUrl: stripSlash(env.LAYEREDY_DOCS_BASE_URL || "https://page.lyrdy.co"),
    readOnly: flags.has("--read-only") || truthy(env.LAYEREDY_READ_ONLY),
    enableAgentTools:
      flags.has("--enable-agent-tools") ||
      truthy(env.LAYEREDY_ENABLE_AGENT_TOOLS) ||
      Boolean(env.LAYEREDY_AGENT_TOKEN?.trim()),
    enableRawRequest: env.LAYEREDY_ENABLE_RAW_REQUEST === undefined
      ? true
      : truthy(env.LAYEREDY_ENABLE_RAW_REQUEST),
    timeoutMs: Number.parseInt(env.LAYEREDY_TIMEOUT_MS || "30000", 10) || 30000,
  };
}
