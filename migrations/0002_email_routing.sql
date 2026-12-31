CREATE TABLE mail_receipts (
    id TEXT PRIMARY KEY,
    recipient TEXT NOT NULL,
    sender TEXT NOT NULL,
    message_id TEXT,
    subject TEXT NOT NULL DEFAULT '',
    raw_size INTEGER NOT NULL,
    kv_key TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'stored', 'queued', 'indexed')),
    received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (recipient, message_id)
);

CREATE INDEX mail_receipts_recipient_received
    ON mail_receipts (recipient, received_at DESC);

INSERT INTO inboxagents_schema (version) VALUES (2);
