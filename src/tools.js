import { z } from "zod";

// ---------------------------------------------------------------------------
// Shared schema fragments
// ---------------------------------------------------------------------------

const id = (what) => z.string().min(1).describe(what);

const pagination = (defaultLimit = 25) => ({
  page: z.number().int().min(1).optional().describe("Page number (default 1)"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe(`Items per page (default ${defaultLimit}, max 100)`),
  all: z
    .boolean()
    .optional()
    .describe("Fetch every page and return the merged result (ignores `page`; uses limit=100 unless set)"),
  maxPages: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Safety cap on pages fetched when `all` is true (default 20)"),
});

const isoDateTime = z
  .string()
  .describe("ISO 8601 date-time, e.g. 2026-01-31T18:00:00Z");

const hexColor = z
  .string()
  .regex(/^#?[0-9a-fA-F]{3,8}$/, "must be a hex color like #4A90E2")
  .describe("Hex color, e.g. #4A90E2 (requires Plus plan and theme='custom')");

const httpUrl = z
  .string()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), "must be an http or https URL");

const announcementThemes = [
  "default", "dark", "light", "primary", "success", "warning", "danger",
  "info", "purple", "teal", "pink", "orange", "custom",
];
const announcementPositions = ["top", "bottom", "push-content"];
const incidentStatuses = ["investigating", "identified", "monitoring", "resolved"];
const incidentSeverities = ["minor", "major", "critical"];
const docVisibility = ["private", "unlisted", "published"];
const logLevels = ["trace", "debug", "info", "warn", "error", "fatal"];

const announcementFields = {
  name: z.string().min(1).max(50).describe("Announcement name (max 50 chars)"),
  content: z.string().min(1).max(250).describe("Announcement content (max 250 chars)"),
  theme: z.enum(announcementThemes).describe("Theme. 'custom' requires Plus plan."),
  customColor: hexColor,
  customTextColor: hexColor,
  opacity: z.number().min(0).max(1).describe("Opacity 0-1 (requires Plus plan)"),
  position: z.enum(announcementPositions).describe("Where the bar is shown"),
  isActive: z.boolean().describe("Whether the announcement is active"),
  showOnce: z.boolean().describe("Show only once per visitor"),
  allowDismissal: z.boolean().describe("Allow visitors to dismiss it"),
  linkUrl: httpUrl.describe("Optional link URL (http/https)"),
  linkText: z.string().describe("Text for the link button"),
  startDate: isoDateTime.describe("When the announcement starts showing (ISO 8601)"),
  endDate: isoDateTime.describe("When the announcement stops showing (ISO 8601)"),
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const enc = encodeURIComponent;

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

function requireSomeField(args, keys) {
  if (!keys.some((k) => args[k] !== undefined)) {
    throw new Error(`Provide at least one field to update: ${keys.join(", ")}`);
  }
}

/** Finds the array-valued key in a paginated response ({ success, <items>: [], pagination }). */
function itemsKey(data) {
  if (!data || typeof data !== "object") return undefined;
  return Object.keys(data).find((k) => k !== "pagination" && Array.isArray(data[k]));
}

/** GET a paginated list endpoint, optionally walking every page. */
async function listRequest(client, path, args, extraQuery = {}) {
  const { all, maxPages = 20 } = args;
  if (!all) {
    return client.request({
      method: "GET",
      path,
      query: { ...extraQuery, page: args.page, limit: args.limit },
    });
  }

  const limit = args.limit ?? 100;
  let page = 1;
  let first;
  let merged = [];
  let key;
  let last;
  for (; page <= maxPages; page++) {
    last = await client.request({ method: "GET", path, query: { ...extraQuery, page, limit } });
    const data = last.data;
    if (!first) first = data;
    key = key || itemsKey(data);
    const items = key ? data[key] : [];
    merged = merged.concat(items);
    const totalPages = data?.pagination?.totalPages;
    if (!items.length || (totalPages !== undefined && page >= totalPages) || items.length < limit) break;
  }

  const total = first?.pagination?.total;
  const truncated = total !== undefined ? merged.length < total : page > maxPages;
  return {
    status: last.status,
    rateLimit: last.rateLimit,
    data: {
      ...(first && typeof first === "object" ? first : {}),
      ...(key ? { [key]: merged } : {}),
      pagination: {
        ...(first?.pagination || {}),
        fetchedPages: Math.min(page, maxPages),
        fetchedItems: merged.length,
        truncated,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Tool definitions
// kind: "read" | "write" | "destructive"
// auth: "apiKey" | "agent" | "none"
// ---------------------------------------------------------------------------

export const tools = [
  // ------------------------------------------------------------------ Announce (public)
  {
    name: "layeredy_get_active_announcement",
    title: "Get active announcement (public)",
    description:
      "Get the currently active announcement for a Layeredy user or team, as served to the embed widget. Public endpoint — no API key needed. Use 'team_' prefix for team IDs.",
    kind: "read",
    auth: "none",
    inputSchema: {
      userId: id("User ID (usr_...) or Team ID (team_...)"),
    },
    handler: (c, a) =>
      c.request({ method: "GET", path: `/api/announcement/${enc(a.userId)}`, auth: "none" }),
  },
  {
    name: "layeredy_track_announcement_view",
    title: "Track announcement view",
    description:
      "Record a view event for an announcement (analytics). Public endpoint. Mostly useful for testing embeds — this affects your analytics numbers.",
    kind: "write",
    auth: "none",
    inputSchema: {
      announcementId: id("Announcement ID"),
      userId: z.string().optional().describe("Owner user/team ID (optional)"),
    },
    handler: (c, a) =>
      c.request({
        method: "POST",
        path: "/api/analytics/view",
        auth: "none",
        body: pick(a, ["announcementId", "userId"]),
      }),
  },
  {
    name: "layeredy_track_announcement_click",
    title: "Track announcement click",
    description:
      "Record a link-click event for an announcement (analytics). Public endpoint. Affects your analytics numbers.",
    kind: "write",
    auth: "none",
    inputSchema: {
      announcementId: id("Announcement ID"),
      userId: z.string().optional().describe("Owner user/team ID (optional)"),
    },
    handler: (c, a) =>
      c.request({
        method: "POST",
        path: "/api/analytics/click",
        auth: "none",
        body: pick(a, ["announcementId", "userId"]),
      }),
  },

  // ------------------------------------------------------------------ Announce (Edit API)
  {
    name: "layeredy_list_announcements",
    title: "List announcements",
    description: "List announcements for the authenticated user/team (paginated). Requires an API key.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { ...pagination(25) },
    handler: (c, a) => listRequest(c, "/api/v2/announcements", a),
  },
  {
    name: "layeredy_create_announcement",
    title: "Create announcement",
    description:
      "Create a new announcement bar. Requires 'announce:create'. Custom colors/opacity need the Plus plan and theme='custom'.",
    kind: "write",
    auth: "apiKey",
    inputSchema: {
      name: announcementFields.name,
      content: announcementFields.content,
      theme: announcementFields.theme.optional(),
      customColor: announcementFields.customColor.optional(),
      customTextColor: announcementFields.customTextColor.optional(),
      opacity: announcementFields.opacity.optional(),
      position: announcementFields.position.optional(),
      isActive: announcementFields.isActive.optional(),
      showOnce: announcementFields.showOnce.optional(),
      allowDismissal: announcementFields.allowDismissal.optional(),
      linkUrl: announcementFields.linkUrl.optional(),
      linkText: announcementFields.linkText.optional(),
      startDate: announcementFields.startDate.optional(),
      endDate: announcementFields.endDate.optional(),
    },
    handler: (c, a) =>
      c.request({ method: "POST", path: "/api/v2/announcements", body: pick(a, Object.keys(announcementFields)) }),
  },
  {
    name: "layeredy_update_announcement",
    title: "Update announcement",
    description:
      "Update an existing announcement. Only the fields you pass are changed. Requires 'announce:edit'.",
    kind: "write",
    idempotent: true,
    auth: "apiKey",
    inputSchema: {
      id: id("Announcement ID"),
      ...Object.fromEntries(Object.entries(announcementFields).map(([k, v]) => [k, v.optional()])),
    },
    handler: (c, a) => {
      const keys = Object.keys(announcementFields);
      requireSomeField(a, keys);
      return c.request({ method: "PUT", path: `/api/v2/announcements/${enc(a.id)}`, body: pick(a, keys) });
    },
  },
  {
    name: "layeredy_delete_announcement",
    title: "Delete announcement",
    description: "Soft-delete an announcement (marked deleted, not permanently removed). Requires 'announce:delete'.",
    kind: "destructive",
    auth: "apiKey",
    inputSchema: { id: id("Announcement ID") },
    handler: (c, a) => c.request({ method: "DELETE", path: `/api/v2/announcements/${enc(a.id)}` }),
  },

  // ------------------------------------------------------------------ Status (public)
  {
    name: "layeredy_get_status_page",
    title: "Get status page (public)",
    description: "Get status page information/widget data for a public status page. No API key needed.",
    kind: "read",
    auth: "none",
    inputSchema: { statusPageId: id("Status page ID") },
    handler: (c, a) =>
      c.request({ method: "GET", path: `/api/status/${enc(a.statusPageId)}`, auth: "none" }),
  },
  {
    name: "layeredy_list_status_page_monitors",
    title: "List status page monitors (public)",
    description:
      "List the monitors shown on a public status page with each one's current status (UP, DOWN, MAINTENANCE, PAUSED, UNKNOWN). No API key needed.",
    kind: "read",
    auth: "none",
    inputSchema: { statusPageId: id("Status page ID") },
    handler: (c, a) =>
      c.request({ method: "GET", path: `/api/uptime-monitors/${enc(a.statusPageId)}`, auth: "none" }),
  },

  // ------------------------------------------------------------------ Docs (public)
  {
    name: "layeredy_list_public_docs_pages",
    title: "List published docs pages (public)",
    description:
      "List all published pages for a public Layeredy documentation project (served from page.lyrdy.co). No API key needed.",
    kind: "read",
    auth: "none",
    inputSchema: { path: id("Documentation project path/slug") },
    handler: (c, a) =>
      c.request({ method: "GET", path: `/api/docs/public/${enc(a.path)}/pages`, auth: "none", host: "docs" }),
  },
  {
    name: "layeredy_search_public_docs",
    title: "Search published docs (public)",
    description: "Full-text search a public Layeredy documentation project. No API key needed.",
    kind: "read",
    auth: "none",
    inputSchema: {
      path: id("Documentation project path/slug"),
      q: z.string().min(1).describe("Search query"),
    },
    handler: (c, a) =>
      c.request({
        method: "GET",
        path: `/api/docs/public/${enc(a.path)}/search`,
        query: { q: a.q },
        auth: "none",
        host: "docs",
      }),
  },

  // ------------------------------------------------------------------ Uptime (Edit API)
  {
    name: "layeredy_list_uptime_monitors",
    title: "List uptime monitors",
    description: "List uptime monitors for the authenticated user/team. Requires 'uptime:read' (Lite plan+).",
    kind: "read",
    auth: "apiKey",
    inputSchema: { ...pagination(25) },
    handler: (c, a) => listRequest(c, "/api/v2/uptime/monitors", a),
  },
  {
    name: "layeredy_get_uptime_monitor",
    title: "Get uptime monitor",
    description: "Get a single uptime monitor by ID. Requires 'uptime:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { id: id("Monitor ID") },
    handler: (c, a) => c.request({ method: "GET", path: `/api/v2/uptime/monitors/${enc(a.id)}` }),
  },
  {
    name: "layeredy_list_uptime_incidents",
    title: "List uptime incidents",
    description:
      "List uptime incidents, optionally filtered by status. Requires 'uptime:read'. Tip: status='investigating' shows what's currently broken.",
    kind: "read",
    auth: "apiKey",
    inputSchema: {
      status: z.enum(incidentStatuses).optional().describe("Filter by incident status"),
      ...pagination(25),
    },
    handler: (c, a) => listRequest(c, "/api/v2/uptime/incidents", a, { status: a.status }),
  },
  {
    name: "layeredy_get_uptime_incident",
    title: "Get uptime incident",
    description: "Get a single uptime incident by ID. Requires 'uptime:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { id: id("Incident ID") },
    handler: (c, a) => c.request({ method: "GET", path: `/api/v2/uptime/incidents/${enc(a.id)}` }),
  },
  {
    name: "layeredy_update_uptime_incident",
    title: "Update uptime incident",
    description:
      "Update an incident's status and/or severity. Setting status='resolved' auto-sets resolvedAt. Requires 'uptime:write'.",
    kind: "write",
    idempotent: true,
    auth: "apiKey",
    inputSchema: {
      id: id("Incident ID"),
      status: z.enum(incidentStatuses).optional().describe("New incident status"),
      severity: z.enum(incidentSeverities).optional().describe("New severity"),
    },
    handler: (c, a) => {
      requireSomeField(a, ["status", "severity"]);
      return c.request({
        method: "PATCH",
        path: `/api/v2/uptime/incidents/${enc(a.id)}`,
        body: pick(a, ["status", "severity"]),
      });
    },
  },

  // ------------------------------------------------------------------ Docs (Edit API)
  {
    name: "layeredy_list_docs_projects",
    title: "List docs projects",
    description: "List documentation projects for the authenticated user/team. Requires 'docs:read' (Lite plan+).",
    kind: "read",
    auth: "apiKey",
    inputSchema: { ...pagination(25) },
    handler: (c, a) => listRequest(c, "/api/v2/docs/projects", a),
  },
  {
    name: "layeredy_get_docs_project",
    title: "Get docs project",
    description: "Get a documentation project by ID. Requires 'docs:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { id: id("Docs project ID") },
    handler: (c, a) => c.request({ method: "GET", path: `/api/v2/docs/projects/${enc(a.id)}` }),
  },
  {
    name: "layeredy_list_docs_pages",
    title: "List docs pages",
    description: "List pages in a documentation project (without full content). Requires 'docs:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { projectId: id("Docs project ID"), ...pagination(50) },
    handler: (c, a) => listRequest(c, `/api/v2/docs/projects/${enc(a.projectId)}/pages`, a),
  },
  {
    name: "layeredy_get_docs_page",
    title: "Get docs page",
    description: "Get a documentation page including its full Markdown content. Requires 'docs:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { projectId: id("Docs project ID"), pageId: id("Page ID") },
    handler: (c, a) =>
      c.request({
        method: "GET",
        path: `/api/v2/docs/projects/${enc(a.projectId)}/pages/${enc(a.pageId)}`,
      }),
  },
  {
    name: "layeredy_update_docs_page",
    title: "Update docs page",
    description:
      "Update a documentation page's title, Markdown content, visibility, or SEO meta fields. Only passed fields change. Script tags are stripped server-side. Requires 'docs:write'.",
    kind: "write",
    idempotent: true,
    auth: "apiKey",
    inputSchema: {
      projectId: id("Docs project ID"),
      pageId: id("Page ID"),
      title: z.string().max(255).optional().describe("Page title"),
      content: z.string().optional().describe("Full page content in Markdown (replaces existing content)"),
      visibility: z.enum(docVisibility).optional().describe("Page visibility"),
      metaDescription: z.string().max(500).optional().describe("SEO meta description"),
      metaKeywords: z.string().max(500).optional().describe("SEO meta keywords"),
    },
    handler: (c, a) => {
      const keys = ["title", "content", "visibility", "metaDescription", "metaKeywords"];
      requireSomeField(a, keys);
      return c.request({
        method: "PUT",
        path: `/api/v2/docs/projects/${enc(a.projectId)}/pages/${enc(a.pageId)}`,
        body: pick(a, keys),
      });
    },
  },

  // ------------------------------------------------------------------ Links (Edit API)
  {
    name: "layeredy_list_link_projects",
    title: "List link projects",
    description: "List short-link projects for the authenticated user/team. Requires 'links:read' (Lite plan+).",
    kind: "read",
    auth: "apiKey",
    inputSchema: { ...pagination(25) },
    handler: (c, a) => listRequest(c, "/api/v2/links/projects", a),
  },
  {
    name: "layeredy_get_link_project",
    title: "Get link project",
    description: "Get a short-link project by ID. Requires 'links:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { id: id("Link project ID") },
    handler: (c, a) => c.request({ method: "GET", path: `/api/v2/links/projects/${enc(a.id)}` }),
  },
  {
    name: "layeredy_list_links",
    title: "List links",
    description: "List short links in a project, including click counts. Requires 'links:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { projectId: id("Link project ID"), ...pagination(50) },
    handler: (c, a) => listRequest(c, `/api/v2/links/projects/${enc(a.projectId)}/links`, a),
  },
  {
    name: "layeredy_create_link",
    title: "Create short link",
    description: "Create a new short link in a project. Requires 'links:write'.",
    kind: "write",
    auth: "apiKey",
    inputSchema: {
      projectId: id("Link project ID"),
      slug: z
        .string()
        .min(1)
        .max(255)
        .regex(/^[A-Za-z0-9_-]+$/, "letters, numbers, hyphens and underscores only")
        .describe("URL slug (letters, numbers, hyphens, underscores)"),
      destinationUrl: httpUrl.describe("Destination URL (http/https)"),
      title: z.string().max(255).optional().describe("Optional display title"),
      expiresAt: isoDateTime.optional().describe("Optional expiry (ISO 8601)"),
    },
    handler: (c, a) =>
      c.request({
        method: "POST",
        path: `/api/v2/links/projects/${enc(a.projectId)}/links`,
        body: pick(a, ["slug", "destinationUrl", "title", "expiresAt"]),
      }),
  },
  {
    name: "layeredy_update_link",
    title: "Update short link",
    description:
      "Update a short link's destination, title, enabled state, or expiry. Pass title/expiresAt as null to clear them. Requires 'links:write'.",
    kind: "write",
    idempotent: true,
    auth: "apiKey",
    inputSchema: {
      projectId: id("Link project ID"),
      linkId: id("Link ID"),
      destinationUrl: httpUrl.optional().describe("New destination URL (http/https)"),
      title: z.string().max(255).nullable().optional().describe("Display title (null clears it)"),
      enabled: z.boolean().optional().describe("Enable or disable the link"),
      expiresAt: isoDateTime.nullable().optional().describe("Expiry (ISO 8601); null removes expiry"),
    },
    handler: (c, a) => {
      const keys = ["destinationUrl", "title", "enabled", "expiresAt"];
      requireSomeField(a, keys);
      return c.request({
        method: "PUT",
        path: `/api/v2/links/projects/${enc(a.projectId)}/links/${enc(a.linkId)}`,
        body: pick(a, keys),
      });
    },
  },
  {
    name: "layeredy_delete_link",
    title: "Delete short link",
    description: "PERMANENTLY delete a short link. Cannot be undone. Requires 'links:delete'.",
    kind: "destructive",
    auth: "apiKey",
    inputSchema: { projectId: id("Link project ID"), linkId: id("Link ID") },
    handler: (c, a) =>
      c.request({
        method: "DELETE",
        path: `/api/v2/links/projects/${enc(a.projectId)}/links/${enc(a.linkId)}`,
      }),
  },

  // ------------------------------------------------------------------ Agent endpoints
  {
    name: "layeredy_ingest_server_metrics",
    title: "Ingest server metrics sample",
    description:
      "Push one host-metrics sample as a Layeredy server agent would. Authenticated with the per-install server token (LAYEREDY_AGENT_TOKEN or `token`), NOT an API key. Rate limited to 1 accepted request per 55s per token. Requires a plan with Server Monitoring.",
    kind: "write",
    auth: "agent",
    agent: true,
    inputSchema: {
      token: z.string().optional().describe("Per-install server token (overrides LAYEREDY_AGENT_TOKEN)"),
      cpuUsagePercent: z.number().min(0).max(100).optional().describe("CPU usage 0-100"),
      memoryUsedBytes: z.number().int().min(0).optional(),
      memoryTotalBytes: z.number().int().min(0).optional(),
      diskUsedBytes: z.number().int().min(0).optional(),
      diskTotalBytes: z.number().int().min(0).optional(),
      uptimeSeconds: z.number().int().min(0).optional(),
      os: z.string().max(128).optional().describe("OS description"),
      hostname: z.string().max(255).optional(),
      agentVersion: z.string().max(64).optional(),
      specs: z
        .object({
          cpuModel: z.string().optional(),
          cpuCores: z.number().int().min(0).optional(),
          ramTotalBytes: z.number().int().min(0).optional(),
          diskTotalBytes: z.number().int().min(0).optional(),
        })
        .optional()
        .describe("Static host specifications"),
    },
    handler: (c, a) => {
      const { token, ...body } = a;
      return c.request({
        method: "POST",
        path: "/api/servers/ingest",
        auth: "agent",
        agentToken: token,
        body,
      });
    },
  },
  {
    name: "layeredy_ingest_logs",
    title: "Ingest log lines",
    description:
      "Ship a batch of log lines (max 500, ≤1 MB) to a Layeredy log source. Authenticated with the per-source log token (LAYEREDY_AGENT_TOKEN or `token`), NOT an API key. Lines are re-redacted server-side. Requires a plan with Logs.",
    kind: "write",
    auth: "agent",
    agent: true,
    inputSchema: {
      token: z.string().optional().describe("Per-source log token (overrides LAYEREDY_AGENT_TOKEN)"),
      lines: z
        .array(
          z.object({
            timestamp: isoDateTime.optional().describe("Line timestamp; defaults to receive time"),
            level: z.enum(logLevels).optional().describe("Log level; defaults to info"),
            service: z.string().max(255).optional().describe("Logical service name"),
            message: z.string().describe("Log message"),
            attributes: z.record(z.any()).optional().describe("Structured attributes"),
          }),
        )
        .min(1)
        .max(500)
        .describe("Log lines (1-500)"),
    },
    handler: (c, a) =>
      c.request({
        method: "POST",
        path: "/api/logs/ingest",
        auth: "agent",
        agentToken: a.token,
        body: { lines: a.lines },
      }),
  },
  {
    name: "layeredy_get_log_ruleset",
    title: "Get log source redaction ruleset",
    description:
      "Fetch the compiled edge-redaction ruleset for the log source identified by the per-source log token. Read-only.",
    kind: "read",
    auth: "agent",
    agent: true,
    inputSchema: {
      token: z.string().optional().describe("Per-source log token (overrides LAYEREDY_AGENT_TOKEN)"),
    },
    handler: (c, a) =>
      c.request({ method: "GET", path: "/api/logs/ruleset", auth: "agent", agentToken: a.token }),
  },

  // ------------------------------------------------------------------ Convenience
  {
    name: "layeredy_get_uptime_overview",
    title: "Uptime overview",
    description:
      "One-shot summary: fetches all uptime monitors and all unresolved incidents, and returns counts by monitor status plus the open incidents. Requires 'uptime:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: {},
    handler: async (c) => {
      const [monitorsRes, incidentsRes] = await Promise.all([
        listRequest(c, "/api/v2/uptime/monitors", { all: true }),
        listRequest(c, "/api/v2/uptime/incidents", { all: true }),
      ]);
      const mKey = itemsKey(monitorsRes.data);
      const iKey = itemsKey(incidentsRes.data);
      const monitors = mKey ? monitorsRes.data[mKey] : [];
      const incidents = iKey ? incidentsRes.data[iKey] : [];
      const byStatus = {};
      for (const m of monitors) {
        const s = String(m?.status ?? m?.currentStatus ?? "UNKNOWN").toUpperCase();
        byStatus[s] = (byStatus[s] || 0) + 1;
      }
      const open = incidents.filter((i) => String(i?.status).toLowerCase() !== "resolved");
      return {
        status: 200,
        rateLimit: incidentsRes.rateLimit,
        data: {
          monitorCount: monitors.length,
          monitorsByStatus: byStatus,
          openIncidentCount: open.length,
          openIncidents: open,
          monitors,
        },
      };
    },
  },
];

/** Generic escape hatch for endpoints not (yet) covered by a dedicated tool. */
export const rawRequestTool = {
  name: "layeredy_api_request",
  title: "Raw Layeredy API request",
  description:
    "Call any Layeredy API endpoint directly (escape hatch for endpoints without a dedicated tool). Path must start with /api/. Uses the configured API key unless auth='none' or 'agent'.",
  kind: "destructive",
  auth: "apiKey",
  inputSchema: {
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).describe("HTTP method"),
    path: z
      .string()
      .regex(/^\/api\/[^\s]*$/, "must start with /api/")
      .refine((p) => !p.includes("..") && !p.includes("//"), "invalid path")
      .describe("API path, e.g. /api/v2/uptime/monitors"),
    query: z
      .record(z.union([z.string(), z.number(), z.boolean()]))
      .optional()
      .describe("Query string parameters"),
    body: z.any().optional().describe("JSON request body"),
    auth: z.enum(["apiKey", "agent", "none"]).optional().describe("Credential to send (default apiKey)"),
    host: z
      .enum(["app", "docs"])
      .optional()
      .describe("'app' = app.layeredy.com (default), 'docs' = page.lyrdy.co"),
    token: z.string().optional().describe("Agent token when auth='agent'"),
  },
  handler: (c, a) =>
    c.request({
      method: a.method,
      path: a.path,
      query: a.query,
      body: a.body,
      auth: a.auth ?? "apiKey",
      host: a.host ?? "app",
      agentToken: a.token,
    }),
};
