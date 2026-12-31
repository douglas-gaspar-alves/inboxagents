ALTER TABLE api_tokens ADD COLUMN window_minute INTEGER NOT NULL DEFAULT 0;
ALTER TABLE api_tokens ADD COLUMN request_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE api_tokens ADD COLUMN rotated_at TEXT;

INSERT INTO inboxagents_schema (version) VALUES (5);
