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
const maintenanceStatuses = ["scheduled", "in_progress", "completed", "cancelled"];
const inventoryKinds = ["containers", "services", "packages", "hardware", "storage", "security"];
const webhookEvents = ["monitor.status_changed", "incident.updated", "maintenance.updated"];
const logLevels = ["trace", "debug", "info", "warn", "error", "fatal"];

const eventFields = {
  title: z.string().min(1).max(255).describe("Title (max 255 chars)"),
  description: z.string().max(10000).nullable().describe("Description (max 10000 chars)"),
  hidden: z.boolean().describe("Hide it from public view"),
  affectedMonitors: z
    .array(z.string().regex(/^mon_[a-f0-9]{24}$/, "must be a monitor ID like mon_<24 hex chars>"))
    .max(100)
    .describe("IDs of affected monitors (max 100)"),
};

const maintenanceFields = {
  ...eventFields,
  scheduledStart: isoDateTime.describe("Scheduled start (ISO 8601)"),
  scheduledEnd: isoDateTime.describe("Scheduled end (ISO 8601)"),
  notifyUsers: z.boolean().describe("Notify users about the maintenance"),
  autoStart: z.boolean().describe("Start the maintenance automatically at the scheduled time"),
};

const componentFields = {
  name: z.string().min(1).max(255).describe("Component name"),
  description: z.string().max(512).nullable().describe("Component description (max 512 chars)"),
  monitorIds: z.array(z.string()).max(500).describe("IDs of the monitors in this component (max 500)"),
  serverIds: z.array(z.string()).max(500).describe("IDs of the servers in this component (max 500)"),
};

const webhookEventList = z
  .array(z.enum(webhookEvents))
  .min(1)
  .max(3)
  .describe("Events to deliver");

export const organizationIdSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,64}$/, "must be a valid organization ID")
  .optional()
  .describe(
    "Organization to act in when using a global key (ldg_...). Omit for LAYEREDY_ORGANIZATION_ID or the key's default workspace.",
  );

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
    name: "layeredy_get_announcement",
    title: "Get announcement",
    description:
      "Get a single announcement by ID. Requires 'announce:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { id: id("Announcement ID") },
    handler: (c, a) =>
      c.request({ method: "GET", path: `/api/v2/announcements/${enc(a.id)}` }),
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
    name: "layeredy_create_uptime_monitor",
    title: "Create uptime monitor",
    description:
      "Create an uptime monitor. Requires 'uptime:write'.",
    kind: "write",
    auth: "apiKey",
    inputSchema: {
      name: z.string().min(1).describe("Monitor name"),
      type: z.string().min(1).describe("Monitor type, e.g. http, ping or tcp"),
      target: z.string().min(1).describe("What to check, e.g. a URL or host"),
      intervalSeconds: z.number().int().min(1).describe("Seconds between checks"),
      description: z.string().optional().describe("Monitor description"),
    },
    handler: (c, a) =>
      c.request({
        method: "POST",
        path: "/api/v2/uptime/monitors",
        body: pick(a, ["name", "type", "target", "intervalSeconds", "description"]),
      }),
  },
  {
    name: "layeredy_update_uptime_monitor",
    title: "Update uptime monitor",
    description:
      "Update an uptime monitor. Only passed fields change. Set enabled=false to pause it or enabled=true to resume it. Requires 'uptime:write'.",
    kind: "write",
    idempotent: true,
    auth: "apiKey",
    inputSchema: {
      id: id("Monitor ID"),
      name: z.string().min(1).optional().describe("Monitor name"),
      description: z.string().optional().describe("Monitor description"),
      target: z.string().min(1).optional().describe("What to check, e.g. a URL or host"),
      intervalSeconds: z.number().int().min(1).optional().describe("Seconds between checks"),
      enabled: z.boolean().optional().describe("false pauses the monitor, true resumes it"),
    },
    handler: (c, a) => {
      const keys = ["name", "description", "target", "intervalSeconds", "enabled"];
      requireSomeField(a, keys);
      return c.request({ method: "PATCH", path: `/api/v2/uptime/monitors/${enc(a.id)}`, body: pick(a, keys) });
    },
  },
  {
    name: "layeredy_list_monitor_checks",
    title: "List monitor checks",
    description:
      "List recent check results for an uptime monitor. Requires 'uptime:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { id: id("Monitor ID"), ...pagination(25) },
    handler: (c, a) => listRequest(c, `/api/v2/uptime/monitors/${enc(a.id)}/checks`, a),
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
  {
    name: "layeredy_create_uptime_incident",
    title: "Create uptime incident",
    description:
      "Open a new incident. It may be visible on public status pages unless hidden=true. Requires 'uptime:write'.",
    kind: "write",
    auth: "apiKey",
    inputSchema: {
      title: eventFields.title,
      description: eventFields.description.optional(),
      severity: z.enum(incidentSeverities).optional().describe("Incident severity"),
      hidden: eventFields.hidden.optional(),
      affectedMonitors: eventFields.affectedMonitors.optional(),
      startedAt: isoDateTime.optional().describe("When the incident started (ISO 8601)"),
    },
    handler: (c, a) =>
      c.request({
        method: "POST",
        path: "/api/v2/uptime/incidents",
        body: pick(a, ["title", "description", "severity", "hidden", "affectedMonitors", "startedAt"]),
      }),
  },
  {
    name: "layeredy_acknowledge_uptime_incident",
    title: "Acknowledge uptime incident",
    description:
      "Acknowledge an incident. Requires 'uptime:write'.",
    kind: "write",
    idempotent: true,
    auth: "apiKey",
    inputSchema: { id: id("Incident ID") },
    handler: (c, a) =>
      c.request({ method: "POST", path: `/api/v2/uptime/incidents/${enc(a.id)}/acknowledge` }),
  },
  {
    name: "layeredy_list_incident_updates",
    title: "List incident updates",
    description:
      "List the timeline updates of an incident. Requires 'uptime:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { id: id("Incident ID"), ...pagination(25) },
    handler: (c, a) => listRequest(c, `/api/v2/uptime/incidents/${enc(a.id)}/updates`, a),
  },
  {
    name: "layeredy_create_incident_update",
    title: "Publish incident update",
    description:
      "Publish a timeline update on an incident, optionally with a new incident status. Requires 'uptime:write'.",
    kind: "write",
    auth: "apiKey",
    inputSchema: {
      id: id("Incident ID"),
      message: z.string().min(1).max(10000).describe("Update message (max 10000 chars)"),
      status: z.enum(incidentStatuses).optional().describe("New incident status"),
    },
    handler: (c, a) =>
      c.request({
        method: "POST",
        path: `/api/v2/uptime/incidents/${enc(a.id)}/updates`,
        body: pick(a, ["message", "status"]),
      }),
  },
  {
    name: "layeredy_list_maintenance",
    title: "List maintenance windows",
    description:
      "List scheduled and past maintenance windows. Requires 'uptime:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { ...pagination(25) },
    handler: (c, a) => listRequest(c, "/api/v2/uptime/maintenance", a),
  },
  {
    name: "layeredy_get_maintenance",
    title: "Get maintenance window",
    description:
      "Get a maintenance window by ID. Requires 'uptime:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { id: id("Maintenance window ID") },
    handler: (c, a) =>
      c.request({ method: "GET", path: `/api/v2/uptime/maintenance/${enc(a.id)}` }),
  },
  {
    name: "layeredy_create_maintenance",
    title: "Schedule maintenance",
    description:
      "Schedule a maintenance window. Set notifyUsers explicitly to control whether users are notified. Requires 'uptime:write'.",
    kind: "write",
    auth: "apiKey",
    inputSchema: {
      title: maintenanceFields.title,
      scheduledStart: maintenanceFields.scheduledStart,
      scheduledEnd: maintenanceFields.scheduledEnd,
      description: maintenanceFields.description.optional(),
      hidden: maintenanceFields.hidden.optional(),
      affectedMonitors: maintenanceFields.affectedMonitors.optional(),
      notifyUsers: maintenanceFields.notifyUsers.optional(),
      autoStart: maintenanceFields.autoStart.optional(),
    },
    handler: (c, a) =>
      c.request({
        method: "POST",
        path: "/api/v2/uptime/maintenance",
        body: pick(a, Object.keys(maintenanceFields)),
      }),
  },
  {
    name: "layeredy_update_maintenance",
    title: "Update maintenance window",
    description:
      "Update a maintenance window, or start, complete or cancel it through `status`. Only passed fields change. Requires 'uptime:write'.",
    kind: "write",
    idempotent: true,
    auth: "apiKey",
    inputSchema: {
      id: id("Maintenance window ID"),
      ...Object.fromEntries(Object.entries(maintenanceFields).map(([k, v]) => [k, v.optional()])),
      status: z.enum(maintenanceStatuses).optional().describe("New maintenance status"),
    },
    handler: (c, a) => {
      const keys = [...Object.keys(maintenanceFields), "status"];
      requireSomeField(a, keys);
      return c.request({ method: "PATCH", path: `/api/v2/uptime/maintenance/${enc(a.id)}`, body: pick(a, keys) });
    },
  },
  {
    name: "layeredy_list_status_pages",
    title: "List status pages",
    description:
      "List status pages in the workspace. Requires 'uptime:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { ...pagination(25) },
    handler: (c, a) => listRequest(c, "/api/v2/uptime/status-pages", a),
  },
  {
    name: "layeredy_get_status_page_details",
    title: "Get status page details",
    description:
      "Get a status page in the workspace by ID, through the authenticated API. Requires 'uptime:read'. For public widget data use layeredy_get_status_page.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { id: id("Status page ID") },
    handler: (c, a) =>
      c.request({ method: "GET", path: `/api/v2/uptime/status-pages/${enc(a.id)}` }),
  },
  {
    name: "layeredy_list_status_page_components",
    title: "List status page components",
    description:
      "List the components of a status page. Requires 'uptime:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { id: id("Status page ID") },
    handler: (c, a) =>
      c.request({ method: "GET", path: `/api/v2/uptime/status-pages/${enc(a.id)}/components` }),
  },
  {
    name: "layeredy_create_status_page_component",
    title: "Create status page component",
    description:
      "Add a component to a status page, optionally with monitors and servers attached. Requires 'uptime:write'.",
    kind: "write",
    auth: "apiKey",
    inputSchema: {
      id: id("Status page ID"),
      name: componentFields.name,
      description: componentFields.description.optional(),
      monitorIds: componentFields.monitorIds.optional(),
      serverIds: componentFields.serverIds.optional(),
    },
    handler: (c, a) =>
      c.request({
        method: "POST",
        path: `/api/v2/uptime/status-pages/${enc(a.id)}/components`,
        body: pick(a, Object.keys(componentFields)),
      }),
  },
  {
    name: "layeredy_update_status_page_component",
    title: "Update status page component",
    description:
      "Update a status page component's name, description, monitors, servers or position. Only passed fields change. Requires 'uptime:write'.",
    kind: "write",
    idempotent: true,
    auth: "apiKey",
    inputSchema: {
      id: id("Status page ID"),
      categoryId: id("Component (category) ID"),
      ...Object.fromEntries(Object.entries(componentFields).map(([k, v]) => [k, v.optional()])),
      position: z.number().int().min(0).optional().describe("Sort position, starting at 0"),
    },
    handler: (c, a) => {
      const keys = [...Object.keys(componentFields), "position"];
      requireSomeField(a, keys);
      return c.request({ method: "PATCH", path: `/api/v2/uptime/status-pages/${enc(a.id)}/components/${enc(a.categoryId)}`, body: pick(a, keys) });
    },
  },
  {
    name: "layeredy_delete_status_page_component",
    title: "Delete status page component",
    description:
      "Delete a component from a status page. Requires 'uptime:write'.",
    kind: "destructive",
    auth: "apiKey",
    inputSchema: { id: id("Status page ID"), categoryId: id("Component (category) ID") },
    handler: (c, a) =>
      c.request({ method: "DELETE", path: `/api/v2/uptime/status-pages/${enc(a.id)}/components/${enc(a.categoryId)}` }),
  },
  {
    name: "layeredy_list_servers",
    title: "List servers",
    description:
      "List monitored servers. Requires 'uptime:servers:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { ...pagination(25) },
    handler: (c, a) => listRequest(c, "/api/v2/uptime/servers", a),
  },
  {
    name: "layeredy_get_server",
    title: "Get server",
    description:
      "Get a monitored server by ID. Requires 'uptime:servers:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { id: id("Server ID") },
    handler: (c, a) =>
      c.request({ method: "GET", path: `/api/v2/uptime/servers/${enc(a.id)}` }),
  },
  {
    name: "layeredy_list_server_metrics",
    title: "List server metrics",
    description:
      "List metric samples for a server over a recent time window. Requires 'uptime:servers:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: {
      id: id("Server ID"),
      minutes: z.number().int().min(1).max(43200).optional().describe("Look-back window in minutes (default 60, max 43200 = 30 days)"),
      ...pagination(25),
    },
    handler: (c, a) => listRequest(c, `/api/v2/uptime/servers/${enc(a.id)}/metrics`, a, { minutes: a.minutes }),
  },
  {
    name: "layeredy_get_server_inventory",
    title: "Get server inventory",
    description:
      "Get the inventory snapshots reported by a server's agent, optionally for one kind. Requires 'uptime:servers:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: {
      id: id("Server ID"),
      kind: z.enum(inventoryKinds).optional().describe("Only return this kind of inventory"),
    },
    handler: (c, a) =>
      c.request({
        method: "GET",
        path: `/api/v2/uptime/servers/${enc(a.id)}/inventory`,
        query: { kind: a.kind },
      }),
  },
  {
    name: "layeredy_list_log_sources",
    title: "List log sources",
    description:
      "List log sources. Requires 'uptime:logs:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { ...pagination(25) },
    handler: (c, a) => listRequest(c, "/api/v2/uptime/logs/sources", a),
  },
  {
    name: "layeredy_get_log_source",
    title: "Get log source",
    description:
      "Get a log source by ID. Requires 'uptime:logs:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { id: id("Log source ID") },
    handler: (c, a) =>
      c.request({ method: "GET", path: `/api/v2/uptime/logs/sources/${enc(a.id)}` }),
  },
  {
    name: "layeredy_list_log_entries",
    title: "List log entries",
    description:
      "List log entries from a source over a recent time window, optionally filtered by level and service. Requires 'uptime:logs:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: {
      id: id("Log source ID"),
      minutes: z.number().int().min(1).max(20160).optional().describe("Look-back window in minutes (default 60, max 20160 = 14 days)"),
      level: z.enum(logLevels).optional().describe("Filter by log level"),
      service: z.string().max(255).optional().describe("Filter by service name"),
      ...pagination(25),
    },
    handler: (c, a) =>
      listRequest(c, `/api/v2/uptime/logs/sources/${enc(a.id)}/entries`, a, pick(a, ["minutes", "level", "service"])),
  },
  {
    name: "layeredy_list_webhooks",
    title: "List automation webhooks",
    description:
      "List automation webhooks. Requires 'uptime:webhooks:manage'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: {},
    handler: (c) => c.request({ method: "GET", path: "/api/v2/uptime/webhooks" }),
  },
  {
    name: "layeredy_create_webhook",
    title: "Create automation webhook",
    description:
      "Create an automation webhook. The response contains the signing secret, which is only returned once, so save it. Requires 'uptime:webhooks:manage'; in an organization you must be the owner.",
    kind: "write",
    auth: "apiKey",
    inputSchema: {
      url: httpUrl
        .refine((u) => u.length <= 2048, "must be at most 2048 characters")
        .describe("URL that receives the events (max 2048 chars)"),
      events: webhookEventList,
    },
    handler: (c, a) =>
      c.request({ method: "POST", path: "/api/v2/uptime/webhooks", body: pick(a, ["url", "events"]) }),
  },
  {
    name: "layeredy_update_webhook",
    title: "Update automation webhook",
    description:
      "Enable or disable an automation webhook, or replace its event list. The URL cannot be changed. Requires 'uptime:webhooks:manage'.",
    kind: "write",
    idempotent: true,
    auth: "apiKey",
    inputSchema: {
      id: id("Webhook ID"),
      enabled: z.boolean().optional().describe("Enable or disable the webhook"),
      events: webhookEventList.optional(),
    },
    handler: (c, a) => {
      const keys = ["enabled", "events"];
      requireSomeField(a, keys);
      return c.request({ method: "PATCH", path: `/api/v2/uptime/webhooks/${enc(a.id)}`, body: pick(a, keys) });
    },
  },
  {
    name: "layeredy_delete_webhook",
    title: "Delete automation webhook",
    description:
      "Delete an automation webhook. Requires 'uptime:webhooks:manage'.",
    kind: "destructive",
    auth: "apiKey",
    inputSchema: { id: id("Webhook ID") },
    handler: (c, a) =>
      c.request({ method: "DELETE", path: `/api/v2/uptime/webhooks/${enc(a.id)}` }),
  },
  {
    name: "layeredy_list_webhook_deliveries",
    title: "List webhook deliveries",
    description:
      "List delivery attempts for an automation webhook. Requires 'uptime:webhooks:manage'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { id: id("Webhook ID"), ...pagination(25) },
    handler: (c, a) => listRequest(c, `/api/v2/uptime/webhooks/${enc(a.id)}/deliveries`, a),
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
    name: "layeredy_list_docs_categories",
    title: "List docs categories",
    description:
      "List the categories of a documentation project. Use a category ID as docsCategoryId when creating a page. Requires 'docs:read'.",
    kind: "read",
    auth: "apiKey",
    inputSchema: { projectId: id("Docs project ID"), ...pagination(25) },
    handler: (c, a) => listRequest(c, `/api/v2/docs/projects/${enc(a.projectId)}/categories`, a),
  },
  {
    name: "layeredy_create_docs_page",
    title: "Create docs page",
    description:
      "Create a documentation page in a category. Requires 'docs:write'. Fails with 409 if the path already exists in the project.",
    kind: "write",
    auth: "apiKey",
    inputSchema: {
      projectId: id("Docs project ID"),
      docsCategoryId: id("Category ID (see layeredy_list_docs_categories)"),
      title: z.string().min(1).max(255).describe("Page title"),
      path: z
        .string()
        .regex(/^[a-zA-Z0-9-]{3,255}$/, "3-255 letters, numbers and hyphens only")
        .describe("URL path of the page (3-255 letters, numbers, hyphens)"),
      content: z.string().max(20000).optional().describe("Page content in Markdown (max 20000 chars)"),
      visibility: z.enum(docVisibility).optional().describe("Page visibility"),
      metaDescription: z.string().max(500).nullable().optional().describe("SEO meta description"),
      metaKeywords: z.string().max(500).nullable().optional().describe("SEO meta keywords"),
    },
    handler: (c, a) =>
      c.request({
        method: "POST",
        path: `/api/v2/docs/projects/${enc(a.projectId)}/pages`,
        body: pick(a, [
          "docsCategoryId",
          "title",
          "path",
          "content",
          "visibility",
          "metaDescription",
          "metaKeywords",
        ]),
      }),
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
      title: z.string().min(1).max(255).optional().describe("Page title"),
      content: z
        .string()
        .max(20000)
        .optional()
        .describe("Full page content in Markdown (replaces existing content, max 20000 chars)"),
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
  {
    name: "layeredy_delete_docs_page",
    title: "Delete docs page",
    description:
      "Delete a documentation page. Requires 'docs:write'.",
    kind: "destructive",
    auth: "apiKey",
    inputSchema: { projectId: id("Docs project ID"), pageId: id("Page ID") },
    handler: (c, a) =>
      c.request({ method: "DELETE", path: `/api/v2/docs/projects/${enc(a.projectId)}/pages/${enc(a.pageId)}` }),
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
    name: "layeredy_list_organizations",
    title: "List organizations",
    description:
      "List the organizations (workspaces) the API key can access. With a global key (ldg_...), pass a returned ID as `organizationId` to other tools to act in that workspace.",
    kind: "read",
    organizationScoped: false,
    auth: "apiKey",
    inputSchema: { ...pagination(25) },
    handler: (c, a) => listRequest(c, "/api/v2/organizations", a),
  },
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
        const s = String(m?.lastStatus ?? m?.status ?? m?.currentStatus ?? "UNKNOWN").toUpperCase();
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
