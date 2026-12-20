-- One row per unique event: the deduplication key and what the delivery evidence asks for.
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  delivery_id TEXT NOT NULL,
  type TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  resource_version INTEGER NOT NULL,
  secret_version INTEGER NOT NULL,
  received_at INTEGER NOT NULL
);
-- One row per verified attempt, retries included: APPLIED, STALE_VERSION, TEST, IGNORED or DUPLICATE.
CREATE TABLE IF NOT EXISTS deliveries (
  delivery_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  code TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS deliveries_by_event ON deliveries (event_id, received_at);
-- The reference business effect: the latest issuance state read from the API and a counter.
CREATE TABLE IF NOT EXISTS issuances (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  state TEXT NOT NULL,
  version INTEGER NOT NULL,
  effects INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
