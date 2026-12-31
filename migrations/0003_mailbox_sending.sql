ALTER TABLE mail_receipts ADD COLUMN direction TEXT NOT NULL DEFAULT 'in';
ALTER TABLE mail_receipts ADD COLUMN parse_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE mail_receipts ADD COLUMN from_header TEXT NOT NULL DEFAULT '';
ALTER TABLE mail_receipts ADD COLUMN date_header TEXT;
ALTER TABLE mail_receipts ADD COLUMN in_reply_to TEXT;
ALTER TABLE mail_receipts ADD COLUMN references_header TEXT NOT NULL DEFAULT '';
ALTER TABLE mail_receipts ADD COLUMN preview TEXT NOT NULL DEFAULT '';
ALTER TABLE mail_receipts ADD COLUMN text_size INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mail_receipts ADD COLUMN html_size INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mail_receipts ADD COLUMN attachment_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mail_receipts ADD COLUMN read_at TEXT;
ALTER TABLE mail_receipts ADD COLUMN starred_at TEXT;
ALTER TABLE mail_receipts ADD COLUMN archived_at TEXT;
ALTER TABLE mail_receipts ADD COLUMN deleted_at TEXT;
ALTER TABLE mail_receipts ADD COLUMN parsed_kv_key TEXT;
ALTER TABLE mail_receipts ADD COLUMN provider_message_id TEXT;
ALTER TABLE mail_receipts ADD COLUMN send_status TEXT NOT NULL DEFAULT '';
ALTER TABLE mail_receipts ADD COLUMN client_token TEXT;
ALTER TABLE mail_receipts ADD COLUMN to_addresses TEXT NOT NULL DEFAULT '[]';
ALTER TABLE mail_receipts ADD COLUMN cc_addresses TEXT NOT NULL DEFAULT '[]';
ALTER TABLE mail_receipts ADD COLUMN bcc_addresses TEXT NOT NULL DEFAULT '[]';

CREATE INDEX mail_receipts_direction_received
    ON mail_receipts (direction, received_at DESC);
CREATE INDEX mail_receipts_mailbox_flags
    ON mail_receipts (deleted_at, archived_at, read_at, received_at DESC);
CREATE UNIQUE INDEX mail_receipts_client_token
    ON mail_receipts (client_token)
    WHERE client_token IS NOT NULL;

INSERT INTO inboxagents_schema (version) VALUES (3);
