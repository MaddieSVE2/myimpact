# Performance Strategy

## Architecture and hot paths
- pnpm/TypeScript monorepo: Express 5 API, PostgreSQL via Drizzle/node-postgres (10-connection pool), React/Vite frontend and a Node static/slug-SSR server.
- Member home loads organisation prompts; History loads record details and several annual aggregation endpoints. Signed-in Sidekick requests perform organisation and quota checks before starting AI output.
- Organisation dashboards consume stats, activities and pulse summaries. Approvals navigation polls `/api/org/verifications/pending-count` every 60 seconds.
- Autoscale API runs scheduled jobs inside authenticated HTTP requests. Jobs share an advisory lock, so reducing job database round trips also reduces lock/request duration. Do not recommend unawaited work after an autoscale response.

## Evidenced data/load characteristics
- Deployment seed logs on 2026-11-27 report 10,238 existing university students, 5,362 existing university activity records (plus three inserted), and 4,757 existing university survey responses. These are synthetic demo data in the deployed application, not estimates of organic adoption or total table counts.
- Push reminders took 7,144 ms for 111 candidates on 2026-11-26 and 7,638 ms for 112 candidates on 2026-11-28, with no notifications sent in either run.
- Calendar-sync deployment entries in the reviewed window have zero sources. Calendar latency findings are conditional source findings, not measured active-user latency.
- Impact records, survey responses, analytics events and email logs grow with usage. Live database row counts and query plans were unavailable in scan mode.

## Performance budgets
- Existing Lighthouse CI and gzip bundle budgets are documented in replit.md and the checked-in Lighthouse/bundle configurations. This scan did not run builds, Lighthouse or application-controlled tools.

## Dismissed categories
- None known; no seeded existing performance issues were present for task 1024.

## Scan rules and durable constraints
- Read-only source/schema and deployment-log analysis; no live database execution or benchmark requests that could mutate state.
- Preserve organisation consent, former-member cutoff, group scope, twin-deduplication and survey anonymity semantics when optimising queries.
- Request-scoped calendar credential reuse must retain fail-closed ownership checks; no long-lived shared credential cache.
- New findings are grouped only as Latency and Data layer. Distinguish measured job timings from source-evidenced conditional scaling risks.
