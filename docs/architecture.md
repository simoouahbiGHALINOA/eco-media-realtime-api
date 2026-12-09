# Architecture

The API separates release metadata from high-volume audience events. Both are stored in bounded in-memory collections so telemetry growth cannot consume unbounded process memory.

```text
HTTP client
   | JSON (64 KiB maximum)
   v
HTTP router -> strict request/domain validation -> bounded release store
                                         |         -> 5,000-event telemetry ring
                                         |         -> audience aggregation
                                         +-> JSON responses
```

## Data flow

1. A release is created with a unique ID, title, publication status, and channel.
2. Telemetry batches reference existing release IDs and carry a unique event ID, a supported audience event kind, and an optional timestamp/value.
3. Accepted events are appended in arrival order. When the 5,000-event capacity is exceeded, oldest events are evicted.
4. Reads return newest-first pages; audience summaries count each retained event by release and event kind.

## Safety and operational limits

The API validates JSON shape and values before mutating state, rejects duplicate release/event IDs (within retained event history), caps batch and request sizes, and bounds release and telemetry storage. This starter is process-local and unauthenticated; deploy behind an identity-aware gateway and replace its memory store when persistence or multi-instance consistency is required.
