-- A marker for readiness checks and a deduplicated receipt for infrastructure probes.
CREATE TABLE inboxagents_schema (
    version INTEGER PRIMARY KEY,
    installed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO inboxagents_schema (version) VALUES (1);

CREATE TABLE event_receipts (
    event_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
