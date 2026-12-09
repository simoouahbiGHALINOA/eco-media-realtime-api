# eco-media-realtime-api

A strict TypeScript HTTP API for managing media releases and collecting bounded audience telemetry.

## Run and validate

Requires Node.js 22 or newer.

```powershell
npm ci
npm run lint
npm run check
npm test
npm run build
npm start
```

The service listens on `127.0.0.1:4173` by default. Set `PORT` and `HOST` to override it.

## HTTP API

- `GET /health` — liveness and service name.
- `GET /releases` — latest 100 releases.
- `POST /releases` — create `{ "id", "title", "status", "channel", "scheduledAt?" }`; statuses are `draft`, `scheduled`, `published`, or `archived`.
- `POST /telemetry` — ingest `{ "events": [{ "id", "releaseId", "kind", "occurredAt?", "value?" }] }`. Kinds are `impression`, `play`, `completion`, and `reaction`.
- `GET /telemetry?releaseId=<id>&limit=50` — newest retained events, maximum page size 100.
- `GET /audience?releaseId=<id>` — aggregate audience counts by release.

Example:

```powershell
curl.exe -H "Content-Type: application/json" -d '{"id":"premiere-1","title":"Launch","status":"published","channel":"web"}' http://127.0.0.1:4173/releases
curl.exe -H "Content-Type: application/json" -d '{"events":[{"id":"evt-1","releaseId":"premiere-1","kind":"play"}]}' http://127.0.0.1:4173/telemetry
```

## Bounds and runtime model

JSON requests are limited to 64 KiB, telemetry batches to 100 events, retained telemetry to 5,000 events (oldest events are evicted), and release records to 1,000. Event IDs are checked for duplicates while retained. State is intentionally in-memory and resets on process restart; use a durable event store for production deployments.

See [architecture](docs/architecture.md) and the [project site](docs/index.html).
