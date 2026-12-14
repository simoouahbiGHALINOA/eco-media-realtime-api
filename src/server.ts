import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { withPlatform } from "./platform.js";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_RELEASES = 1_000;
const MAX_TELEMETRY_EVENTS = 5_000;
const MAX_BATCH_SIZE = 100;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const RELEASE_STATUSES = ["draft", "scheduled", "published", "archived"] as const;
const TELEMETRY_KINDS = ["impression", "play", "completion", "reaction"] as const;
type ReleaseStatus = (typeof RELEASE_STATUSES)[number];
type TelemetryKind = (typeof TELEMETRY_KINDS)[number];
export interface MediaRelease {
  id: string;
  title: string;
  status: ReleaseStatus;
  channel: string;
  scheduledAt?: string;
  createdAt: string;
}
export interface AudienceEvent {
  id: string;
  releaseId: string;
  kind: TelemetryKind;
  occurredAt: string;
  value?: number;
}
interface AudienceCounts { releaseId: string; impressions: number; plays: number; completions: number; reactions: number; }
class ApiError extends Error {
  constructor(message: string, readonly status: number = 400) { super(message); }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function requiredText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.trim().length > maxLength) {
    throw new ApiError(`${field} must be a non-empty string of at most ${maxLength} characters`);
  }
  return value.trim();
}
function timestamp(value: unknown, field: string, defaultToNow = false): string {
  const result = value === undefined && defaultToNow ? new Date().toISOString() : value;
  if (typeof result !== "string" || !Number.isFinite(Date.parse(result))) throw new ApiError(`${field} must be an ISO timestamp`);
  return new Date(result).toISOString();
}
function parseRelease(value: unknown): MediaRelease {
  if (!isObject(value)) throw new ApiError("release must be a JSON object");
  const status = value.status;
  if (typeof status !== "string" || !RELEASE_STATUSES.includes(status as ReleaseStatus)) throw new ApiError(`status must be one of ${RELEASE_STATUSES.join(", ")}`);
  const scheduledAt = value.scheduledAt === undefined ? undefined : timestamp(value.scheduledAt, "scheduledAt");
  return {
    id: requiredText(value.id, "id", 80),
    title: requiredText(value.title, "title", 160),
    status: status as ReleaseStatus,
    channel: requiredText(value.channel, "channel", 60),
    ...(scheduledAt === undefined ? {} : { scheduledAt }),
    createdAt: new Date().toISOString()
  };
}
function parseEvent(value: unknown): AudienceEvent {
  if (!isObject(value)) throw new ApiError("each telemetry event must be a JSON object");
  if (typeof value.kind !== "string" || !TELEMETRY_KINDS.includes(value.kind as TelemetryKind)) throw new ApiError(`kind must be one of ${TELEMETRY_KINDS.join(", ")}`);
  if (value.value !== undefined && (typeof value.value !== "number" || !Number.isFinite(value.value) || value.value < 0)) throw new ApiError("value must be a non-negative finite number");
  return {
    id: requiredText(value.id, "event id", 80),
    releaseId: requiredText(value.releaseId, "releaseId", 80),
    kind: value.kind as TelemetryKind,
    occurredAt: timestamp(value.occurredAt, "occurredAt", true),
    ...(value.value === undefined ? {} : { value: value.value as number })
  };
}
async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buffer.byteLength;
    if (size > MAX_BODY_BYTES) throw new ApiError("request body exceeds 64 KiB", 413);
    chunks.push(buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; }
  catch { throw new ApiError("request body must contain valid JSON"); }
}
function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}
function pageSize(value: string | null): number {
  if (value === null) return DEFAULT_PAGE_SIZE;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_PAGE_SIZE) throw new ApiError(`limit must be an integer from 1 to ${MAX_PAGE_SIZE}`);
  return parsed;
}

export function createMediaServer(): Server {
  const releases: MediaRelease[] = [];
  const events: AudienceEvent[] = [];
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "GET" && url.pathname === "/health") return send(response, 200, { status: "ok", service: "eco-media-realtime-api" });
      if (request.method === "GET" && url.pathname === "/releases") return send(response, 200, { releases: releases.slice(-MAX_PAGE_SIZE).reverse() });
      if (request.method === "POST" && url.pathname === "/releases") {
        const release = parseRelease(await readJson(request));
        if (releases.some((item) => item.id === release.id)) throw new ApiError("release id already exists", 409);
        if (releases.length >= MAX_RELEASES) throw new ApiError("release capacity reached", 503);
        releases.push(release);
        return send(response, 201, release);
      }
      if (request.method === "POST" && url.pathname === "/telemetry") {
        const input = await readJson(request);
        if (!isObject(input) || !Array.isArray(input.events)) throw new ApiError("body must contain an events array");
        if (input.events.length < 1 || input.events.length > MAX_BATCH_SIZE) throw new ApiError(`events must contain 1 to ${MAX_BATCH_SIZE} records`);
        const batch = input.events.map(parseEvent);
        if (batch.some((event) => !releases.some((release) => release.id === event.releaseId))) throw new ApiError("every telemetry releaseId must refer to an existing release");
        const ids = new Set(events.map((event) => event.id));
        for (const event of batch) {
          if (ids.has(event.id)) throw new ApiError(`duplicate telemetry id: ${event.id}`, 409);
          ids.add(event.id);
        }
        events.push(...batch);
        if (events.length > MAX_TELEMETRY_EVENTS) events.splice(0, events.length - MAX_TELEMETRY_EVENTS);
        return send(response, 202, { accepted: batch.length, retained: events.length });
      }
      if (request.method === "GET" && url.pathname === "/telemetry") {
        const limit = pageSize(url.searchParams.get("limit"));
        const releaseId = url.searchParams.get("releaseId");
        const filtered = events.filter((event) => releaseId === null || event.releaseId === releaseId);
        const records = filtered.slice(-limit).reverse();
        return send(response, 200, { events: records, retained: filtered.length, limit });
      }
      if (request.method === "GET" && url.pathname === "/audience") {
        const releaseId = url.searchParams.get("releaseId");
        const scoped = events.filter((event) => releaseId === null || event.releaseId === releaseId);
        const counts = new Map<string, AudienceCounts>();
        for (const event of scoped) {
          const count = counts.get(event.releaseId) ?? { releaseId: event.releaseId, impressions: 0, plays: 0, completions: 0, reactions: 0 };
          if (event.kind === "impression") count.impressions += 1;
          if (event.kind === "play") count.plays += 1;
          if (event.kind === "completion") count.completions += 1;
          if (event.kind === "reaction") count.reactions += 1;
          counts.set(event.releaseId, count);
        }
        return send(response, 200, { audience: [...counts.values()] });
      }
      return send(response, 404, { error: "not found" });
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 500;
      return send(response, status, { error: error instanceof Error ? error.message : "internal server error" });
    }
  });
  return withPlatform(server, "eco-media-realtime-api");
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const port = Number(process.env.PORT ?? 4173);
  const host = process.env.HOST ?? "127.0.0.1";
  createMediaServer().listen(port, host, () => console.log(`eco-media-realtime-api listening on http://${host}:${port}`));
}
