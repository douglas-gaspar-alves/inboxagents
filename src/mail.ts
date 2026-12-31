import PostalMime from "postal-mime";
import type { Address, Attachment as ParsedAttachment, Email as ParsedEmail } from "postal-mime";

export const MAX_MAIL_BYTES = 25 * 1024 * 1024;

export interface MailReceiptRow {
	id: string;
	kv_key: string;
	status: string;
}

export interface MessageRow {
	id: string;
	direction: string;
	recipient: string;
	sender: string;
	message_id: string | null;
	subject: string;
	raw_size: number;
	kv_key: string;
	status: string;
	received_at: string;
	parse_status: string;
	from_header: string;
	date_header: string | null;
	in_reply_to: string | null;
	references_header: string;
	preview: string;
	text_size: number;
	html_size: number;
	attachment_count: number;
	read_at: string | null;
	starred_at: string | null;
	archived_at: string | null;
	deleted_at: string | null;
	parsed_kv_key: string | null;
	provider_message_id: string | null;
	send_status: string;
	client_token: string | null;
	to_addresses: string;
	cc_addresses: string;
	bcc_addresses: string;
}

export interface StoredMailbox {
	name: string;
	address: string;
}

export interface StoredAttachment {
	index: number;
	filename: string;
	mimeType: string;
	disposition: string;
	contentId?: string;
	description?: string;
	size: number;
	kvKey: string;
}

export interface StoredMessage {
	version: 1;
	direction: "in" | "out";
	headers: Array<{ key: string; value: string }>;
	from: Array<StoredMailbox>;
	to: Array<StoredMailbox>;
	cc: Array<StoredMailbox>;
	bcc: Array<StoredMailbox>;
	replyTo: Array<StoredMailbox>;
	subject: string;
	messageId: string | null;
	inReplyTo: string | null;
	references: string;
	date: string | null;
	text: string;
	html: string;
	attachments: Array<StoredAttachment>;
}

export const MESSAGE_COLUMNS = [
	"id",
	"direction",
	"recipient",
	"sender",
	"message_id",
	"subject",
	"raw_size",
	"kv_key",
	"status",
	"received_at",
	"parse_status",
	"from_header",
	"date_header",
	"in_reply_to",
	"references_header",
	"preview",
	"text_size",
	"html_size",
	"attachment_count",
	"read_at",
	"starred_at",
	"archived_at",
	"deleted_at",
	"parsed_kv_key",
	"provider_message_id",
	"send_status",
	"client_token",
	"to_addresses",
	"cc_addresses",
	"bcc_addresses",
].join(", ");

export function cleanHeader(value: string | null | undefined, limit: number): string {
	let cleaned = "";
	for (const character of value ?? "") {
		const code = character.codePointAt(0) ?? 0;
		cleaned += code < 32 || code === 127 ? " " : character;
		if (cleaned.length >= limit) {
			break;
		}
	}
	return cleaned.trim().slice(0, limit);
}

export function decodeBase64(value: string): Uint8Array {
	const cleaned = value.replaceAll(/\s+/g, "");
	const binary = atob(cleaned);
	const bytes = new Uint8Array(binary.length);
	const chunk = 32_768;
	for (let offset = 0; offset < binary.length; offset += chunk) {
		const part = binary.slice(offset, offset + chunk);
		for (let index = 0; index < part.length; index++) {
			bytes[offset + index] = part.charCodeAt(index);
		}
	}
	return bytes;
}

export function stripHtml(html: string): string {
	return html
		.replaceAll(/<script[\s\S]*?<\/script>/gi, " ")
		.replaceAll(/<style[\s\S]*?<\/style>/gi, " ")
		.replaceAll(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
		.replaceAll(/<br\s*\/?>/gi, "\n")
		.replaceAll(/<[^>]+>/g, "")
		.replaceAll(/&nbsp;/gi, " ")
		.replaceAll(/&amp;/gi, "&")
		.replaceAll(/&lt;/gi, "<")
		.replaceAll(/&gt;/gi, ">")
		.replaceAll(/&quot;/gi, '"')
		.replaceAll(/&#39;|&apos;/gi, "'")
		.replaceAll(/[ \t]+/g, " ")
		.replaceAll(/\n{3,}/g, "\n\n")
		.trim();
}

export function previewText(text: string): string {
	return text.replaceAll(/\s+/g, " ").trim().slice(0, 500);
}

function acceptedRecipient(recipient: string, env: Env): boolean {
	const [local, domainPart] = recipient.split("@");
	if (
		recipient.split("@").length !== 2 ||
		!local ||
		local.length > 64 ||
		local.startsWith(".") ||
		recipient.includes("..") ||
		domainPart !== env.MAIL_DOMAIN
	) {
		return false;
	}
	const catchAll: string = env.MAIL_CATCH_ALL;
	if (catchAll === "true") {
		return /^[a-z0-9_+.-]+$/.test(local);
	}
	if (recipient === env.MAIL_ADDRESS) {
		return true;
	}
	const [base] = env.MAIL_ADDRESS.split("@");
	return Boolean(base) && recipient.startsWith(`${base}+`) && recipient.length > base.length + 1;
}

async function findReceipt(
	env: Env,
	recipient: string,
	messageId: string | null,
): Promise<MailReceiptRow | null> {
	if (!messageId) {
		return null;
	}
	return env.DB.prepare(
		"SELECT id, kv_key, status FROM mail_receipts WHERE recipient = ? AND message_id = ?",
	)
		.bind(recipient, messageId)
		.first<MailReceiptRow>();
}

async function enqueueReceipt(env: Env, receipt: MailReceiptRow): Promise<void> {
	if (receipt.status === "queued" || receipt.status === "indexed") {
		return;
	}
	await env.EVENTS.send({ type: "mail.received", id: receipt.id });
	await env.DB.prepare(
		"UPDATE mail_receipts SET status = 'queued' WHERE id = ? AND status IN ('pending', 'stored')",
	)
		.bind(receipt.id)
		.run();
}

export async function receiveEmail(message: ForwardableEmailMessage, env: Env): Promise<void> {
	const recipient = message.to.trim().toLowerCase();
	if (!acceptedRecipient(recipient, env)) {
		message.setReject("Recipient is not accepted by this mailbox.");
		return;
	}
	if (message.rawSize > MAX_MAIL_BYTES) {
		message.setReject("Message is too large.");
		return;
	}

	const messageId = cleanHeader(message.headers.get("message-id"), 4096) || null;
	const existing = await findReceipt(env, recipient, messageId);
	if (existing && existing.status !== "pending") {
		await enqueueReceipt(env, existing);
		return;
	}

	// Buffer the single-use MIME stream once, after cheap validation/deduplication.
	const raw = await new Response(message.raw).arrayBuffer();
	if (raw.byteLength > MAX_MAIL_BYTES) {
		message.setReject("Message is too large.");
		return;
	}

	const sender = cleanHeader(message.from, 320);
	const subject = cleanHeader(message.headers.get("subject"), 998);
	let receipt = existing;
	if (!receipt) {
		const id = crypto.randomUUID();
		try {
			await env.DB.prepare(
				`INSERT INTO mail_receipts
				 (id, recipient, sender, message_id, subject, raw_size, kv_key, status)
				 VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
			)
				.bind(id, recipient, sender, messageId, subject, raw.byteLength, `mail/${id}/raw.eml`)
				.run();
			receipt = { id, kv_key: `mail/${id}/raw.eml`, status: "pending" };
		} catch (error) {
			const raced = await findReceipt(env, recipient, messageId);
			if (!raced || !(error instanceof Error) || !error.message.includes("UNIQUE constraint")) {
				throw error;
			}
			receipt = raced;
			if (receipt.status !== "pending") {
				await enqueueReceipt(env, receipt);
				return;
			}
		}
	}

	if (receipt.status === "stored") {
		await enqueueReceipt(env, receipt);
		return;
	}
	await env.MAIL.put(receipt.kv_key, raw);
	await env.DB.prepare(
		"UPDATE mail_receipts SET sender = ?, subject = ?, raw_size = ?, status = 'stored' WHERE id = ?",
	)
		.bind(sender, subject, raw.byteLength, receipt.id)
		.run();
	await enqueueReceipt(env, { ...receipt, status: "stored" });
}

export function flattenAddresses(
	addresses: Address | Array<Address> | undefined,
): Array<StoredMailbox> {
	if (!addresses) {
		return [];
	}
	const list = Array.isArray(addresses) ? addresses : [addresses];
	return list
		.flatMap((address) =>
			"group" in address && address.group
				? address.group
				: [{ name: address.name, address: address.address }],
		)
		.map((mailbox) => ({
			name: cleanHeader(mailbox.name, 200),
			address: cleanHeader(mailbox.address, 320).toLowerCase(),
		}))
		.filter((mailbox) => mailbox.address.includes("@"));
}

export function formatMailboxes(mailboxes: Array<StoredMailbox>): string {
	return mailboxes
		.map((mailbox) => (mailbox.name ? `${mailbox.name} <${mailbox.address}>` : mailbox.address))
		.join(", ")
		.slice(0, 2000);
}

function attachmentBytes(attachment: ParsedAttachment): Uint8Array {
	if (typeof attachment.content === "string") {
		return attachment.encoding === "base64"
			? decodeBase64(attachment.content)
			: new TextEncoder().encode(attachment.content);
	}
	return ArrayBuffer.isView(attachment.content)
		? new Uint8Array(
				attachment.content.buffer,
				attachment.content.byteOffset,
				attachment.content.byteLength,
			)
		: new Uint8Array(attachment.content);
}

function headerValue(parsed: ParsedEmail, key: string): string {
	return cleanHeader(parsed.headers.find((header) => header.key === key)?.value, 8192);
}

export async function getMessageRow(env: Env, id: string): Promise<MessageRow | null> {
	return env.DB.prepare(`SELECT ${MESSAGE_COLUMNS} FROM mail_receipts WHERE id = ?`)
		.bind(id)
		.first<MessageRow>();
}

export async function parseAndStore(
	env: Env,
	row: Pick<MessageRow, "id" | "kv_key" | "sender" | "subject" | "message_id" | "parse_status">,
): Promise<void> {
	if (row.parse_status === "parsed") {
		await env.DB.prepare(
			"UPDATE mail_receipts SET status = 'indexed' WHERE id = ? AND status != 'pending'",
		)
			.bind(row.id)
			.run();
		return;
	}
	const raw = await env.MAIL.get(row.kv_key, "arrayBuffer");
	if (!raw) {
		throw new Error("missing_raw");
	}

	let parsed: ParsedEmail;
	try {
		parsed = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" });
	} catch {
		await env.DB.prepare(
			"UPDATE mail_receipts SET parse_status = 'failed', status = 'indexed', parsed_kv_key = NULL WHERE id = ?",
		)
			.bind(row.id)
			.run();
		return;
	}

	const attachments: Array<StoredAttachment> = [];
	for (const [index, attachment] of parsed.attachments.entries()) {
		const bytes = attachmentBytes(attachment);
		const kvKey = `mail/${row.id}/attachments/${index}`;
		await env.MAIL.put(kvKey, bytes);
		const stored: StoredAttachment = {
			index,
			filename: cleanHeader(attachment.filename, 255) || `attachment-${index + 1}`,
			mimeType: cleanHeader(attachment.mimeType, 255) || "application/octet-stream",
			disposition:
				cleanHeader(attachment.disposition, 50) || (attachment.related ? "inline" : "attachment"),
			size: bytes.byteLength,
			kvKey,
		};
		if (attachment.contentId) {
			stored.contentId = cleanHeader(attachment.contentId, 255);
		}
		if (attachment.description) {
			stored.description = cleanHeader(attachment.description, 500);
		}
		attachments.push(stored);
	}

	const from = flattenAddresses(parsed.from);
	const to = flattenAddresses(parsed.to);
	const text = parsed.text ?? (parsed.html ? stripHtml(parsed.html) : "");
	const html = parsed.html ?? "";
	const stored: StoredMessage = {
		version: 1,
		direction: "in",
		headers: parsed.headers.map((header) => ({
			key: header.key,
			value: cleanHeader(header.value, 8192),
		})),
		from,
		to,
		cc: flattenAddresses(parsed.cc),
		bcc: flattenAddresses(parsed.bcc),
		replyTo: flattenAddresses(parsed.replyTo),
		subject: cleanHeader(parsed.subject, 998) || row.subject,
		messageId: cleanHeader(parsed.messageId, 4096) || row.message_id,
		inReplyTo: cleanHeader(parsed.inReplyTo, 4096) || null,
		references: cleanHeader(parsed.references, 8192) || headerValue(parsed, "references"),
		date: cleanHeader(parsed.date, 998) || headerValue(parsed, "date") || null,
		text,
		html,
		attachments,
	};
	const parsedKey = `mail/${row.id}/parsed.json`;
	await env.MAIL.put(parsedKey, JSON.stringify(stored));
	const encoder = new TextEncoder();
	await env.DB.prepare(
		`UPDATE mail_receipts
		 SET parse_status = 'parsed', status = 'indexed', subject = ?, from_header = ?,
		     date_header = ?, in_reply_to = ?, references_header = ?, preview = ?,
		     text_size = ?, html_size = ?, attachment_count = ?, parsed_kv_key = ?
		 WHERE id = ?`,
	)
		.bind(
			stored.subject,
			formatMailboxes(from) || row.sender,
			stored.date,
			stored.inReplyTo,
			stored.references,
			previewText(text),
			encoder.encode(text).byteLength,
			encoder.encode(html).byteLength,
			attachments.length,
			parsedKey,
			row.id,
		)
		.run();
}

export async function loadStoredMessage(
	env: Env,
	row: MessageRow,
): Promise<{ row: MessageRow; message: StoredMessage | null }> {
	let current = row;
	if (
		current.direction === "in" &&
		current.parse_status === "pending" &&
		current.status !== "pending"
	) {
		await parseAndStore(env, current);
		current = (await getMessageRow(env, current.id)) ?? current;
	}
	if (current.parse_status !== "parsed" || !current.parsed_kv_key) {
		return { row: current, message: null };
	}
	const message = await env.MAIL.get<StoredMessage>(current.parsed_kv_key, "json");
	return { row: current, message };
}
