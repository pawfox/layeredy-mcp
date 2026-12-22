import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { version } = require("../package.json");

export class LayeredyApiError extends Error {
  constructor(message, { status, body, method, url } = {}) {
    super(message);
    this.name = "LayeredyApiError";
    this.status = status;
    this.body = body;
    this.method = method;
    this.url = url;
  }
}

/**
 * Thin HTTP client for the Layeredy API.
 *
 * auth modes:
 *   "apiKey" — sends the configured API key (Bearer or X-API-Key)
 *   "agent"  — sends a per-install/per-source agent token as Bearer
 *   "none"   — public endpoint, no credentials
 */
export class LayeredyClient {
  constructor(config) {
    this.config = config;
  }

  withOrganization(organizationId) {
    return new LayeredyClient({ ...this.config, organizationId });
  }

  hostFor(host) {
    return host === "docs" ? this.config.docsBaseUrl : this.config.baseUrl;
  }

  buildUrl(path, query, host = "app") {
    const url = new URL(this.hostFor(host) + (path.startsWith("/") ? path : `/${path}`));
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === "") continue;
        url.searchParams.set(key, String(value));
      }
    }
    return url;
  }

  authHeaders(auth, agentToken) {
    if (auth === "apiKey") {
      const key = this.config.apiKey;
      if (!key) {
        throw new LayeredyApiError(
          "LAYEREDY_API_KEY is not set. Create an API key in the Layeredy dashboard and pass it to the MCP server via the LAYEREDY_API_KEY environment variable.",
        );
      }
      const headers =
        this.config.authHeader === "x-api-key"
          ? { "X-API-Key": key }
          : { Authorization: `Bearer ${key}` };
      if (this.config.organizationId) headers["X-Organization-Id"] = this.config.organizationId;
      return headers;
    }
    if (auth === "agent") {
      const token = agentToken || this.config.agentToken;
      if (!token) {
        throw new LayeredyApiError(
          "No agent token available. Pass `token` to the tool or set LAYEREDY_AGENT_TOKEN (this is the per-install/per-source agent token, not an API key).",
        );
      }
      return { Authorization: `Bearer ${token}` };
    }
    return {};
  }

  /**
   * @param {object} opts
   * @param {string} opts.method
   * @param {string} opts.path
   * @param {object} [opts.query]
   * @param {any}    [opts.body]
   * @param {"apiKey"|"agent"|"none"} [opts.auth]
   * @param {"app"|"docs"} [opts.host]
   * @param {string} [opts.agentToken]
   */
  async request({ method, path, query, body, auth = "apiKey", host = "app", agentToken }) {
    const url = this.buildUrl(path, query, host);
    const headers = {
      Accept: "application/json",
      "User-Agent": `layeredy-mcp/${version}`,
      ...this.authHeaders(auth, agentToken),
    };

    let payload;
    if (body !== undefined && method !== "GET" && method !== "DELETE") {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);

    let res;
    try {
      res = await fetch(url, { method, headers, body: payload, signal: controller.signal });
    } catch (err) {
      const reason = err?.name === "AbortError"
        ? `timed out after ${this.config.timeoutMs}ms`
        : err?.message || String(err);
      throw new LayeredyApiError(`Request to ${method} ${url.pathname} failed: ${reason}`, {
        method,
        url: url.toString(),
      });
    } finally {
      clearTimeout(timer);
    }

    const text = await res.text();
    let data = text;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        // keep raw text
      }
    } else {
      data = null;
    }

    const rateLimit = pickRateLimitHeaders(res.headers);

    if (!res.ok) {
      const detail =
        (data && typeof data === "object" && (data.error || data.message)) ||
        (typeof data === "string" && data.slice(0, 500)) ||
        res.statusText;
      throw new LayeredyApiError(
        `Layeredy API ${method} ${url.pathname} returned ${res.status}: ${
          typeof detail === "string" ? detail : JSON.stringify(detail)
        }${hintFor(res.status)}`,
        { status: res.status, body: data, method, url: url.toString() },
      );
    }

    return { status: res.status, data, rateLimit };
  }
}

function pickRateLimitHeaders(headers) {
  const out = {};
  for (const [k, v] of headers.entries()) {
    const key = k.toLowerCase();
    if (key.startsWith("x-ratelimit") || key.startsWith("ratelimit") || key === "retry-after") {
      out[key] = v;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function hintFor(status) {
  switch (status) {
    case 401:
      return " (check that LAYEREDY_API_KEY / the agent token is valid)";
    case 403:
      return " (the key may be missing the required permission scope, or your plan doesn't include this feature)";
    case 404:
      return " (resource not found — double-check the ID)";
    case 429:
      return " (rate limited — see https://docs.layeredy.com/api-limits)";
    default:
      return "";
  }
}
