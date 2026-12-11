# PulseWatch Frontend–Backend Integration Assessment

**Activity:** 4 — Integration Architecture
**Status:** Proposed integration design only. **Nothing in this document is implemented yet.**
**Source documents:** `ENGINEERING_ASSESSMENT.md` (Activity 1), `DATABASE_DESIGN.md` (Activity 2), `BACKEND_MONITORING_ASSESSMENT.md` (Activity 3)
**Repository state:** Documentation only; no React application, Node/Express server, MongoDB configuration, API client, WebSocket/SSE implementation, environment files, or automated integration tests exist yet.

---

## 0. Executive summary

PulseWatch should use **REST as the deterministic source of truth** and a live-update transport only as an incremental optimization:

1. The React application loads Monitors, dashboard summary, statistics, incidents, and PingLog history through the Activity 3 API contracts.
2. The backend calculates state counts, uptime, response-time averages, and recent-failure counts. The frontend formats values, derives display state such as **Paused**, formats timestamps/durations, and prepares chart-ready series without changing their meaning.
3. For MVP live updates, use **Socket.IO** after persistence, consistent with Activities 1 and 3. A single app-level connection patches the affected Monitor in server-state cache, then confirms server state through REST when needed.
4. If Socket.IO is unavailable, the client falls back to bounded REST polling. It must not assume missed socket events can be replayed.
5. `monitor:status` events update Monitor cards, cached latest-check fields, dashboard counts after a confirmed state transition, recent activity, and incident views. Full history is fetched through REST rather than pushed as an unbounded stream.
6. Monitor management uses server-confirmed mutations. Optimistic updates are acceptable only for reversible, idempotent intent such as pause/resume; create/edit/delete should normally wait for the server response. Delete behavior remains blocked by unresolved D3.
7. The frontend never bypasses backend authorization. Route guards improve navigation but are not security boundaries. REST and socket authorization must be enforced server-side under D1.
8. CORS is restricted to configured dashboard origins, credentials and tokens are handled according to the eventual D1 session/token design, and all public traffic uses HTTPS/WSS.
9. A simple responsive interface is sufficient for MVP. It needs consistent overview, monitor list/management, and detail screens—not a finalized visual theme.

The transport decision in this assessment is a **working recommendation**, not an approval. Socket.IO’s scaling and authentication implications remain part of the unresolved real-time decision in §14.

---

## 1. Source hierarchy, scope, and current state

### 1.1 Source hierarchy

| Topic | Authoritative source |
|-------|----------------------|
| Product scope, original dashboard concepts, 8-phase roadmap | Activity 1, `ENGINEERING_ASSESSMENT.md` |
| Collection fields, validation rules, indexes, pagination, query patterns, retention | Activity 2, `DATABASE_DESIGN.md` |
| Monitoring lifecycle, scheduler, SSRF execution policy, failure policy, API routes/contracts, persistence ordering | Activity 3, `BACKEND_MONITORING_ASSESSMENT.md` |
| Frontend structure, communication patterns, UX, integration workflows, browser security/testing | This Activity 4 assessment |
| Unresolved decisions | §14 of this document, preserving Activity 2 §10.6 and Activity 3 §12 |

Where Activity 1 gives an early sketch and later documents refine it, the later refinement governs. Notable refinements:

- REST endpoints and response semantics now follow Activity 3 §9.
- The Monitor document includes cached telemetry fields from Activity 2.
- `currentStatus` is thresholded by Activity 3’s N=3/M=1 policy; one failed check does not necessarily mean the cached badge is **Down**.
- Socket.IO remains the working MVP live transport, with REST polling as fallback. SSE remains a documented migration alternative.
- The DELETE contract is still conditional on D3 and is not treated as settled.

### 1.2 Verified repository state

| Area | Current state |
|------|---------------|
| Engineering documentation | Present: Activities 1–3 assessments and a placeholder README |
| React source, routes, components, styles | Missing |
| Node.js/Express/Mongoose manifests and dependencies | Missing |
| API client, query/mutation layer, socket client | Missing |
| Environment configuration | Missing |
| Authentication/session/token handling | Missing; D1 unresolved |
| Frontend/backend/CORS configuration | Missing |
| Integration/E2E/accessibility tests | Missing |
| Production build or deployment configuration | Missing |

Every component in §12 is therefore **Missing**, even where its interface has now been specified.

### 1.3 Objective and non-goals

This assessment defines:

- React application structure, routing, layout, state, and service boundaries;
- dashboard data ownership and calculation responsibilities;
- integration with every Activity 3 endpoint;
- REST validation, errors, pagination, filtering, sorting, and API-client behavior;
- polling, WebSocket/Socket.IO, and SSE suitability and migration;
- complete Monitor management workflows;
- responsive, accessible MVP UI/UX states;
- D1-dependent authentication and authorization integration;
- browser/API/socket security controls;
- component, integration, E2E, consistency, real-time, auth, error-state, and responsive testing;
- gaps, unresolved decisions, and an ordered implementation roadmap.

Non-goals for MVP integration:

- alert delivery by email/SMS/webhook/chat;
- a public multi-user SaaS account system unless D1 chooses it;
- offline mutation queues;
- browser push notifications;
- manual “run check now” actions;
- WebSocket command channels for Monitor mutations;
- native mobile applications;
- a finalized brand/theme/design system.

---

## 2. Frontend architecture

### 2.1 Architecture principles

1. **Pages orchestrate; components present.** Route pages compose feature components and hooks. Primitive components do not call APIs directly.
2. **Server state is not duplicated in component state.** Monitor lists, details, statistics, history, and dashboard summaries belong to a server-state cache supplied by REST and patched by validated live events.
3. **One typed API boundary.** All HTTP requests pass through a shared API client with base-URL configuration, credential handling, abort support, status mapping, and sanitized error normalization.
4. **One live transport connection.** Socket.IO is created once at application/provider level. Components subscribe through hooks and clean up listeners on unmount.
5. **Derived display state stays explicit.** The frontend derives **Paused** from `isActive: false`; it does not invent stored statuses or recompute authoritative uptime from partial client data.
6. **Every asynchronous view has four states.** Loading/skeleton, populated, empty, and error must be designed for each data-dependent surface.
7. **Forms mirror server rules for responsiveness only.** Backend semantic, duplicate, SSRF, and authorization validation remains authoritative.
8. **No secrets in frontend environment variables.** Frontend env values are public configuration such as API/socket base URLs, never database credentials or signing secrets.

### 2.2 Proposed folder structure

The following structure preserves Activity 1’s page/component/hook/service separation while making ownership clearer. File extensions and build tooling are implementation choices; the boundaries are the architectural requirement.

```text
client/
  index.html
  src/
    app/
      App.jsx                 Application shell composition
      routes.jsx              Route definitions and route guards
      providers.jsx           Query, live-transport, auth, and notification providers
    config/
      env.js                  Public frontend configuration validation
    services/
      apiClient.js            Shared fetch/transport, auth injection, timeouts, errors
      monitorApi.js           Monitor CRUD/activation endpoints
      dashboardApi.js         Dashboard summary endpoint
      statisticsApi.js        Monitor statistics endpoint
      historyApi.js           PingLog history endpoint
      realtime.js             Socket.IO connection lifecycle and event subscription
    hooks/
      useMonitors.js          Monitor list/detail queries and mutations
      useDashboardSummary.js  Dashboard summary query and event invalidation
      useMonitorStats.js      Statistics query by validated window
      useMonitorLogs.js       Keyset history/infinite or paged fetching
      useIncidents.js         Derived or API-backed incident presentation data
      useRealtimeStatus.js    Subscribes to monitor:status and patch logic
      useMonitorForm.js       Form state and client validation
    pages/
      OverviewPage.jsx        KPI summary, status counts, recent activity/incidents
      MonitorsPage.jsx        Monitor list, filters, management actions
      MonitorDetailPage.jsx   Configuration, stats, charts, history, incidents
      MonitorFormPage.jsx     Create/edit Monitor (or modal route equivalent)
      SettingsPage.jsx        Non-secret integration preferences only
      NotFoundPage.jsx        Unknown route handling
      UnauthorizedPage.jsx    Auth-required/forbidden recovery surface, if D1 needs it
    components/
      layout/
        AppShell.jsx
        Header.jsx
        Navigation.jsx
        ConnectionStatus.jsx
      monitors/
        MonitorCard.jsx
        MonitorTable.jsx
        MonitorForm.jsx
        MonitorActions.jsx
        StatusBadge.jsx
        LastChecked.jsx
      dashboard/
        SummaryCards.jsx
        StatusDistribution.jsx
        RecentActivity.jsx
        RecentIncidents.jsx
      charts/
        ResponseTimeChart.jsx
        UptimeBar.jsx
        StatusCodeDistribution.jsx
      history/
        PingLogTable.jsx
        IncidentList.jsx
        HistoryFilters.jsx
      feedback/
        LoadingState.jsx
        Skeleton.jsx
        EmptyState.jsx
        ErrorState.jsx
        InlineAlert.jsx
        ConfirmDialog.jsx
        ToastRegion.jsx
      accessibility/
        ScreenReaderStatus.jsx
        VisuallyHidden.jsx
    utils/
      dates.js                UTC parsing and locale display formatting
      duration.js             Interval/timeout/response-time labels
      monitorStatus.js        Stored-status + isActive display derivation
      validation.js           Shared client-side field/cross-field rules
      pagination.js           Cursor handling helpers
    styles/
      tokens.css              Neutral MVP spacing/color/typography variables
      global.css
      responsive.css
    main.jsx
  tests/
    setup/
    fixtures/
    mocks/
```

This is a maintainable starting structure, not a mandated file-by-file implementation. Feature folders may replace layers as the app grows, but API access, server-state hooks, presentational components, and page composition should remain separable for testing.

### 2.3 Routing

Proposed routes:

| Route | Page | Data dependencies | Notes |
|-------|------|-------------------|-------|
| `/` or `/overview` | Overview | Dashboard summary, Monitor list, recent incidents/activity | Default authenticated/home route. Avoid maintaining both aliases unless one redirects to the other. |
| `/monitors` | Monitor management | Monitor list with filters/pagination | Primary operational list and create entry point. |
| `/monitors/new` | Create Monitor form | No server data required | Route-based form is easier to bookmark/test than a modal-only flow. |
| `/monitors/:id` | Monitor detail | Monitor detail, stats, history, incidents | Must handle invalid/deleted/not-owned IDs. |
| `/monitors/:id/edit` | Edit Monitor form | Monitor detail | Prefill from server response, not stale list cache alone. |
| `/settings` | Settings | Public integration status only | No secrets. Health/connection/refresh preferences only unless product adds settings. |
| `*` | Not found | None | Consistent shell and recovery link. |

Routing rules:

- Use one canonical overview path.
- IDs in URLs are opaque. The frontend validates basic presence/format only for route matching; the backend remains authoritative for existence and ownership.
- Query parameters encode list filters, history filters, and statistics windows so views are shareable and refresh-safe.
- Detail subsections can be page sections rather than nested routes for MVP. Nested tabs/routes are acceptable if they preserve the same data hooks and accessible headings.
- After create, navigate to the new Monitor detail or list according to product choice; after edit, return to detail with confirmed server data.
- After hard delete (if D3 chooses it), navigate away from detail. After pause-based deletion semantics (conditional in D3), remain consistent with the returned representation.

### 2.4 Layout architecture

Use a persistent application shell:

```text
┌──────────────────────────────────────────────────────────────┐
│ Header: product name | connection status | refresh action  │
├──────────────┬───────────────────────────────────────────────┤
│ Navigation   │ Page title + primary action                   │
│ Overview     │ Page content                                  │
│ Monitors     │                                               │
│ Settings     │                                               │
├──────────────┴───────────────────────────────────────────────┤
│ Optional footer/status region                               │
└──────────────────────────────────────────────────────────────┘
```

Layout components:

- `AppShell` owns responsive grid regions and skip-link placement.
- `Navigation` exposes the current route with `aria-current`.
- `Header` shows service/live-connection state without exposing tokens, internal URLs, or detailed errors.
- `ConnectionStatus` distinguishes **Live**, **Reconnecting**, **Polling fallback**, and **Offline/API unavailable** at a user-safe level.
- Each page owns its heading hierarchy and primary action; layout does not contain page-specific API calls.

Settings in MVP should be limited to non-secret, client-safe preferences and integration diagnostics, such as:

- live updates on/off, if polling fallback controls are exposed;
- dashboard refresh interval, if D-refresh is made user-configurable;
- display timezone preference for timestamps, stored locally if implemented;
- API/socket reachability indicator from `/health`.

Server-side Monitor policy, scheduler settings, database credentials, CORS origins, and SSRF allowlists are not browser Settings fields.

### 2.5 Reusable components

| Component group | Reuse rule |
|-----------------|------------|
| `StatusBadge` / `StatusDot` | Accept display state derived from `isActive + currentStatus`; always render text/icon plus color, never color alone. |
| `MonitorCard` / `MonitorTable` row | Render one Monitor representation; no fetching. Cards for small screens, table/list for management density. |
| `MonitorForm` | Pure form presentation controlled by `useMonitorForm`; receives initial values, field errors, submission state, and submit/cancel handlers. |
| `MonitorActions` | Pause/resume/edit/delete controls with disabled/busy states and confirmation hooks. |
| `ResponseTimeChart` | Accepts ordered measurement points and failure markers; does not fetch or reinterpret uptime. |
| `UptimeBar` | Accepts latest-N outcomes in chronological display order; includes text alternative. |
| `PingLogTable` | Accepts one page and pagination callbacks; handles empty/footer states. |
| `IncidentList` | Accepts derived/API incidents with start/end/duration/status. |
| `LoadingState`, `Skeleton`, `EmptyState`, `ErrorState` | Standard variants for page, panel, table, and inline contexts. |
| `ConfirmDialog` | Accessible modal for delete and other destructive/irreversible actions; focus moves in and returns appropriately. |

Components should receive view models rather than raw API envelopes where formatting is nontrivial. The API layer maps wire responses to frontend models; presentational components should not know cursor/error-envelope internals.

### 2.6 Dashboard architecture

The Overview page is a composition of independently fallible panels:

1. **Summary header/KPIs:** total, active, up, down, unknown, paused, average latest response time, failures in the last hour, and generated-at timestamp.
2. **Monitor status grid:** cards backed by the Monitor list representation; each shows display status, last status code, last response time, last checked relative time, interval, and a compact uptime/last-checks indicator when data is available.
3. **Recent activity:** latest persisted checks across Monitors. The frontend should not issue one history request per Monitor to construct this feed; Activity 3 does not define a global recent-activity endpoint, so MVP recent activity must either:
   - use data already returned by Monitor list/dashboard summary if the API eventually includes it;
   - be omitted as a separate feed; or
   - be added as a separately approved backend endpoint/query.
   
   Do not silently invent a new endpoint in frontend implementation. §5.6 records this contract gap and a recommended backend addition.
4. **Recent incidents:** preferably backend-derived, or derived by a documented frontend function from a bounded, complete failure-run data set. A partial newest-first history page must not be misrepresented as a complete incident list (§4.5).
5. **Connection/freshness indicator:** shows whether values are live, last REST refresh time, polling fallback, or stale due to API failure.

Panel-level error isolation: failure of statistics or incidents should not blank the Monitor list if its own query succeeded, and vice versa. The shell remains usable with per-panel retry actions.

### 2.7 Monitor management architecture

The Monitors page combines:

- filter controls for active/paused and stored current status;
- validated sorting/pagination state in URL query parameters;
- table/card presentation selected responsively;
- row actions for view, edit, pause/resume, and delete;
- create action;
- confirmation dialog for delete and, if D5 enables them, warnings for mutating HTTP methods.

Management mutations use the hooks in §2.10 and invalidate/patch only the relevant query entries after server confirmation, except pause/resume optimistic handling described in §7.

### 2.8 Monitor detail architecture

Monitor Detail composes:

- configuration summary: normalized URL, method, interval, timeout, expected status, active state;
- status header: display badge, stored current status, latest status code, latest response time, latest error message, consecutive failures, last checked time;
- statistics panel: window selector, recorded checks, successes/failures, uptime, all-check and success-only average response times, maximum;
- response-time chart: ordered checks with failures visually distinct and a text/table alternative;
- uptime bar: latest N recorded outcomes;
- incident history: failure runs with start/end/duration, clearly marked ongoing where applicable;
- PingLog history: keyset-paginated table with status, status code, response time, error type/message, checked-at time, and optional metadata;
- actions: edit, pause/resume, delete according to D3.

Detail data should tolerate partial failure: configuration can render while stats/history panels show their own errors and retries.

### 2.9 Ping history and uptime presentation

- History is newest-first by `checkedAt`, then PingLog ID tie-breaker, exactly as returned by the API.
- Frontend pagination controls use `nextCursor`/`hasNextPage`; they do not fabricate page numbers from cursor data and do not use deep offset assumptions.
- Window controls for statistics use `24h`, `7d`, and `30d` unless the API contract changes. The UI must label uptime as based on **recorded checks**.
- Empty windows display “No recorded checks” rather than 0% or 100%.
- Response-time charts use stored `responseTime`, including timeout outcomes. Failure points need a distinct marker and accessible summary; sorting must remain chronological for charting even though the history table is newest-first.
- Uptime bar segments represent recorded checks only. Gaps caused by pause/downtime are not drawn as failures and should be explained in nearby helper text where space permits.

### 2.10 State management

| State category | Owner | Examples |
|----------------|-------|----------|
| Server state | Query cache (React Query or equivalent) | Monitor list/detail, dashboard summary, stats, incidents, PingLog pages, auth session bootstrap if applicable |
| Live ephemeral state | Realtime provider/cache patcher | Connection status, latest `monitor:status` event, pending reconnect/refetch |
| URL state | Router/query parameters | Filters, selected window, history cursor/page intent, sort |
| Local UI state | Components/hooks | Dialog open, form touched fields, expanded rows, optimistic pause switch pending |
| Session/auth state | Auth provider, backend-validated | Authenticated principal/expiry/session status under D1; never inferred solely from an unverified client token |

Rules:

- Do not store server entities in Redux/Zustand/global context merely to share them; the server-state cache is designed for this.
- Do not maintain a second client-side copy of Monitor lists in components. Live events patch the query cache by Monitor ID.
- Forms own editable drafts only. Server representations remain cache-owned.
- Cache invalidation occurs:
  - after successful create/update/activate/delete mutations;
  - after socket reconnect through REST refetch;
  - after a live event if the event’s `currentStatus` transition makes dashboard summary counts stale and the client cannot safely patch counts without the full patched Monitor;
  - when authorization/session changes.
- Query keys must include owner/session scope when D1 becomes relevant so one user’s cached Monitors cannot be shown to another after account switching.

### 2.11 API service layer

The frontend service layer has four responsibilities:

1. **Transport:** URL construction, JSON encoding, timeouts/aborts, credentials mode under the eventual auth design, and response parsing.
2. **Contract mapping:** Convert Activity 3 wire representations into frontend view models; preserve nullable fields distinctly from missing fields.
3. **Error normalization:** Convert HTTP responses into a small discriminated error type consumed by hooks/forms:
   - validation with optional field details;
   - unauthorized/forbidden/not-found;
   - duplicate conflict;
   - rate limited;
   - unavailable/network;
   - unexpected.
4. **Cache coordination:** Expose query/mutation functions. Components do not construct URLs or inspect raw HTTP responses.

Public environment variables configure only:

- API base URL;
- realtime/socket base URL or same-origin path;
- optional build/environment label already safe for browser exposure.

If the frontend and API are same-origin in production, relative URLs are preferable to hard-coded public hosts.

### 2.12 Error boundaries and failure surfaces

Use both React error boundaries and query-level errors:

- **Route/page error boundary:** catches rendering exceptions and shows a recoverable panel with retry/home actions.
- **Panel boundaries:** where practical, prevent chart/table failures from destroying the whole page.
- **Query errors:** render `ErrorState` with safe message and retry; preserve previously loaded data with a stale indicator during background refetch failure where the query library supports it.
- **Mutation errors:** show form field details for `400`, conflict copy for `409`, rate-limit guidance for `429`, and generic safe copy otherwise.
- **Realtime errors:** never render socket stack traces or internal endpoints; show connection status and fall back to polling.
- **Auth errors:** session expiry routes through the D1-designed recovery flow; ordinary `404` for cross-owner resources must not expose existence (§9).

Error boundaries must not swallow programming errors silently in development/test; production UI copy remains safe and generic.

---

## 3. Principles for backend/frontend calculation ownership

The backend is authoritative for calculations over stored history. The frontend is authoritative only for presentation and reversible display derivation.

| Calculation/input | Backend responsibility | Frontend responsibility |
|-------------------|------------------------|-------------------------|
| Monitor existence/ownership | Validate; scope by owner if D1 | Route by ID; display backend result |
| Stored `currentStatus` | Apply N=3/M=1 policy and persist cache | Display badge from `isActive + currentStatus` |
| UP/DOWN/UNKNOWN counts | Count current Monitor representations server-side | Format counts; do not recount a partial page |
| Paused count | Return count or active/total fields that make derivation unambiguous | Format; may derive `total - active` only if contract guarantees it |
| Overall uptime | Calculate from recorded PingLogs with the API’s exact window/denominator | Format percent/null; label “recorded checks” |
| Average response time | Calculate all-check and success-only averages; return max and count | Format ms/s and null |
| Recent failures in last hour | Count server-side in dashboard summary | Format number and generated-at time |
| Response-time chart series | Return bounded ordered measurements or history-derived points | Sort/reverse for display, choose axis scale, mark failures |
| Uptime bar | Return latest outcomes or let frontend take a complete bounded history page | Render segments and accessible summary |
| Incident runs | Prefer backend derivation that sees the complete failure sequence | Format start/end/duration; fallback derivation only from complete data |
| Recent activity feed | Need an approved bounded global endpoint or summary payload | Render returned events; do not fan out N history requests |
| Relative times/durations | Supply UTC timestamps and raw numeric durations | Localize dates, compute “x ago”, format units |
| Display status | Supply `isActive` and stored `currentStatus` | Derive **Paused** when inactive; otherwise label stored status |

This division avoids repeated database queries, partial-page miscalculations, and contradictory numbers between Overview and Detail.

---

## 4. Dashboard data flow

### 4.1 Initial load sequence

```mermaid
sequenceDiagram
    actor User
    participant UI as React app
    participant API as API client
    participant BE as Express API
    participant DB as MongoDB Atlas
    participant RT as Socket.IO server

    User->>UI: Open Overview
    UI->>API: GET /api/dashboard/summary
    API->>BE: Auth (if D1) + summary request
    BE->>DB: Count cached Monitor states + bounded recent PingLog range
    DB-->>BE: Summary values + generatedAt
    BE-->>UI: Dashboard summary

    UI->>API: GET /api/monitors?filters/page/sort
    API->>BE: Monitor list request
    BE->>DB: Owner-scoped list with cached telemetry
    DB-->>BE: Monitor representations + nextCursor/hasNextPage
    BE-->>UI: Monitor list

    UI->>RT: Connect(auth if required)
    RT-->>UI: Connected
    Note over UI,DB: Live events patch cache; summary refetches on transitions/reconnect
```

To avoid two inconsistent snapshots, the client should display `generatedAt` from the summary and treat the list response as its own timestamped observation. If exact cross-panel consistency becomes a product requirement, the backend would need a transactional/read-consistent snapshot contract; MVP should label freshness instead of claiming atomicity across endpoints.

### 4.2 Required dashboard values and sources

| UI value | Backend source | Frontend use |
|----------|---------------|----------------|
| Total monitors | `GET /api/dashboard/summary.totalMonitors` | KPI and denominator context |
| Active monitors | `summary.activeMonitors` | KPI |
| UP monitors | `summary.countsByCurrentStatus.up` among active monitors, per Activity 3 | KPI and filter shortcut |
| DOWN monitors | `summary.countsByCurrentStatus.down` among active monitors | KPI and incident focus |
| UNKNOWN monitors | `summary.countsByCurrentStatus.unknown` among active monitors | KPI; explain “not yet proven or below down threshold” |
| Paused monitors | `summary.pausedMonitors` returned by Activity 3’s summary concept | KPI/filter; not a stored current status |
| Overall uptime | No global uptime field is defined in Activity 3’s current summary contract | See §4.3—cannot be honestly derived from current counts |
| Average response time | Activity 3 summary includes average of latest cached response times | KPI label must say “avg last response time,” not window average |
| Response-time charts | Per-Monitor stats/history for a selected Monitor | Show on Detail; Overview chart needs an approved aggregate endpoint if required |
| Recent incidents | Backend-derived incidents if endpoint is approved; otherwise bounded Detail derivation | Overview panel only with complete data |
| Recent monitoring activity | **Contract gap:** no global recent-activity endpoint in Activity 3 | See §5.6; do not fan out per-Monitor history calls |

Activity 3 §9.5 defines dashboard summary as total, active, counts by current status, paused count, average of latest response times, failures in last hour, and generation timestamp. This assessment uses those names/concepts without inventing additional fields as if they already existed.

### 4.3 Overall uptime ambiguity

“Overall uptime” has at least two meanings:

1. **Fleet success ratio:** all successful recorded checks ÷ all recorded checks across all Monitors in a window.
2. **Monitor-weighted availability:** average of per-Monitor uptime percentages.

These produce different results when intervals differ. A 10-second Monitor contributes 360× more checks per hour than a 1-hour Monitor.

Therefore:

- MVP Overview must not calculate “overall uptime” from status counts or from whatever Monitor page happens to be loaded.
- If the product wants the KPI, Activity 3’s API needs a deliberate addition specifying:
  - aggregation method;
  - window;
  - owner scope;
  - paused/inactive Monitor inclusion;
  - missing-record treatment;
  - response field name.
- Recommended semantic if added: recorded-check fleet ratio over an explicit window, clearly labeled, because it follows Activity 2’s uptime denominator. Monitor-weighted availability can be a separate named field later.
- Until then, show per-Monitor uptime on cards/detail from `/stats`, and show fleet state counts—not a fabricated overall uptime.

### 4.4 Live update flow

```mermaid
sequenceDiagram
    participant Engine as Monitoring engine
    participant DB as MongoDB
    participant RT as Socket.IO
    participant UI as React query cache
    participant API as REST API

    Engine->>DB: Insert PingLog
    Engine->>DB: Update Monitor cache
    Engine->>RT: monitor:status {monitorId,status,statusCode,responseTime,checkedAt,currentStatus}
    RT-->>UI: Persisted outcome event
    UI->>UI: Guard event.checkedAt >= cached lastCheckedAt
    UI->>UI: Patch Monitor detail/list entries
    alt currentStatus transitioned
        UI->>API: Refetch dashboard summary
        API-->>UI: Confirmed counts
    else no transition
        UI->>UI: Patch latest-check fields only
    end
    UI->>UI: Mark detail history stale or prepend only if sequence/cursor rules allow
```

Rules:

- Events are hints accelerating REST truth, not a replacement for it.
- Ignore events older than the cached Monitor’s `lastCheckedAt`.
- Patch list and detail query entries for the same Monitor consistently.
- A non-transition failure/success changes latest fields but not UP/DOWN counts; dashboard summary can remain cached.
- A transition (`up→down`, `down→up`, `unknown→up/down`) invalidates/refetches summary. The client should not decrement/increment counts itself because concurrent events and missed events can drift them.
- Live events do not append directly into a keyset-paginated history page unless the client can prove ordering/cursor integrity. Safer MVP behavior: mark history stale and refetch the active first page or show “new checks available” with a refresh action.
- On reconnect, refetch summary, visible Monitor list/detail, and active stats/history as appropriate. Socket.IO does not replay missed events.

### 4.5 Charts, incidents, and recent activity

#### Response-time charts

- Data source: per-Monitor history or a future bounded chart-series contract.
- Frontend may reverse newest-first API rows into chronological order.
- Failure points remain visible; timeout points should not be hidden.
- Null response times do not occur in Activity 2 PingLogs (`responseTime` required), but UI code should still guard against malformed/test payloads.
- Chart axis starts at zero for response time unless a labeled zoom is deliberately implemented. Avoid truncated axes that exaggerate small variation.
- Provide a table/screen-reader summary: latest, average, max, failures in range.

#### Incidents

An incident is a run of consecutive failure PingLogs, as defined in Activities 1 and 3. It is not synonymous with one check and not necessarily identical to `currentStatus: down`, because the first 1–2 failures after `up` remain below threshold.

- Preferred: backend derives incidents because it can scan a complete bounded window efficiently and apply one definition consistently.
- Frontend derivation is acceptable only when the returned history is known complete for the requested range or clearly labeled as derived from loaded records.
- Ongoing incidents have no end time; UI displays “Ongoing” and duration to latest failure or now according to the contract.
- Incident derivation must not treat a pause/downtime gap as a successful recovery. Activity 2/3 history evidence alone may not prove recovery if a Monitor was paused between failure and later success; backend derivation should account for `isActive` periods if the data model allows.

#### Recent activity

Activity 3 has no cross-Monitor recent-activity endpoint. Options:

| Option | Assessment |
|--------|----------|
| Omit global recent activity in MVP | Safest with current contract; Overview still has KPIs, Monitor cards, and failures-last-hour. |
| Derive from Monitor list latest fields | Shows latest check per loaded Monitor, but is not a chronological global feed and can miss Monitors outside the page. Label it “Latest per Monitor,” not recent activity. |
| Add backend endpoint/query | Recommended if the feed is required. It should return a bounded newest-first cross-Monitor PingLog slice with Monitor summary fields, owner-scoped and index-backed. Activity 2 deferred a `{status, checkedAt}` index; global recent activity needs query/index review. |
| Fan out one history request per Monitor | **Reject.** N+1 requests, inconsistent snapshots, high load, and incomplete ordering. |

This is recorded as an integration contract gap in §5.6 and §12, not silently resolved by inventing an endpoint name as current fact.

### 4.6 Avoiding repeated calculations and queries

- Overview makes one summary request and one Monitor-list request for first paint; live events patch cache.
- Detail makes parallel detail/stats/history requests only for visible panels. Charts reuse the same history/stats data where possible.
- Statistics windows are backend aggregations; the browser does not download thousands of PingLogs to compute uptime.
- If both chart and table are visible, share one history query/page rather than fetching separately.
- Dashboard summary refetch is triggered by state transitions/reconnect/manual refresh, not by every check.
- Polling fallback uses the same summary/list queries with bounded intervals and stops or backs off when tab hidden/offline.
- Query cache `staleTime` and `refetchOnWindowFocus` should be configured deliberately; focus refetch is useful after returning to a monitoring dashboard but must not cause request storms across many panels.

---

## 5. API integration contract

### 5.1 Contract authority

Frontend integration must use Activity 3 §9 exactly:

| Method and route | Frontend purpose | Success | Frontend handling of primary errors |
|------------------|------------------|---------|-------------------------------------|
| `POST /api/monitors` | Create Monitor | `201` | `400` field errors; `401/403` auth; `409` duplicate; `429` retry guidance |
| `GET /api/monitors` | List Monitors | `200` | Query errors in list panel; `401` session flow |
| `GET /api/monitors/:id` | Monitor detail | `200` | `404` not found/not owned; invalid-ID handled as not found page state |
| `PUT /api/monitors/:id` | Replace configuration | `200` | Field errors; duplicate after URL/method change; scheduler-affecting fields noted in UX |
| `PATCH /api/monitors/:id/active` | Activate/deactivate | `200` | Toggle rollback if optimistic; `404`; `429` |
| `DELETE /api/monitors/:id` | Delete according to D3 | `200` soft or `204` hard | Block UI copy/flow until D3 decided |
| `GET /api/monitors/:id/logs` | History | `200` | Cursor/time/filter validation panel errors |
| `GET /api/monitors/:id/stats` | Uptime/response statistics | `200` | Invalid window; empty data is successful `null` metrics, not an HTTP error |
| `GET /api/dashboard/summary` | Overview KPIs | `200` | Panel error with retry; stale cached summary labeled |
| `GET /health` | Service readiness | `200`/`503` | Connection indicator only; do not run this as a user-data query on every render |

No manual “run check now” endpoint will be called. Polling the read endpoints is not a substitute for triggering checks.

### 5.2 Request structures

#### Create/update Monitor

Frontend sends only mutable configuration fields accepted by Activity 3:

```json
{
  "name": "Payments API health",
  "url": "https://api.example.com/health",
  "method": "GET",
  "interval": 60,
  "timeout": 10000,
  "expectedStatus": 200,
  "isActive": true
}
```

Rules:

- Never send `ownerId`, `_id`, `currentStatus`, `last*`, `consecutiveFailures`, or timestamps.
- Send numbers as JSON numbers taken from numeric form controls after client validation; do not send localized strings.
- Preserve the user-entered URL for the form, but display the server-returned normalized URL after save.
- `PUT` follows Activity 3 full-replacement semantics; the edit form must submit the complete mutable configuration.
- Method options in MVP follow D5: GET/HEAD unless mutating methods are explicitly approved and warned.

#### Activate/deactivate

```json
{ "isActive": false }
```

The API client sends this exact body to `PATCH /api/monitors/:id/active`. Repeated same-value requests are documented as idempotent by Activity 3.

#### Reads

- List: validated filters/sort/cursor/limit for owner-scoped Monitors.
- Logs: optional `from`, `to`, `status`, cursor, and `limit` per Activity 3.
- Stats: `window=24h|7d|30d` or explicit `from`/`to` per Activity 3; UI should prefer window presets for consistency.
- Summary: no client-supplied owner/window/count parameters unless a future contract adds them.

### 5.3 Response structures expected by the frontend

#### Monitor representation

```json
{
  "id": "…",
  "name": "Payments API health",
  "url": "https://api.example.com/health",
  "method": "GET",
  "interval": 60,
  "timeout": 10000,
  "expectedStatus": 200,
  "isActive": true,
  "currentStatus": "up",
  "lastCheckedAt": "2026-12-11T21:40:00Z",
  "lastStatusCode": 200,
  "lastResponseTime": 142,
  "lastErrorMessage": null,
  "consecutiveFailures": 0,
  "createdAt": "2026-12-11T20:00:00Z",
  "updatedAt": "2026-12-11T20:00:00Z"
}
```

Frontend model notes:

- `id` is the public identifier; `_id` is not part of the contract.
- Dates arrive as UTC ISO strings and are parsed once in the API layer.
- Nullable latest fields remain `null` until first check.
- `ownerId` appears only if D1 multi-user contract exposes it and authorization permits.

#### List/history envelopes

Activity 3 specifies the concepts `data`, `nextCursor`, and `hasNextPage` for logs and keyset pagination for lists. The client should treat those as the contract and not assume numeric `page`/`totalPages` for history.

#### Statistics representation

Expected fields include:

- `windowStart`, `windowEnd`;
- `recordedChecks`, `successCount`, `failureCount`;
- `uptimePct` or `null`;
- all-check average response time;
- success-only average response time;
- maximum response time.

The implementation must preserve the exact field names chosen when the API is built and map them in one place. Frontend components consume the mapped model, not raw payload guesses.

#### Dashboard summary representation

Expected concepts from Activity 3 §9.5:

- total monitors;
- active monitors;
- paused/inactive count;
- counts by stored current status among active monitors;
- average of latest response times where available;
- failures in the last hour;
- `generatedAt`.

Nullable average when no Monitor has checked must render as “No data,” not zero.

#### Error envelope

```json
{
  "error": "Validation failed",
  "details": [
    { "field": "timeout", "message": "timeout must be less than interval" }
  ]
}
```

The API client maps this to a normalized frontend error while retaining the field/message details needed for forms. It does not render unknown fields, stack traces, or server internals beyond the safe envelope.

### 5.4 Validation responsibilities

| Validation | Frontend | Backend |
|------------|----------|---------|
| Required/length/format | Immediate feedback, disable invalid submit where appropriate | Authoritative rejection with details |
| URL syntax/scheme/credentials | Mirror parse/basic policy | Authoritative normalized + SSRF prevalidation |
| Interval 10–86400 | Numeric bounds and helper text | Authoritative |
| Timeout 100–300000 and `< interval × 1000` | Cross-field live validation | Authoritative after defaults/merge |
| Expected status 100–599 | Input bounds | Authoritative |
| Method | Show only D5-enabled options | Authoritative enum/policy |
| Duplicate URL/method | Pre-submit warning cannot be reliable | Unique index → `409` |
| ObjectId | Route presence only | Validate format/existence/ownership |
| Pagination cursor/limit/window | Constrain controls and encode valid values | Validate and reject bad values |
| Authorization | Hide/disable unauthorized controls as UX | Enforce on every REST and socket operation |

Client validation must never trim a URL into a different destination silently. It may trim ordinary surrounding whitespace in a name, but URL whitespace/control characters should surface as validation errors consistent with Activity 3.

### 5.5 HTTP status handling in the client

| Status | Client behavior |
|--------|-----------------|
| `200` | Use representation/payload; clear relevant query error. |
| `201` | Seed/patch Monitor cache; navigate according to workflow. |
| `204` | Only for hard-delete D3 outcome; remove detail/list entries and navigate away. |
| `400` | Form field mapping or query-state correction; preserve user input. |
| `401` | Enter D1 session-expiry/login flow; clear owner-scoped cache. |
| `403` | Show forbidden state only where backend intentionally distinguishes it; do not retry as anonymous. |
| `404` | Monitor not found/not owned; remove stale detail assumptions and offer list navigation. Query parameters may need correction for invalid filters. |
| `409` | Duplicate/transition conflict; keep form open and show safe message. |
| `429` | Honor `Retry-After` where present; disable mutation temporarily; do not auto-retry writes aggressively. |
| `503` | Show API degraded/offline state; reads may show stale cache with timestamp; writes remain unconfirmed. |
| Network/abort | Distinguish user/navigation abort from failure; show retry for reads, preserve form drafts for writes. |

Automatic retries:

- Idempotent `GET` requests may use bounded query-library retries with backoff.
- `PATCH /active` is documented idempotent for same value, but mutation retry still needs care to avoid UI flicker.
- `POST` create and `PUT` replace should not be blindly auto-retried after ambiguous network failure because the first request may have committed. On unknown outcome, refetch/list by duplicate identity or ask the user to retry; duplicate `409` handling then resolves the state.
- `DELETE` retry behavior depends on D3; until decided, do not auto-retry blindly.

### 5.6 Pagination, filtering, sorting, and API versioning

#### Pagination

- History: keyset cursor only. The UI stores the last cursor returned by the API and requests the next bounded page.
- Monitor list: Activity 3 specifies keyset pagination for consistency. The UI should not fabricate total pages unless the API returns a total.
- “Load more” is safer for history than numbered pages because new PingLogs arrive continuously.
- Refreshing the first page after live events must reconcile cursor state; do not append a live event into a later page.
- Maximum page size is backend-enforced (`limit` max 200 for logs). Controls should not request unbounded history.

#### Filtering

MVP filters should map to contract-supported validated parameters:

- `isActive`;
- stored `currentStatus`;
- PingLog `status`;
- history `from`/`to`;
- stats window.

Name search is deferred in Activity 3 unless a text index is justified. The frontend should not implement search by downloading all Monitors and filtering a partial page as if it were complete. If search is required, add an explicit backend query capability with defined matching semantics.

#### Sorting

- Monitor list default: `createdAt` descending.
- History: `checkedAt` descending with ID tie-breaker.
- UI sorting controls, if added, must use backend-supported sort parameters. Client-side sorting is acceptable only within a complete returned page and must be labeled as page-local; otherwise it misleads.

#### API versioning

Activity 3 defines unversioned `/api/...` routes and `/health`. For MVP, keep those exact routes. When a breaking contract change becomes necessary:

- introduce `/api/v1/...` deliberately;
- keep the API client mapping isolated so route/version changes touch the service layer, not components;
- do not make the browser guess between versions;
- coordinate frontend/API deployment so cached clients and server contracts remain compatible.

Do not add a version prefix speculatively to the current contract.

### 5.7 Frontend API client design

The client should expose intent-level operations such as:

- list Monitors with normalized filters;
- get Monitor;
- create Monitor;
- replace Monitor;
- set Monitor active state;
- delete Monitor (conditional on D3);
- list PingLog history page;
- get Monitor statistics;
- get dashboard summary;
- check service health.

Design requirements:

- One base-URL resolver from public env/same-origin configuration.
- Request timeout and `AbortSignal` support for navigation/query cancellation.
- JSON content-type only for write payloads.
- Credentials mode determined by D1 design; never default to permissive credential exposure.
- Central mapping of HTTP/network failures to the normalized error model.
- Redaction: never log tokens, cookies, full authorization headers, or secret-bearing query strings in browser console/telemetry.
- Response runtime guards in development/tests for required fields/nullability, because JavaScript has no compile-time contract unless TypeScript is chosen.
- Query functions are testable with a fake client/transport; components never import raw `fetch` for PulseWatch APIs.

### 5.8 Responsiveness to API changes

- Contract changes start in Activity 3’s endpoint table and error/field rules, then frontend mappings/tests update.
- Additive optional fields are safe if client models ignore unknown properties.
- Renaming/removing fields, changing null semantics, cursor format, or current-status meanings is breaking and requires coordinated client/server change.
- Mock fixtures should be generated from the documented examples so contract drift is caught in integration tests.

---

## 6. Real-time communication

### 6.1 Options compared

| Criterion | Periodic REST polling | WebSockets via Socket.IO | Server-Sent Events (SSE) |
|-----------|------------------------|--------------------------|--------------------------|
| Direction | Client requests latest state | Full-duplex socket; PulseWatch needs server→client events | Server→client stream over HTTP |
| Latency | Up to polling interval plus request time | Near-immediate after persistence | Near-immediate after persistence |
| Browser fit | Universal; works with existing API client | Socket.IO client manages connection, reconnection backoff, heartbeat/fallback transports | Native `EventSource` or fetch streaming; automatic reconnect for `EventSource` |
| Server fit | Stateless; trivially scales | Stateful connections; multi-instance needs sticky sessions or Redis adapter | Stateful long-lived HTTP streams; multi-instance fan-out needs shared pub/sub/sticky routing |
| Proxy/firewall | Most compatible | WebSocket upgrade may need proxy support; Socket.IO can fall back to polling transports during handshake | HTTP streaming is proxy-friendly but some proxies buffer responses |
| Auth | Reuses REST auth per request | Handshake authorization must be designed; tokens in URLs are risky | `EventSource` has limited header control; cookie session or fetch-stream auth design needed |
| Missed events | Next poll reconciles from REST truth | Not replayed automatically; reconnect must refetch REST | Not replayed unless server adds Last-Event-ID/resume semantics |
| Backpressure | Client-paced by interval | Server emits bounded per-check events; client must ignore stale events | Same event-volume assumptions if emitted per check |
| Operational burden | Lowest | Medium: connection lifecycle, rooms, scaling, deployment upgrade handling | Low/medium: stream lifecycle, proxy buffering, heartbeats |
| Fit for PulseWatch MVP | Acceptable fallback; wasteful as sole live mechanism for 10s monitors | **Recommended working choice** because Activities 1/3 already specify persisted `monitor:status`, rooms possible, mature reconnect | Strong future alternative because direction is one-way; requires changing server/client transport contract |

Raw WebSockets are not recommended over Socket.IO for MVP: PulseWatch does not need client-to-server messages, and raw sockets would require reimplementing reconnection, heartbeat, transport fallback, and room semantics.

### 6.2 Suitability by data type

| Data | Polling | Socket.IO | SSE | MVP approach |
|------|---------|-----------|-----|--------------|
| Monitor status updates | Works; latency tied to interval | Excellent; one event per persisted check | Excellent | Socket.IO event → REST-truth cache patch |
| Dashboard statistics | Works; summary refetch may repeat counts | Event can trigger summary refetch on transition | Same trigger model | Do not stream full summaries per check |
| Recent activity | Poll summary/list if feed existed | Could emit bounded activity events | Could emit activity events | Blocked by missing global feed contract (§4.5) |
| Incident notifications | Poll detects transitions late | Emit transition-focused event or derive from `currentStatus` delta | Same | Socket.IO `monitor:status` includes derived current status; dedicated incident event only if backend contract adds it |
| Ping history | Polling history is expensive and cursor-fragile | Do not stream full history; mark stale/refetch first page | Do not stream full history | REST history remains authoritative |

No browser notifications/alerts are in MVP. “Incident notifications” here means in-app state/feed updates, not email/SMS/webhooks.

### 6.3 Recommended MVP approach

Adopt the Activity 1/3 Socket.IO design with these guardrails:

1. Attach Socket.IO to the same Express HTTP server for the single-instance MVP.
2. Broadcast only after PingLog insertion and Monitor cache update succeed.
3. Emit `monitor:status` with:
   - `monitorId`
   - per-check `status`
   - `statusCode`
   - `responseTime`
   - `checkedAt`
   - derived `currentStatus`
4. Use one client connection for the app.
5. Patch query cache only with recency-valid events.
6. Refetch dashboard summary after a current-status transition or reconnect.
7. Fall back to REST polling while disconnected, with visible connection status.
8. Never use socket events as proof for authorization or persistence.

This preserves the earlier assessments while avoiding the claim that Socket.IO is the only viable transport.

### 6.4 Polling fallback design

- Poll only data currently visible/relevant:
  - Overview: summary + visible Monitor list page;
  - Detail: Monitor detail + active stats/history first page as needed.
- Baseline fallback interval: **30 seconds** while socket is disconnected, subject to the unresolved refresh-interval decision in §14. This is a working recommendation, not an approved constant.
- Pause or lengthen polling when:
  - browser tab is hidden;
  - device is offline;
  - API returns `429` (honor `Retry-After`);
  - repeated `503`/network failures (apply bounded backoff).
- Resume normal socket attempt and refetch immediately on reconnect/focus.
- Polling must not trigger checks; it only reads persisted state.

### 6.5 Migration path

**MVP:** REST initial load + Socket.IO incremental events + polling fallback.

**If Socket.IO becomes operationally unsuitable:**

1. Introduce SSE as an alternative server→client transport behind the same internal event publisher.
2. Keep the `monitor:status` payload semantics and REST reconciliation rules.
3. Replace only the realtime client adapter and server transport attachment; query hooks and cache patching remain unchanged.
4. Authenticate/resume according to the D1 design for EventsSource/fetch streaming, and test proxy buffering/heartbeats.

**If scale-out arrives (D6):**

1. Multiple API instances require a Socket.IO Redis adapter or sticky sessions so clients receive events emitted by the instance that persisted the check.
2. Better: centralize event publication through the durable execution/event subsystem chosen under D6; the transport adapter fans out to authorized clients.
3. Polling remains the correctness fallback during fan-out incidents.

Raw WebSockets should be considered only if a future bidirectional feature appears. Monitoring status does not need one.

### 6.6 Real-time decision status

- Transport: **Unresolved decision R1** in §14.
- Working recommendation: Socket.IO MVP with polling fallback.
- Dashboard refresh interval: **Unresolved decision R2** in §14.
- Neither Redis nor a distributed event system is assumed to exist.

---

## 7. Monitor management workflow

### 7.1 Shared workflow rules

- Server response is the committed representation. UI drafts do not overwrite cache until success, except the narrow pause/resume optimistic case below.
- Relevant target changes abort in-flight backend checks under Activity 3; the UI should explain that the next check uses the saved configuration.
- Every destructive or mutating-method action requires clear confirmation/copy appropriate to reversibility.
- Query invalidation after mutations should be targeted:
  - create: insert/patch list, create detail seed, invalidate summary;
  - update: patch detail/list, invalidate summary if status/active counts could change;
  - activate/deactivate: patch Monitor, invalidate summary;
  - delete: follows D3 contract.
- A mutation that returns a network-unknown outcome must not be assumed failed or succeeded. Refetch authoritative state before allowing dependent actions.

### 7.2 Adding a Monitor

```text
Open /monitors/new
→ enter name, URL, method, interval, timeout, expected status, active state
→ client validates shape/cross-field values
→ submit POST /api/monitors
→ 201: cache returned Monitor, invalidate summary/list as needed, navigate to detail/list
→ 400: map details to fields, preserve input, focus summary/first invalid field
→ 409: show duplicate message; offer view/edit of existing Monitor only if API/list data identifies it lawfully
→ 429/503/network: preserve draft, show safe retry guidance
```

UX requirements:

- Defaults: method `GET`, interval `60`, timeout `10000`, expected status `200`, active `true`, matching Activity 2/3.
- Helper text states interval minimum and timeout must be less than interval.
- As interval/timeout change, cross-field error appears without requiring submit.
- If D5 permits mutating methods, selecting one displays a warning that PulseWatch will send that method with no body/credentials and that the target may treat empty mutating requests as real operations. Until D5 is decided, do not present mutating methods as approved MVP options.
- Do not expose an SSRF “test URL” button that probes the target from the browser form. Creation-time backend prevalidation plus scheduled checks are the contract.
- On success, status is **Unknown** until the first persisted check completes; do not display a fake initial “Up.”

### 7.3 Editing a Monitor

```text
Open /monitors/:id/edit
→ load GET /api/monitors/:id
→ prefill complete mutable configuration
→ modify fields
→ client cross-field validation
→ submit PUT /api/monitors/:id
→ 200: replace cache with returned representation; return to detail
→ 400/409/404/429: preserve draft where safe; show errors
```

Rules:

- Prefill from a fresh detail response. If the detail request fails, do not edit from a stale card snapshot as if authoritative.
- Show the normalized stored URL; editing it may reintroduce user formatting, but saved display uses server response.
- Warn when URL/method/timeout/expectedStatus changes: in-flight check is discarded and scheduling uses the new configuration.
- Interval-only changes get copy that subsequent slots use the new interval; `updatedAt` changes because configuration changed.
- Name-only changes should not imply a health reset.
- `currentStatus` and latest telemetry are read-only in the form.
- If the Monitor was paused, editing does not silently activate it unless the form’s `isActive` field is part of the full PUT contract and user intentionally changed it. Preserve the loaded value by default.

### 7.4 Pausing a Monitor

Activity 3 uses deactivation (`isActive: false`), displayed by the frontend as **Paused**.

```text
Choose Pause
→ optional optimistic switch/cache patch (isActive=false, display=Paused)
→ PATCH /api/monitors/:id/active {isActive:false}
→ 200: confirm cache with returned Monitor; invalidate summary
→ error: rollback optimistic state, show safe error and preserved Monitor data
```

UX/semantics:

- Pause is reversible and should not require a destructive confirmation dialog in MVP; an undo toast may be offered if the mutation succeeds quickly.
- While pending, disable the toggle/action for that Monitor to prevent contradictory requests.
- Copy must say scheduled checks stop and history/uptime windows may contain gaps while paused.
- The stored `currentStatus` remains visible in detail telemetry as last known state, but the primary badge is **Paused**.
- Optimistic patch must not modify PingLog history or stats.

### 7.5 Resuming a Monitor

```text
Choose Resume
→ optional optimistic patch (isActive=true; badge returns to stored currentStatus)
→ PATCH /api/monitors/:id/active {isActive:true}
→ 200: confirm cache; invalidate summary; first check arrives by scheduler jitter
→ error: rollback to paused
```

UX/semantics:

- Do not claim the Monitor is healthy merely because it resumed. If stored status was `down`, badge returns to Down; if `unknown`, it remains Unknown until a check succeeds/fails through policy.
- Activity 3 registers a staggered first slot after activation; UI should not promise an immediate check.
- If the user tries to pause again while resume is pending, the action remains disabled until the first request settles.

### 7.6 Deleting a Monitor (D3-blocked)

The frontend must not finalize delete copy or post-delete navigation until D3 is decided.

| D3 outcome | Frontend workflow |
|------------|-------------------|
| Soft-delete distinct from pause | Confirmation explains Monitor disappears from normal lists and checks stop; history retention follows Activity 2 amendment. On `200`, remove from list/detail caches and navigate to Monitors. |
| Soft-delete-as-pause | Do not label the action “Delete” as if distinct from Pause unless product accepts ambiguity. Activity 3 flags this as a gap. |
| Hard delete | Confirmation explicitly warns history is permanently deleted with the Monitor. On `204`, purge detail/list/summary caches and navigate to Monitors. |

Common requirements regardless of D3 outcome:

- Accessible confirmation dialog names the Monitor.
- Action is disabled while pending; double-submit is prevented.
- Error leaves the Monitor visible and explains deletion was not confirmed.
- If another tab/session deleted it first, `404` response removes stale detail and shows a not-found/deleted notice.
- Pause/resume remains available as the reversible alternative where applicable.

### 7.7 Viewing Monitor details

- Detail load uses `GET /api/monitors/:id`; a list-card cache seed may render a skeleton with known identity but must not present stale config as confirmed detail indefinitely.
- Live events patch the detail header via query cache.
- If live event arrives for a Monitor not in cache, ignore it for detail purposes; do not create a partial Monitor object from an event.
- Invalid ID or cross-owner `404` renders a safe not-found state with a link to the Monitor list. It must not distinguish “does not exist” from “not owned” if D1 chooses concealment.

### 7.8 Viewing monitoring history

- History loads through `GET /api/monitors/:id/logs` with validated `from`/`to`, optional `status`, keyset cursor, and limit.
- First page is newest-first. “Load older” appends the next cursor page without changing already displayed rows.
- New live checks while viewing history: show a freshness notice and refetch controls rather than silently inserting rows ahead of a cursor page. If refetching first page, preserve scroll/filters and communicate updated range.
- Filter changes reset cursor state and query key.
- Table columns: checked-at time, outcome, status code, response time, error type/message where present. Metadata such as redirect count/final URL may appear in an details row only in sanitized form returned by the API.
- Empty history distinguishes:
  - never checked;
  - paused before first check;
  - filtered window with no recorded checks;
  - API error.
  These are not interchangeable copy states, though they can share components.

### 7.9 Optimistic update policy

| Operation | Optimistic? | Rationale |
|-----------|-------------|-----------|
| Pause/resume toggle | **Yes, narrowly** | Reversible, idempotent same-value endpoint, clear rollback. |
| Create | No | Server normalizes URL, validates SSRF/duplicate, assigns record; fake ID would complicate navigation/cache. |
| Edit configuration | No | Scheduler/backend semantics depend on committed target/interval/timeout/method. |
| Delete | No by default | Irreversibility varies by D3; wait for confirmed outcome. A pending-removal visual state is acceptable if clearly not confirmed. |
| Filter/sort/page changes | Yes (local state) | No server mutation; query executes normally. |
| History live append | No | Cursor/order integrity and persistence proof are better served by refetch/manage stale state. |

---

## 8. UI/UX engineering

### 8.1 Dashboard usability

Primary questions the Overview must answer within seconds:

1. Is anything down now?
2. How many Monitors are up/down/unknown/paused?
3. Which Monitor changed most recently?
4. Is PulseWatch itself connected and current?

Design requirements:

- Down count and most recent transition are visually prominent without relying on motion or color alone.
- Unknown is not styled as success; paused is not styled as down.
- Each KPI links or filters to the corresponding Monitor list state where practical.
- “Last checked” and summary `generatedAt` prevent stale data from looking live.
- Errors are panel-scoped where possible and include retry.
- No chart is required to understand current state; numeric/text summaries accompany visuals.

### 8.2 Responsive layouts

| Viewport class | Overview | Monitors | Detail |
|----------------|----------|----------|--------|
| Desktop (≥1024px) | KPI row, Monitor grid/table, side panels for activity/incidents if contract supports them | Dense table with actions | Multi-column summary/stats, chart + history stacked or side-by-side based on content width |
| Tablet (768–1023px) | 2-column KPIs/cards, stacked secondary panels | Table with horizontally manageable columns or card list | Single-column sections, chart full width |
| Mobile (<768px) | 1–2 compact KPIs, card list, bottom/top navigation per shell | Cards or simplified list; row actions in accessible menu/details pattern | Stacked sections; history table transforms to list rows or scrollable table with sticky first column |

Rules:

- No horizontal page overflow at 320px width.
- Tables either wrap into cards or scroll within their own region with a visible focusable container and label.
- Navigation collapses without hiding the current page name or primary action.
- Touch targets for icon actions are at least 44×44 CSS px where platform guidance applies.
- Charts resize to container width and preserve readable axis labels/legibility; data points remain discoverable through table/text alternatives.

### 8.3 Loading, empty, error, and skeleton states

| Surface | Loading | Empty | Error |
|---------|---------|-------|-------|
| Overview KPIs | Skeleton cards with stable dimensions | Zero Monitors: “No monitors yet” + Add Monitor action | Error panel + retry; stale summary labeled with generated time if available |
| Monitor list | Skeleton rows/cards | No Monitors vs no results for filters (different copy/action) | Error + retry; filters remain editable where safe |
| Monitor detail header | Skeleton title/badge/fields | Not applicable once loaded | Not-found vs API unavailable states distinguished safely |
| Stats panel | Skeleton metric blocks | “No recorded checks in this window” with null metrics | Retry stats only |
| Chart | Skeleton plot area with title | “Not enough recorded checks to chart” | Text metrics remain; chart retry |
| History | Skeleton rows | Never checked vs filtered empty copy | Retry page load; preserve prior pages with stale label |
| Incidents | Skeleton list | “No incidents in this window/data” | Retry incidents |
| Forms | Submit button busy state; fields remain visible | Not applicable | Field errors + form-level safe message |

Skeleton layouts should approximate final content dimensions to reduce layout shift. Spinners alone are insufficient for full pages because they provide no structure cues.

### 8.4 Status indicators

Display derivation:

```text
if isActive == false: Paused
else stored currentStatus: Up / Down / Unknown
```

Requirements:

- Badge includes text label and an icon/shape in addition to color.
- `Down` may use red, `Up` green, `Paused` neutral gray, and `Unknown` outlined/neutral. Exact palette is not locked.
- Latest failed check below threshold still appears in `last*` telemetry and history even if badge remains Up/Unknown. Detail copy should not equate badge Up with “latest check succeeded” unless `lastStatusCode`/error fields support it.
- Relative “checked 12s ago” updates from `lastCheckedAt`; if no check, show “Not checked yet.”
- PulseWatch connection state is separate from Monitor status and must not turn every Monitor Down when the browser is offline.

### 8.5 Chart readability

- Response-time chart: chronological x-axis, linear ms/y-axis starting at zero, failure markers distinct by shape/label as well as color.
- Timeout failures are real recorded durations and should remain visible; annotate that points at the timeout threshold represent timed-out attempts where the API/data supports that interpretation.
- Downsample only with an explicit method that preserves failures and extrema; if downsampling is introduced, label it. MVP should prefer bounded API pages.
- Axis ticks use human units (ms/s) without changing data.
- Legend is text-based and not color-only.
- Chart container has an accessible name and adjacent summary/table.

### 8.6 Accessibility

Minimum MVP criteria:

- Semantic landmarks: header/nav/main, one page `h1`, logical heading order.
- Skip link to main content.
- All interactive controls keyboard reachable and operable; visible focus indicator.
- Links vs buttons used semantically; mobile action menus expose expanded state.
- Forms have programmatic labels, instructions, error associations (`aria-describedby`/`aria-invalid` pattern), and focus sent to error summary/first invalid field after failed submit.
- Status is never conveyed by color alone.
- Live Monitor updates do not aggressively announce every check to screen readers. Use polite, throttled announcements only for connection changes or Monitor-detail status transitions relevant to the current view.
- Dialogs trap focus, support Escape where safe, label the destructive action, and return focus to the invoking control.
- Charts/tables have text alternatives; uptime bar has an accessible summary such as “7 of last 10 recorded checks succeeded.”
- Color contrast meets WCAG 2.2 AA for normal text/UI indicators as a design target.
- Reduced-motion preference disables nonessential transitions/animations.
- Zoom to 200% at 320px-equivalent width does not cause loss of content/functionality.

Accessibility is tested with keyboard/screen-reader-oriented checks and automated axe-style audits where tooling is adopted; automated checks do not replace manual keyboard verification.

### 8.7 Navigation consistency

- Overview, Monitors, Settings remain in the same shell positions across pages.
- Current location is indicated visually and programmatically.
- Monitor identity/title remains visible on detail/edit/history contexts.
- Back/cancel behavior returns to the originating list/detail context with filters preserved where practical.
- Primary actions are consistent: “Add Monitor” on list/overview empty states; Edit/Pause/Delete on detail and row actions use the same labels.
- Unknown routes and missing Monitors return to the shell with recovery navigation rather than a blank screen.

### 8.8 Visual theme boundary

MVP needs a clean, neutral, implementable interface:

- consistent spacing, typography scale, focus rings, and status colors;
- no dependence on a finalized brand palette, illustration, or component library;
- CSS variables/tokens isolated in `styles` so theming can change without component logic changes;
- no dark-mode claim unless designed/tested as a variant.

---

## 9. Authentication and authorization integration (D1 preserved)

### 9.1 D1 remains unresolved

Activity 2/3 preserve two broad deployment shapes:

| Shape | Frontend/backend implications |
|-------|-------------------------------|
| Single-user trusted deployment | Potentially no account UI or `ownerId`; backend must still be trusted-network-only. Frontend route guard may be absent, but API exposure remains a security decision. |
| Multi-user | `ownerId`-scoped REST/socket queries, login/session UI, route protection, account switching/cache isolation, per-user quotas/rate limits, owner-aware dashboard/statistics. |

This assessment does **not** choose either. It defines integration requirements for both and flags the decisions that must be made before implementation freezes schemas, routes, CORS/credentials, and socket auth.

### 9.2 ownerId and query scoping

If multi-user:

- `ownerId` is set by backend from the authenticated principal, never accepted from browser bodies.
- Every Monitor list/detail/update/delete/logs/stats/dashboard query and every socket room/subscription is owner-scoped.
- Cross-owner IDs return `404` under Activity 3 guidance to avoid existence disclosure.
- Frontend query keys include a stable owner/session identifier so cached data cannot leak across account switch or logout.
- Live events are emitted only to sockets authorized for that Monitor owner.
- Monitor cards never infer ownership from an echoed client field.

If single-user:

- Do not fabricate an `ownerId` UI or client-side “user” concept.
- Deployment must explicitly constrain who can reach the API. Browser hiding is not protection.

### 9.3 Frontend route protection

Route guards are navigation/UX controls:

- Unauthenticated state redirects to the D1 login/recovery flow where applicable.
- Return URL handling must be allowlisted to internal app routes to prevent open redirects.
- Authenticated-but-forbidden Monitor access is handled through backend `404`/`403` semantics; the guard does not decide ownership.
- After logout/session expiry, cancel queries, clear server-state cache, disconnect socket, and replace history state so Back does not resurrect protected data from cache.
- Role-based UI hiding, if roles are ever introduced, is only a convenience. Removing a button in React is not authorization.

### 9.4 Session/token handling

No final mechanism is selected. Requirements for whichever D1 design is chosen:

- Prefer secure, HttpOnly, appropriately scoped session cookies if cookie auth is chosen; or a carefully designed token flow if bearer tokens are chosen. Do not prescribe one as approved.
- Tokens must not be stored in `localStorage` merely for convenience; XSS exposure makes that a poor default.
- If bearer tokens are used, define expiry/refresh, storage, rotation, revocation, and socket handshake behavior before implementation.
- Frontend API client attaches credentials centrally; components never read/copy tokens into URLs, logs, analytics, or error reports.
- Socket authentication uses the handshake/session mechanism approved under D1. Avoid long-lived tokens in socket URLs/query strings because they leak through logs/history/proxies.
- `401` triggers session recovery; `403` does not trigger a login loop.
- Multiple tabs should converge on session expiry/logout; at minimum, protected queries fail safely and cache is cleared on auth transition.

### 9.5 Unauthorized access behavior

| Scenario | Frontend behavior |
|----------|-------------------|
| Not logged in (multi-user) | Login/recovery route; no protected Monitor data cached. |
| Session expired | Preserve form drafts locally only where safe; show session-expired notice and re-auth flow. Do not auto-replay mutations after re-auth without user confirmation. |
| Cross-owner Monitor URL | Safe not-found page; no existence signal beyond backend contract. |
| Socket unauthorized | Show disconnected/auth-required state; fall back only to REST requests the session is entitled to make. |
| API reachable but dashboard forbidden by deployment network | Show service unavailable/access guidance without internal topology. |

### 9.6 Future SaaS readiness

Design now to avoid a rewrite if D1 becomes multi-user:

- owner-scoped query keys and service functions;
- realtime adapter that can join authorized rooms;
- API client auth injection point;
- route guard seam;
- no global unscoped Monitor cache assumptions;
- per-owner quotas handled by backend responses (`409`/`429` UI states).

Do not build account/billing/team features speculatively. SaaS readiness means clean seams, not unapproved scope.

---

## 10. Security assessment

### 10.1 Security principles

- Backend authorization is authoritative; frontend checks are usability aids.
- Browser origin is not trusted merely because the React app is served by PulseWatch.
- Treat all API/socket payloads as untrusted until schema/runtime validation.
- Keep secrets server-side. Public frontend env vars must be safe if published.
- Prefer same-origin production deployment where practical to reduce CORS/credential complexity.
- HTTPS/TLS everywhere outside isolated local development; WSS for Socket.IO in production.

### 10.2 CORS

| Decision/control | Requirement |
|------------------|-------------|
| Allowed origins | Exact configured dashboard origin(s) from server env (`CLIENT_ORIGIN` concept from Activity 1). No wildcard with credentials. |
| Credentialed requests | `Access-Control-Allow-Credentials` only when D1 cookie/session design requires it and origin is explicitly trusted. |
| Methods/headers | Allow only required API methods and headers such as `Content-Type` and authorization if bearer design approved. |
| Socket.IO CORS | Apply the same origin policy to handshake/transport configuration. |
| Local development | Allow explicit localhost dev origins only in dev config; production config must not inherit permissive dev origins. |
| Errors | CORS failures surface as network errors; UI gives generic connectivity copy without exposing server config. |

CORS is not authentication or authorization. A non-browser client can ignore it; backend auth/rate limiting still applies.

### 10.3 CSRF

Applicability depends on D1:

| Auth design | CSRF posture |
|-------------|--------------|
| HttpOnly session cookie | Stateful cookie-authenticated writes require CSRF defenses: `SameSite` cookies as one layer, origin/Referer validation and/or anti-CSRF token pattern according to the chosen framework design. |
| Bearer token not automatically sent by browser | Classic CSRF risk is lower because requests require explicit header attachment, but token storage/xSS and header injection controls become central. |
| No auth/trusted local only | CSRF-like local browser attacks still matter if any browser on the trusted network can reach the API; network trust must be explicit. |

Socket handshakes that rely on cookies need the same origin/CSRF reasoning as REST. Safe-method semantics must be honored: `GET` endpoints never mutate Monitor state.

### 10.4 XSS and untrusted payload rendering

- React’s default text escaping is necessary but not sufficient if the app introduces `dangerouslySetInnerHTML`; MVP should avoid it entirely.
- Monitor names, URLs, error messages, and final URLs are rendered as text/attributes through safe React bindings.
- External links use safe `rel` behavior where `target=_blank` is ever introduced; safer default is same-tab or explicitly copied text for monitored URLs.
- URL display must not turn arbitrary API strings into executable `javascript:` links. Use text or validated `http/https` links only.
- A strict Content Security Policy should be defined for the deployed frontend (script/style/connection sources aligned to API/socket origins). Exact policy values depend on hosting/build choices.
- Never inject tokens or API responses into DOM via string HTML.
- Error boundaries and toasts render sanitized messages only.

### 10.5 Token and credential handling

- No MongoDB URI, Atlas credentials, server signing secrets, or scheduler secrets in frontend bundles/env.
- Frontend env vars such as API/socket URLs are public; naming/documentation must make that clear.
- Auth tokens/cookies follow §9.4.
- Socket clients must not place long-lived secrets in URLs.
- Browser error reporting/logging strips authorization headers, cookies, and secret-bearing query strings.

### 10.6 Input validation and injection defenses

Frontend:

- Mirror Activity 3 field/cross-field rules for immediate feedback.
- Encode filter values through URL search-parameter APIs; never concatenate unescaped user input into paths.
- Treat IDs/cursors as opaque strings.
- Limit file/import features—none in MVP.

Backend remains responsible for:

- scalar whitelisting and rejecting `$`/dotted operator keys;
- ObjectId validation;
- SSRF prevalidation/execution controls;
- duplicate checks;
- authorization/owner scoping;
- JSON body limits.

Frontend validation cannot prevent a direct API caller from bypassing the React app.

### 10.7 API rate limiting and abuse UX

Backend rate limits are authoritative. Frontend behavior:

- Disable duplicate submissions while a mutation is pending.
- On `429`, display safe retry guidance and honor `Retry-After` where provided.
- Do not retry POST/PUT/DELETE automatically after ambiguous failures.
- Polling backs off on `429` and repeated `503`.
- Forms preserve drafts after rate-limit errors.

### 10.8 Sensitive error disclosure

- Display only Activity 3’s sanitized `{error, details}` envelope.
- Do not show stack traces, Mongo/Mongoose details, internal IPs, blocked-address details, connection strings, or raw socket errors.
- Browser console may contain development diagnostics, but production error reporting must scrub tokens/cookies/secret query params.
- `404` copy for protected resources follows backend concealment policy.

### 10.9 WebSocket/Socket.IO security

- Authenticate handshake under D1 before joining owner/Monitor rooms.
- Authorize room joins server-side; client-supplied Monitor IDs do not grant access.
- A socket subscription confers read-only live updates; it cannot mutate Monitors.
- Apply per-connection rate/restrictions consistent with REST where the transport supports it.
- Validate event payload shape before cache patching; ignore malformed/unknown events safely.
- Use WSS behind TLS termination in production and validate proxy upgrade configuration.
- On logout/session expiry, disconnect and clear cache.
- Origin checks for socket handshake follow CORS policy.

### 10.10 Environment variables and secure communication

Server-only examples:

- `MONGODB_URI`;
- server port/host configuration;
- `CLIENT_ORIGIN` allowlist;
- pool/scheduler/executor operational settings;
- any auth/session signing secrets under D1.

Browser-safe examples:

- API base URL or same-origin `/api` path;
- Socket.IO base URL/path or same-origin default;
- public environment label.

Rules:

- `.env.example` documents placeholders without real secrets.
- Frontend build variables are inlined at build time by common tooling; never place secrets there expecting them to remain hidden.
- Production redirects HTTP→HTTPS at the hosting/proxy layer.
- Cookies, if adopted, use `Secure`, appropriate `HttpOnly`, and `SameSite` settings designed with CSRF policy.

### 10.11 Preventing frontend bypass of backend authorization

Acceptance rule: **every security-relevant decision must still hold with the React app removed.** Direct calls using curl or another client must receive the same `400/401/403/404/409/429` outcomes. Frontend guards, disabled buttons, hidden routes, and client validation are never cited as security controls in reviews.

---

## 11. Testing and integration verification

### 11.1 Test layers and seams

| Layer | Purpose | Recommended approach |
|-------|---------|----------------------|
| Component/unit | Formatting, derived display state, form validation, chart data mapping, dialogs | Vitest/Jest + React Testing Library; deterministic fixtures |
| API client/unit | URL construction, error mapping, abort/timeout, cache patch rules | Fake transport/fetch; contract fixtures |
| Hook/query integration | Loading/empty/error/success, mutations, invalidation, optimistic rollback | Mock API client + query cache test harness |
| Backend API integration | Activity 3 contracts against test MongoDB | Supertest-style tests with owner-scoped fixtures |
| Contract integration | Frontend models vs backend responses | Shared fixtures/examples; strict payload assertions in staging |
| E2E | Real browser → API → Mongo → engine → live update | Playwright or Cypress with controllable mock target and test DB |
| Accessibility/responsive | Keyboard, focus, headings, contrast checks, viewport layouts | Manual keyboard pass + automated a11y checks + screenshot/viewport tests |

Loopback mock targets for E2E still require the backend test seam described in Activity 3. Production SSRF policy must not gain a browser-configurable localhost bypass.

### 11.2 Component testing

- `StatusBadge` for Up/Down/Unknown/Paused, including text not color alone.
- Date/duration formatting for null timestamps, timeouts, long response times, and timezone display.
- Form validation:
  - empty/oversized name;
  - invalid scheme/credentials/whitespace URL;
  - interval bounds;
  - timeout/interval cross-field;
  - expected status bounds;
  - D5 method availability/warnings.
- `ConfirmDialog` focus trapping/return and Escape behavior.
- Chart component with empty, single-point, all-failure, timeout, and mixed series.
- Table/keyset controls with `hasNextPage` true/false.
- Error/empty/skeleton variants.

### 11.3 API integration testing

- Frontend hooks against a mocked Activity 3 client for each endpoint/status in §5.5.
- Real backend integration tests for:
  - create/list/detail/update/activate/delete;
  - logs keyset pagination;
  - stats windows and null metrics;
  - dashboard summary fields;
  - sanitized error envelope and field details;
  - duplicate `409`;
  - owner scoping if D1 multi-user;
  - scheduler side effects after mutations.
- Contract fixture test: sample Monitor/summary/stats/log/error payloads parse into frontend models without losing nullability.

### 11.4 End-to-end testing

Golden-path E2E:

1. Start backend + test MongoDB + controllable target.
2. Open Overview with zero Monitors; verify empty state.
3. Create a Monitor through the UI.
4. Verify server-normalized representation and Unknown state.
5. Advance/await first check; verify card/detail updates without manual navigation.
6. Force target failure sequence; verify latest fields, thresholded Down transition, history, stats, and charts.
7. Restore target; verify recovery to Up after one success.
8. Pause; verify no new PingLogs and Paused display.
9. Resume; verify checks resume.
10. Edit interval/target where safe; verify updated configuration and no stale duplicate schedule effects observable in history.
11. Delete only after D3 decision; verify chosen semantics.

Use fake timers or short test-only Monitor intervals through backend test fixtures. Do not weaken production minimum interval for browser tests.

### 11.5 Dashboard data-consistency testing

- Fixture with known Monitor states: summary counts equal backend counts; UI does not recount a partial list page.
- Fixture with 7 successes/3 failures: Detail stats show 70% uptime and correct counts.
- Empty stats window: `uptimePct: null` renders “No data,” not 0%/100%.
- Average latest response time null when no checks: renders “No data.”
- Live event with older `checkedAt` than cache: ignored.
- Live non-transition failure updates latest fields but does not change summary counts.
- Live transition triggers summary refetch and final counts match REST.
- Socket disconnect/reconnect: missed events are reconciled by REST refetch; no duplicate counts.
- Paused Monitor retains stored status internally but displays Paused and is excluded from active counts.

### 11.6 WebSocket/polling testing

- Socket.IO server emits only after persistence; fault-injected DB failure produces no event.
- Client connects once at app level even with Overview + Detail mounted.
- Listener cleanup on unmount/route change does not duplicate cache patches.
- Malformed/unknown event payloads are ignored without crashing.
- Disconnect: connection indicator changes, polling fallback starts.
- Reconnect: REST refetch occurs before trusting live state.
- Polling respects hidden tab/offline/`429` backoff rules.
- Owner-scoped rooms if D1 multi-user: user A cannot receive user B Monitor events.

### 11.7 Authentication testing (conditional on D1)

- Unauthenticated protected route/API behavior.
- Login/session expiry/logout cache clearing.
- Cross-owner Monitor ID returns backend concealment behavior; UI shows safe not-found.
- Account switch does not flash previous owner’s cached Monitors.
- Socket handshake rejects expired/unauthorized session.
- CSRF defenses if cookie auth is selected.
- Direct API calls bypassing React receive the same authorization outcomes.

If D1 remains single-user trusted-local, test that deployment documentation/config does not expose the API beyond the trusted boundary; do not fabricate a login flow in tests.

### 11.8 Error-state and responsive testing

Error scenarios:

- API `400` field details map to form fields.
- `409` duplicate keeps draft and offers safe recovery.
- `404` detail/log/stats states.
- `429` mutation/polling behavior.
- `503` stale-data labeling and retry.
- Network abort during navigation does not show a false error page.
- Partial panel failure leaves other panels usable.

Responsive/manual checks:

- 320px, 768px, 1024px, and desktop widths for Overview, Monitors, Detail, form, dialog.
- 200% zoom.
- Keyboard-only navigation through nav, filters, cards/table actions, forms, dialogs, pagination.
- Screen-reader pass for headings, badges, chart summaries, live-region behavior, and form errors.
- Reduced-motion setting.

### 11.9 Measurable acceptance criteria

Integration is acceptable when the following are demonstrated in automated tests or a recorded staging/browser run:

1. **Create flow:** UI-created Monitor returns `201`, displays server-normalized data, starts Unknown, and records its first check without a manual refresh requirement beyond live/polling update.
2. **Validation:** Invalid URL, interval, timeout cross-field, expected status, and unknown-field cases show safe client feedback; corresponding direct API calls still return sanitized `400` details.
3. **Duplicate handling:** Duplicate normalized URL/method returns `409` and the form remains recoverable.
4. **Pause/resume:** Pending toggle disables duplicate actions; server success confirms cache; forced failure rolls back optimistic state.
5. **Threshold visibility:** One failure after Up updates latest telemetry/history but does not falsely show Down; third consecutive failure shows Down after REST confirmation; one success recovers.
6. **Dashboard consistency:** Summary counts, paused count, average-last-response null handling, and failures-last-hour match fixture/backend responses exactly; UI never recounts a partial page.
7. **Statistics correctness:** 7-success/3-failure fixture shows 70% and correct counts; empty window shows null/no-data.
8. **History pagination:** Keyset “load older” returns subsequent non-overlapping rows in newest-first order until `hasNextPage` is false; live arrivals do not corrupt the active cursor view.
9. **Real-time resilience:** Persisted event patches visible Monitor within the staging test’s normal check cycle; disconnect activates polling; reconnect refetches REST and converges without duplicate/older state.
10. **Error isolation:** Forced stats failure does not blank Monitor detail configuration; forced summary failure does not turn Monitors Down.
11. **Responsive/accessibility:** Overview/list/detail/form/dialog pass keyboard traversal, visible focus, labeled controls, text status alternatives, and no page-level horizontal overflow at 320px/200% zoom checks.
12. **Authorization/security:** With D1 multi-user, cross-owner access and unauthorized socket subscriptions are denied by backend; with trusted single-user, deployment checks confirm API network boundary. In both cases, direct API bypass attempts receive backend enforcement.
13. **Delete semantics:** After D3 is decided, E2E proves the selected `200` soft-delete or `204` hard-delete outcome, navigation, cache removal, and history consequence.

---

## 12. Integration gap analysis

| Component | Required capability | Current repository state | Gap | Recommendation | Priority |
|-----------|---------------------|--------------------------|-----|---------------|----------|
| Frontend scaffolding/configuration | React app, router, build/env config | Missing | No runnable client | Phase 1 shell with safe public env handling | P0 |
| App shell/routing/layout | Overview, Monitors, Detail, forms, Settings, 404 | Missing | No navigation or page composition | §2 routes/layout; canonical Overview path | P0 |
| API client/service layer | Typed mapping, errors, abort, credentials seam | Missing | No backend integration boundary | Single client + endpoint modules per §5.7 | P0 |
| Server-state/query layer | Cache, invalidation, mutations, optimistic pause/resume | Missing | No data-fetching architecture | React Query-equivalent hooks; owner-scoped keys if D1 | P0 |
| Monitor forms | Create/edit with client validation | Missing | No management UI | Controlled form mirroring Activity 3 rules; GET/HEAD until D5 | P0 |
| Monitor list/detail | Cached telemetry, filters, actions | Missing | No operational views | Cards/table + detail composition per §2.7–§2.8 | P0 |
| Dashboard summary integration | Backend counts/averages/freshness | Missing | No KPI data source implemented | Use Activity 3 summary exactly; no partial-page recounting | P0 |
| Overall uptime KPI | Explicit fleet aggregation definition | Missing; contract undefined | “Overall uptime” is semantically ambiguous | Omit until backend defines method/window/inclusion; then add field | P1 decision |
| Recent activity feed | Bounded cross-Monitor recent checks | Missing; contract gap | Activity 3 has no global feed endpoint | Omit, label latest-per-Monitor, or approve backend endpoint/index review | P1 decision |
| Response-time charts/uptime bar | Chronological series and latest-N outcomes | Missing | No visualization layer | Chart from bounded history/stats; text alternatives | P1 |
| Incident derivation | Complete failure-run start/end/duration | Missing | Partial history can mis-derive incidents | Prefer backend derivation; frontend only from complete bounded data | P1 |
| PingLog history UI | Keyset pagination and filters | Missing | No history consumption layer | Load-older cursor flow; stale-on-live-event handling | P0/P1 |
| Socket.IO client/server | Persisted `monitor:status`, reconnect refetch | Missing | No live updates | §6.3 MVP guardrails; polling fallback | P1 |
| Polling fallback | Bounded refresh when socket unavailable | Missing | No resilience path | 30s working interval, hidden/offline/429 backoff | P1 |
| Auth/session integration | D1-dependent login, guards, cache isolation | Missing; D1 unresolved | Cannot finalize routes/CORS/socket auth | Decide D1 before implementation freeze; build seams now | P0 decision |
| CORS/CSRF/XSS controls | Origin policy, method defenses, CSP, safe rendering | Missing | No browser security configuration | §10 controls; no secrets in frontend env | P0 before network exposure |
| Rate-limit UX | 429 handling, duplicate-submit prevention | Missing | No mutation safeguards | Pending states, Retry-After, no blind write retries | P1 |
| Accessibility/responsive implementation | Keyboard, focus, labels, breakpoints, text alternatives | Missing | No UI to verify | §8 requirements built into components from first pass | P1 |
| Contract/E2E test harness | Mock API/target, fixtures, Playwright/Cypress equivalent | Missing | No integration evidence | §11 layers and acceptance criteria | P0/P1 |
| Deployment integration | Same-origin or split-origin build, HTTPS/WSS, env contract | Missing | No runnable composed system | Phase 7; verify proxy upgrades/CORS in staging | P1/P2 |
| Multi-instance realtime fan-out | Redis adapter/sticky sessions/event backbone | Missing; D6 unresolved | Single-instance socket assumption only | Defer until D6; polling fallback remains | P2 |

---

## 13. Development roadmap

### Phase 0 — Integration decisions and contract freeze

- **Objective:** Remove blockers that would force frontend rewrites.
- **Likely files/components:** architecture decision records for D1, D3, D5, D6, realtime transport/refresh, API model fixtures, env-var contract.
- **Dependencies:** Activities 1–4 reviewed; backend API design from Activity 3.
- **Deliverables:** decisions or explicit working assumptions documented; endpoint/response/error fixtures; CORS/auth/socket-auth approach per D1; delete copy/navigation rules per D3; method options per D5.
- **Verification criteria:** frontend can be scaffolded without inventing endpoint names, account flows, delete semantics, or transport payloads.
- **Potential integration failures:** choosing multi-user UI before backend owner scoping exists; assuming a global recent-activity/overall-uptime field that Activity 3 does not define.

### Phase 1 — Frontend shell, routing, and API client foundation

- **Objective:** Establish the React application shell and all backend communication seams.
- **Likely files/components:** `app/App`, `app/routes`, `app/providers`, `config/env`, `services/apiClient`, endpoint service modules, layout/navigation, query/cache provider.
- **Dependencies:** Phase 0; backend health endpoint available or stubbed by contract tests.
- **Deliverables:** responsive shell, route skeleton, public env validation, normalized error type, abort/timeout handling, service-health connection indicator.
- **Verification criteria:** unknown route renders shell 404; API client maps sample `400/404/409/429/503` fixtures; no secrets in client config; direct component code does not call raw fetch for PulseWatch APIs.
- **Potential integration failures:** hard-coded localhost API URLs leak into production; CORS errors mistaken for API errors; query cache keyed without session scope.

### Phase 2 — Read-only Monitor list, detail, dashboard, and history

- **Objective:** Prove the complete REST read path before management complexity.
- **Likely files/components:** Overview, Monitors list, Detail, history table, stats panel, charts/uptime bar, `useMonitors`, `useDashboardSummary`, `useMonitorStats`, `useMonitorLogs`.
- **Dependencies:** Activity 3 read endpoints; Activity 2 query behavior; test fixtures/mock target.
- **Deliverables:** summary KPIs, Monitor cards/table with cached telemetry, detail configuration, stats windows, keyset history, panel loading/empty/error states.
- **Verification criteria:** fixtures match backend responses; 7/3 stats render 70%; null metrics render no-data; history pages do not overlap; paused derivation correct.
- **Potential integration failures:** recounting partial pages; using live events before REST shape is stable; chart reversing order incorrectly; absent global feed/overall-uptime fields being fabricated client-side.

### Phase 3 — Monitor management workflows

- **Objective:** Implement create/edit/pause/resume/delete-conditional flows with server-confirmed state.
- **Likely files/components:** `MonitorForm`, `useMonitorForm`, validation utilities, confirm dialog, mutation hooks, toast/inline error surfaces.
- **Dependencies:** Phase 2; write endpoints; D3 for delete; D5 for method options/warnings.
- **Deliverables:** create/edit forms, client cross-field validation, field-error mapping, optimistic pause/resume with rollback, duplicate handling, scheduler-aware edit copy, delete flow after D3.
- **Verification criteria:** integration tests cover `201/200/400/404/409/429`; forced pause failure rolls back; edit prefill uses fresh detail; create does not auto-retry ambiguously.
- **Potential integration failures:** browser validation diverges from backend; stale form overwrites concurrent edit; optimistic state persists after error; delete copy promises semantics D3 has not chosen.

### Phase 4 — Real-time updates and polling fallback

- **Objective:** Add persisted live patches without weakening REST truth.
- **Likely files/components:** backend Socket.IO broadcaster (Activity 3 Phase 6), frontend realtime provider/client, `useRealtimeStatus`, cache patch/invalidation logic, connection indicator, polling fallback.
- **Dependencies:** Phases 2–3; transport decision R1; D1 socket authorization; D6 single-instance constraint acknowledged.
- **Deliverables:** one app-level connection, recency-guarded cache patches, transition-triggered summary refetch, reconnect REST reconciliation, bounded polling fallback with backoff/hidden-tab behavior.
- **Verification criteria:** disconnect/reconnect and malformed-event tests pass; no event before persistence; summary converges to REST after transitions; listeners do not duplicate.
- **Potential integration failures:** socket events replay assumptions; proxy blocks upgrades; multiple components open multiple sockets; stale event overwrites newer cache.

### Phase 5 — Authentication/authorization integration (D1-dependent)

- **Objective:** Integrate the chosen single-user or multi-user access model end to end.
- **Likely files/components:** auth provider, login/session route if multi-user, route guards, API credential injection, socket handshake auth, cache clearing on logout/account switch, CORS/CSRF middleware coordination.
- **Dependencies:** D1 decision; Activity 2 `ownerId` conditional index/query scope; Activity 3 endpoint authorization.
- **Deliverables:** protected routes/APIs/sockets, owner-scoped query keys, session-expiry behavior, secure cookie/token handling per approved design, deployment boundary for trusted single-user mode.
- **Verification criteria:** direct API/socket bypass tests deny unauthorized access; cross-owner IDs conceal correctly; logout clears cache/socket; account switch shows no prior-owner flash.
- **Potential integration failures:** token in URL/localStorage; route guard treated as security; stale cache across accounts; CSRF gap with cookie auth.

### Phase 6 — UX hardening, accessibility, and responsive verification

- **Objective:** Bring MVP surfaces to consistent, usable quality across viewports and input methods.
- **Likely files/components:** status badges, skeletons/empty/error components, dialogs, chart text alternatives, responsive layout refinements, focus/live-region utilities.
- **Dependencies:** Phases 2–4; visual tokens kept provisional.
- **Deliverables:** 320px-to-desktop layouts, keyboard/focus completeness, accessible forms/dialogs/charts, reduced-motion support, stale/live indicators.
- **Verification criteria:** §11.9 responsive/accessibility criteria pass; no color-only status; chart/table alternatives present; page-level horizontal overflow absent at contract widths.
- **Potential integration failures:** dense history table unusable on mobile; live updates spamming screen readers; chart canvas inaccessible; focus lost after dialogs/route changes.

### Phase 7 — Integrated staging, deployment, and contract drills

- **Objective:** Prove the composed React + Express + Atlas + engine + realtime system in a production-like environment.
- **Likely files/components:** build/deployment configuration, environment templates, reverse-proxy/TLS/WSS settings, E2E suites, runbook updates, contract fixtures.
- **Dependencies:** Phases 1–6; D8 Atlas tier for staging; D6 deployment topology explicit.
- **Deliverables:** same-origin or split-origin deployment, HTTPS/WSS, CORS allowlist verification, E2E golden path, load/visibility checks for dashboard queries and socket connections.
- **Verification criteria:** clean deploy serves frontend/API/socket; golden-path E2E passes; disconnect/reconnect and API-down states behave; no secrets in client bundle.
- **Potential integration failures:** proxy buffering WebSocket/SSE or blocking upgrades; mixed-content API/socket URLs; CORS origin mismatch; multiple backend instances duplicating scheduler work.

### Phase 8 — Scale-out and transport evolution

- **Objective:** Support multiple backend instances and, if justified, a leaner one-way transport without changing REST truth.
- **Likely files/components:** D6 queue/leader implementation, stable `checkId`, Socket.IO Redis adapter or SSE publisher, multi-instance deployment configuration.
- **Dependencies:** D6 and R1 revisited; Redis/event backbone deliberately provisioned if chosen.
- **Deliverables:** authorized cross-instance fan-out, duplicate-safe check persistence, transport adapter seam retained, updated runbooks/tests.
- **Verification criteria:** two-instance staging test shows one persisted check per scheduled slot and correct client fan-out; killing an instance does not corrupt history or counts after REST reconciliation.
- **Potential integration failures:** sticky-session-only scaling limits; duplicate scheduler events; queue redelivery creating duplicate UI updates (cache recency guard must absorb them).

---

## 14. Architectural decisions preserved

| ID | Decision | Current working recommendation | Integration impact | Status |
|----|----------|--------------------------------|--------------------|--------|
| D1 | Authentication and ownership: single-user trusted vs multi-user `ownerId` | Decide before schema/API/frontend freeze. Design seams for owner-scoped queries, guards, socket auth, cache isolation. Auth/abuse controls are P0 before any non-local/public exposure. | Determines login/session UI, route protection, query keys/scoping, CORS credentials/CSRF, socket handshake/rooms, quotas, token handling. | **Unresolved — blocks auth implementation freeze** |
| D3 | Monitor deletion semantics | Choose explicitly: soft-delete distinct from pause, soft-delete-as-pause, or hard delete. If soft distinct, amend schema with `deletedAt`. | Determines DELETE UI copy, confirmation wording, post-delete navigation, cache purge, history retention expectations. | **Unresolved — blocks delete implementation** |
| D5 | Supported HTTP methods | MVP GET/HEAD only. Enable POST/PUT/PATCH/DELETE only after side-effect/body/header policy and UI warnings are approved. | Form options, warnings, redirect semantics, acceptance tests. Full Activity 2 enum is not treated as MVP-approved. | **Unresolved — recommend GET/HEAD MVP** |
| D6 | Multi-instance monitoring/scheduling and `checkId` | Single scheduler MVP. Adopt deterministic stable `checkId` + unique index before multiple schedulers; add Socket.IO Redis adapter/sticky fan-out if multiple API instances serve sockets. | Limits deployment topology; affects live-event completeness and duplicate-history risk. | **Unresolved for scale-out; MVP single-instance constraint** |
| R1 | Real-time transport | Socket.IO MVP with REST polling fallback. SSE is the documented one-way migration alternative; raw WebSockets not recommended without bidirectional need. | Affects client adapter, proxy/TLS config, auth handshake, scaling adapter. Cache-patch semantics remain transport-independent. | **Working recommendation, not approved** |
| R2 | Dashboard refresh/polling interval | Working fallback: 30s while disconnected; pause/backoff hidden/offline/429. Live Socket.IO removes routine polling need. | Affects API load, freshness copy, test expectations. A user-configurable interval would need contract/UX decision. | **Unresolved — 30s is a proposal** |
| D2 | PingLog retention | Activity 2 working assumption: 35-day TTL. | Stats windows limited to 24h/7d/30d; UI must show no-data beyond retained evidence. | Confirm before TTL index creation |
| D4 | Duplicate Monitor identity | Normalized `(url, method)` per owner/single-user scope. | Create/edit `409` UX and form recovery copy. | Working assumption; confirm with D1 |
| D7 | Long-term analytics | TTL-only MVP; rollups later if >35-day reporting required. | No long-range UI promises beyond retention. | Deferred |
| D8 | Atlas tier/capabilities | Select/verify before staging/production. | Pool/query performance, transaction availability for hard delete, backup/PITR. | Unresolved — blocks production provisioning |
| D9 | Percentile latency | Averages/max MVP; percentiles later only if UI requires. | Chart/stats labels must not call averages percentiles. | Deferred |

Additional integration contract gaps requiring product/backend decisions before UI implementation:

| Gap | Why it matters | Recommendation |
|-----|----------------|----------------|
| Overall fleet uptime field | Ambiguous aggregation and currently absent from summary contract | Either omit KPI or add explicit backend field definition (method, window, inclusion, null behavior). |
| Global recent-activity feed | Current API has no bounded cross-Monitor recent PingLog endpoint | Omit, relabel latest-per-Monitor, or approve a backend endpoint with index/query review. |
| Backend incident derivation endpoint/shape | Frontend derivation from partial pages can be wrong | Prefer backend incidents contract or restrict UI derivation to complete bounded data with clear labeling. |

---

## 15. Consistency notes and implementation guardrails

1. **No invented endpoints.** Frontend integration uses Activity 3 §9 routes and envelopes exactly. Proposed additions in §4.5/§14 are labeled gaps/decisions, not existing contracts.
2. **REST is truth.** Socket.IO events accelerate updates after persistence; reconnect and uncertainty resolve through REST.
3. **Backend calculates; frontend formats.** Counts, uptime, averages, and recent failures are not recomputed from partial client pages.
4. **Monitor cache semantics are preserved.** Cards/detail use Activity 2 cached telemetry; PingLogs remain immutable history.
5. **Failure policy is visible correctly.** Latest-check fields update on every persisted check; stored Down requires Activity 3’s third consecutive failure.
6. **No Redis/distributed assumption.** MVP realtime/scheduler topology is single-instance until D6/R1 evolve deliberately.
7. **D1/D3/D5 are not silently resolved.** Auth, delete, and method choices in this document are conditional working recommendations.
8. **Security lives on the backend.** Route guards, disabled buttons, and client validation never substitute for authorization, CORS/CSRF controls, SSRF policy, or rate limiting.
9. **Simple responsive MVP.** Shell/pages/components are structured for maintainability without locking a final visual theme or component library.
10. **Accessibility from the first implementation pass.** Status text alternatives, keyboard/focus behavior, form errors, chart summaries, and responsive layouts are acceptance criteria—not a later polish phase.

---

*End of Activity 4 deliverable. Analysis only — no application code, configuration, dependencies, prior documents, Git configuration, or commits were created or modified by this assessment.*
