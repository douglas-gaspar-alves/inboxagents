import {
	cleanHeader,
	decodeBase64,
	formatMailboxes,
	getMessageRow,
	loadStoredMessage,
	MAX_MAIL_BYTES,
	MESSAGE_COLUMNS,
	previewText,
	stripHtml,
} from "./mail.js";
import type { MessageRow, StoredAttachment, StoredMailbox, StoredMessage } from "./mail.js";
import { openApiDocument } from "./openapi.js";
import { boundedText } from "./body.js";

class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

const encoder = new TextEncoder();

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return Response.json(data, {
		status,
		headers: { "Cache-Control": "no-store", "X-Request-Id": crypto.randomUUID(), ...headers },
	});
}

function failure(error: ApiError): Response {
	return json(
		{ error: { code: error.code, message: error.message } },
		error.status,
		error.status === 429 ? { "Retry-After": "60" } : {},
	);
}

function badRequest(message = "Invalid request."): ApiError {
	return new ApiError(400, "BAD_REQUEST", message);
}

export type JsonValue =
	| string
	| number
	| boolean
	| null
	| Array<JsonValue>
	| { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export function isJsonValue(value: unknown): value is JsonValue {
	if (value === null || typeof value === "string" || typeof value === "boolean") {
		return true;
	}
	if (typeof value === "number") {
		return Number.isFinite(value);
	}
	if (Array.isArray(value)) {
		return value.every(isJsonValue);
	}
	return isRecord(value);
}

function isRecord(value: unknown): value is JsonObject {
	return (
		value !== null &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		Object.values(value).every(isJsonValue)
	);
}

async function readJson(request: Request, maxBytes: number): Promise<JsonValue> {
	const text = await boundedText(request, maxBytes);
	if (text === null) {
		throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Request body is too large.");
	}
	try {
		const parsed: unknown = JSON.parse(text);
		if (!isJsonValue(parsed)) {
			throw badRequest("Request body must be valid JSON.");
		}
		return parsed;
	} catch (error) {
		if (error instanceof ApiError) {
			throw error;
		}
		throw badRequest("Request body must be valid JSON.");
	}
}

function validEmail(value: string): string | null {
	const email = value.trim().toLowerCase();
	const parts = email.split("@");
	if (parts.length !== 2 || email.length > 254) {
		return null;
	}
	const [local, domainPart] = parts;
	if (
		!local ||
		local.length > 64 ||
		!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) ||
		local.startsWith(".") ||
		local.endsWith(".") ||
		local.includes("..") ||
		!domainPart ||
		domainPart.length > 253 ||
		domainPart.split(".").some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
	) {
		return null;
	}
	return email;
}

function hasControlCharacters(value: string): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 32 || code === 127) {
			return true;
		}
	}
	return false;
}

function cleanName(value: unknown, field: string): string {
	if (value === undefined) {
		return "";
	}
	if (typeof value !== "string") {
		throw badRequest(`${field} must be a string.`);
	}
	const name = cleanHeader(value, 100);
	if (encoder.encode(name).byteLength > 512) {
		throw badRequest(`${field} is too long.`);
	}
	return name;
}

function parseAddress(value: JsonValue, field: string): StoredMailbox {
	if (typeof value === "string") {
		const email = validEmail(value);
		if (!email) {
			throw badRequest(`${field} must be a valid email address.`);
		}
		return { name: "", address: email };
	}
	if (!isRecord(value)) {
		throw badRequest(`${field} must be an email address.`);
	}
	const rawEmail = value.email ?? value.address;
	if (typeof rawEmail !== "string") {
		throw badRequest(`${field} must include an email address.`);
	}
	const email = validEmail(rawEmail);
	if (!email) {
		throw badRequest(`${field} must be a valid email address.`);
	}
	return { name: cleanName(value.name, `${field}.name`), address: email };
}

function parseAddressList(value: JsonValue | undefined, field: string): Array<StoredMailbox> {
	if (value === undefined) {
		return [];
	}
	const items = Array.isArray(value) ? value : [value];
	if (items.length > 50) {
		throw badRequest(`${field} has too many recipients.`);
	}
	return items.map((item, index) => parseAddress(item, `${field}[${index}]`));
}

function builderAddress(mailbox: StoredMailbox): string | EmailAddress {
	return mailbox.name ? { email: mailbox.address, name: mailbox.name } : mailbox.address;
}

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function textToHtml(text: string): string {
	return text
		.split(/\n{2,}/)
		.map((paragraph) => `<p>${escapeHtml(paragraph).replaceAll("\n", "<br>")}</p>`)
		.join("\n");
}

const allowedHeaders = new Set([
	"in-reply-to",
	"references",
	"thread-index",
	"thread-topic",
	"list-unsubscribe",
	"list-unsubscribe-post",
	"list-id",
	"list-archive",
	"list-help",
	"list-owner",
	"list-post",
	"list-subscribe",
	"precedence",
	"auto-submitted",
	"content-language",
	"keywords",
	"comments",
	"importance",
	"priority",
	"sensitivity",
	"organization",
	"require-recipient-valid-since",
	"expires",
	"reply-by",
	"archived-at",
	"otp-token",
]);
const reservedHeaders = new Set([
	"from",
	"to",
	"cc",
	"bcc",
	"subject",
	"reply-to",
	"date",
	"message-id",
	"mime-version",
	"content-type",
	"content-transfer-encoding",
	"dkim-signature",
	"return-path",
	"received",
	"feedback-id",
	"tls-required",
	"tls-report-domain",
	"tls-report-submitter",
	"cfbl-address",
	"cfbl-feedback-id",
]);

function validateHeaders(value: JsonValue | undefined): Record<string, string> {
	if (value === undefined) {
		return {};
	}
	if (!isRecord(value)) {
		throw badRequest("headers must be an object.");
	}
	const headers: Record<string, string> = {};
	const seen = new Set<string>();
	let nonXCount = 0;
	let total = 0;
	for (const [rawName, rawValue] of Object.entries(value)) {
		const name = rawName.trim();
		const lower = name.toLowerCase();
		if (!name || name.length > 100 || seen.has(lower) || reservedHeaders.has(lower)) {
			throw badRequest("A custom header is not allowed.");
		}
		const isX = /^x-[a-z0-9_-]+$/i.test(name);
		if (!isX && !allowedHeaders.has(lower)) {
			throw badRequest("A custom header is not allowed.");
		}
		if (!isX) {
			nonXCount++;
			if (nonXCount > 20) {
				throw badRequest("Too many non-X custom headers.");
			}
		}
		if (typeof rawValue !== "string" || /[\r\n]/.test(rawValue)) {
			throw badRequest("Custom header values must be strings without line breaks.");
		}
		const headerValue = rawValue.trim();
		if (!headerValue || encoder.encode(headerValue).byteLength > 2048) {
			throw badRequest("A custom header value is invalid or too long.");
		}
		total += encoder.encode(name).byteLength + 2 + encoder.encode(headerValue).byteLength + 2;
		if (total > 16 * 1024) {
			throw badRequest("Custom headers are too large.");
		}
		seen.add(lower);
		headers[name] = headerValue;
	}
	return headers;
}

interface NormalizedAttachment {
	filename: string;
	type: string;
	disposition: "attachment" | "inline";
	contentId?: string;
	contentBase64: string;
	bytes: Uint8Array;
	size: number;
}

function decodedBase64Size(value: string): number | null {
	const cleaned = value.replaceAll(/\s+/g, "");
	if (!cleaned || cleaned.length % 4 === 1 || !/^[a-z0-9+/]*={0,2}$/i.test(cleaned)) {
		return null;
	}
	const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
	return Math.floor((cleaned.length * 3) / 4) - padding;
}

function parseAttachments(value: JsonValue | undefined): Array<NormalizedAttachment> {
	if (value === undefined) {
		return [];
	}
	if (!Array.isArray(value) || value.length > 32) {
		throw badRequest("attachments must be an array with at most 32 items.");
	}
	return value.map((item, index) => {
		if (!isRecord(item)) {
			throw badRequest(`attachments[${index}] must be an object.`);
		}
		if (typeof item.filename !== "string" || hasControlCharacters(item.filename)) {
			throw badRequest(`attachments[${index}].filename is invalid.`);
		}
		const filename = cleanHeader(item.filename.split(/[\\/]/).at(-1), 255);
		if (!filename || filename === "." || filename === "..") {
			throw badRequest(`attachments[${index}].filename is invalid.`);
		}
		const typeValue = item.type ?? item.mimeType ?? "application/octet-stream";
		if (
			typeof typeValue !== "string" ||
			!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(typeValue)
		) {
			throw badRequest(`attachments[${index}].type is invalid.`);
		}
		const disposition = item.disposition ?? "attachment";
		if (disposition !== "attachment" && disposition !== "inline") {
			throw badRequest(`attachments[${index}].disposition is invalid.`);
		}
		let contentId: string | undefined;
		if (disposition === "inline") {
			if (typeof item.contentId !== "string") {
				throw badRequest(`attachments[${index}].contentId is required for inline attachments.`);
			}
			contentId = cleanHeader(item.contentId.replaceAll(/^<|>$/g, ""), 255);
			if (!contentId || /[\s<>]/.test(contentId)) {
				throw badRequest(`attachments[${index}].contentId is invalid.`);
			}
		}
		const rawContent = item.contentBase64 ?? item.content;
		if (typeof rawContent !== "string") {
			throw badRequest(`attachments[${index}] must include base64 content.`);
		}
		let contentBase64 = rawContent.replaceAll(/\s+/g, "");
		const remainder = contentBase64.length % 4;
		if (remainder === 2 || remainder === 3) {
			contentBase64 += "=".repeat(4 - remainder);
		}
		const size = decodedBase64Size(contentBase64);
		if (size === null || size > MAX_MAIL_BYTES) {
			throw badRequest(`attachments[${index}] content is invalid or too large.`);
		}
		let bytes: Uint8Array;
		try {
			bytes = decodeBase64(contentBase64);
		} catch {
			throw badRequest(`attachments[${index}] content is invalid base64.`);
		}
		const attachment: NormalizedAttachment = {
			filename,
			type: typeValue.toLowerCase(),
			disposition,
			contentBase64,
			bytes,
			size: bytes.byteLength,
		};
		if (contentId) {
			attachment.contentId = contentId;
		}
		return attachment;
	});
}

interface NormalizedSend {
	from: StoredMailbox;
	to: Array<StoredMailbox>;
	cc: Array<StoredMailbox>;
	bcc: Array<StoredMailbox>;
	replyTo: string;
	subject: string;
	text: string;
	html: string;
	headers: Record<string, string>;
	attachments: Array<NormalizedAttachment>;
	estimatedSize: number;
}

function bodyPair(body: JsonObject): { text: string; html: string } {
	const textValue = body.text;
	const htmlValue = body.html;
	if (
		(textValue !== undefined && typeof textValue !== "string") ||
		(htmlValue !== undefined && typeof htmlValue !== "string")
	) {
		throw badRequest("text and html must be strings.");
	}
	const text = typeof textValue === "string" ? textValue : "";
	const html = typeof htmlValue === "string" ? htmlValue : "";
	if (!text.trim() && !html.trim()) {
		throw badRequest("Either text or html is required.");
	}
	return {
		text: text.trim() ? text : stripHtml(html),
		html: html.trim() ? html : textToHtml(text),
	};
}

function normalizeSend(body: JsonObject, env: Env): NormalizedSend {
	const fromInput = body.from === undefined ? undefined : parseAddress(body.from, "from");
	const from: StoredMailbox = fromInput
		? { name: fromInput.name || "InboxAgents", address: fromInput.address }
		: { name: "InboxAgents", address: env.MAIL_FROM };
	if (from.address !== env.MAIL_FROM) {
		throw badRequest("from must be the configured sender address.");
	}
	const to = parseAddressList(body.to, "to");
	const cc = parseAddressList(body.cc, "cc");
	const bcc = parseAddressList(body.bcc, "bcc");
	const totalRecipients = to.length + cc.length + bcc.length;
	if (!totalRecipients || totalRecipients > 50) {
		throw badRequest("Provide between 1 and 50 recipients in to, cc, and bcc.");
	}
	let replyTo: string = env.MAIL_ADDRESS;
	if (body.replyTo !== undefined || body.reply_to !== undefined) {
		const parsed = parseAddress(body.replyTo ?? body.reply_to, "replyTo");
		if (parsed.address.split("@")[1] !== env.MAIL_DOMAIN) {
			throw badRequest("replyTo must be an address on the configured mail domain.");
		}
		replyTo = parsed.address;
	}
	if (typeof body.subject !== "string") {
		throw badRequest("subject is required.");
	}
	const subject = cleanHeader(body.subject, 998);
	if (!subject) {
		throw badRequest("subject is required.");
	}
	const { text, html } = bodyPair(body);
	const attachments = parseAttachments(body.attachments);
	const estimatedSize =
		encoder.encode(text).byteLength +
		encoder.encode(html).byteLength +
		attachments.reduce((sum, attachment) => sum + attachment.size, 0) +
		encoder.encode(subject).byteLength +
		4096;
	if (estimatedSize > MAX_MAIL_BYTES) {
		throw new ApiError(413, "CONTENT_TOO_LARGE", "Message exceeds the 25 MiB limit.");
	}
	return {
		from,
		to,
		cc,
		bcc,
		replyTo,
		subject,
		text,
		html,
		headers: validateHeaders(body.headers),
		attachments,
		estimatedSize,
	};
}

function storedList(value: string): Array<StoredMailbox> {
	try {
		const parsed: unknown = JSON.parse(value);
		if (!Array.isArray(parsed)) {
			return [];
		}
		return parsed
			.filter(isRecord)
			.map((item) => ({
				name: typeof item.name === "string" ? item.name : "",
				address:
					typeof item.address === "string"
						? item.address
						: typeof item.email === "string"
							? item.email
							: "",
			}))
			.filter((item) => item.address.includes("@"));
	} catch {
		return [];
	}
}

function summary(row: MessageRow) {
	const to = storedList(row.to_addresses);
	return {
		id: row.id,
		direction: row.direction,
		from: row.sender,
		fromHeader: row.from_header || null,
		to: to.length ? to : [{ name: "", address: row.recipient }],
		cc: storedList(row.cc_addresses),
		bcc: storedList(row.bcc_addresses),
		recipient: row.recipient,
		subject: row.subject,
		date: row.date_header,
		receivedAt: row.received_at,
		size: row.raw_size,
		preview: row.preview,
		read: Boolean(row.read_at),
		starred: Boolean(row.starred_at),
		archived: Boolean(row.archived_at),
		deleted: Boolean(row.deleted_at),
		parseStatus: row.parse_status,
		sendStatus: row.send_status || null,
		providerMessageId: row.provider_message_id,
		attachmentCount: row.attachment_count,
		messageId: row.message_id,
	};
}

function providerError(error: unknown): ApiError {
	const code =
		error instanceof Error && "code" in error && typeof error.code === "string"
			? error.code
			: "E_INTERNAL_SERVER_ERROR";
	const statusByCode: Record<string, number> = {
		E_VALIDATION_ERROR: 400,
		E_TOO_MANY_RECIPIENTS: 400,
		E_TOO_MANY_ATTACHMENTS: 400,
		E_HEADER_NOT_ALLOWED: 400,
		E_HEADER_USE_API_FIELD: 400,
		E_HEADER_VALUE_INVALID: 400,
		E_HEADER_VALUE_TOO_LONG: 400,
		E_HEADER_NAME_INVALID: 400,
		E_HEADERS_TOO_LARGE: 400,
		E_HEADERS_TOO_MANY: 400,
		E_FIELD_MISSING: 400,
		E_CONTENT_TOO_LARGE: 413,
		E_RECIPIENT_SUPPRESSED: 422,
		E_RECIPIENT_NOT_ALLOWED: 422,
		E_RECIPIENT_PLAN_RESTRICTED: 422,
		E_SENDER_NOT_VERIFIED: 422,
		E_RATE_LIMIT_EXCEEDED: 429,
		E_DAILY_LIMIT_EXCEEDED: 429,
		E_SENDER_DOMAIN_NOT_AVAILABLE: 503,
		E_SENDER_DOMAIN_NOT_CONFIGURED: 503,
		E_EMAIL_SENDING_NOT_READY: 503,
		E_ACCOUNT_SUSPENDED: 503,
	};
	return new ApiError(statusByCode[code] ?? 502, code, "Email Sending failed.");
}

async function findSentByToken(env: Env, token: string): Promise<MessageRow | null> {
	return env.DB.prepare(
		`SELECT ${MESSAGE_COLUMNS} FROM mail_receipts WHERE direction = 'out' AND client_token = ?`,
	)
		.bind(token)
		.first<MessageRow>();
}

async function executeSend(
	env: Env,
	send: NormalizedSend,
	clientToken: string | null,
	internalHeaders: Record<string, string>,
): Promise<{ row: MessageRow; deduped: boolean }> {
	const sendingEnabled: string = env.EMAIL_SENDING;
	const binding: SendEmail | undefined = env.EMAIL;
	if (sendingEnabled !== "true" || !binding) {
		throw new ApiError(503, "EMAIL_SENDING_DISABLED", "Email sending is not enabled.");
	}
	if (clientToken) {
		const existing = await findSentByToken(env, clientToken);
		if (existing) {
			if (existing.send_status === "sent") {
				return { row: existing, deduped: true };
			}
			throw new ApiError(409, "IDEMPOTENCY_KEY_CONFLICT", "This idempotency key was already used.");
		}
	}

	const id = crypto.randomUUID();
	const parsedKey = `mail/${id}/parsed.json`;
	const recipients = [...send.to, ...send.cc, ...send.bcc];
	const storedAttachments: Array<StoredAttachment> = send.attachments.map((attachment, index) => {
		const stored: StoredAttachment = {
			index,
			filename: attachment.filename,
			mimeType: attachment.type,
			disposition: attachment.disposition,
			size: attachment.size,
			kvKey: `mail/${id}/attachments/${index}`,
		};
		if (attachment.contentId) {
			stored.contentId = attachment.contentId;
		}
		return stored;
	});
	const stored: StoredMessage = {
		version: 1,
		direction: "out",
		headers: Object.entries({ ...send.headers, ...internalHeaders }).map(([key, value]) => ({
			key: key.toLowerCase(),
			value,
		})),
		from: [send.from],
		to: send.to,
		cc: send.cc,
		bcc: send.bcc,
		replyTo: [{ name: "", address: send.replyTo }],
		subject: send.subject,
		messageId: null,
		inReplyTo: internalHeaders["In-Reply-To"] ?? null,
		references: internalHeaders.References ?? "",
		date: null,
		text: send.text,
		html: send.html,
		attachments: storedAttachments,
	};

	try {
		await env.DB.prepare(
			`INSERT INTO mail_receipts
			 (id, direction, recipient, sender, message_id, subject, raw_size, kv_key, status,
			  parse_status, from_header, preview, text_size, html_size, attachment_count,
			  parsed_kv_key, send_status, client_token, to_addresses, cc_addresses, bcc_addresses)
			 VALUES (?, 'out', ?, ?, NULL, ?, ?, ?, 'stored', 'parsed', ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
		)
			.bind(
				id,
				recipients[0]?.address ?? send.replyTo,
				send.from.address,
				send.subject,
				send.estimatedSize,
				parsedKey,
				formatMailboxes([send.from]),
				previewText(send.text),
				encoder.encode(send.text).byteLength,
				encoder.encode(send.html).byteLength,
				storedAttachments.length,
				parsedKey,
				clientToken,
				JSON.stringify(send.to),
				JSON.stringify(send.cc),
				JSON.stringify(send.bcc),
			)
			.run();
	} catch (error) {
		if (clientToken && error instanceof Error && error.message.includes("UNIQUE constraint")) {
			const existing = await findSentByToken(env, clientToken);
			if (existing?.send_status === "sent") {
				return { row: existing, deduped: true };
			}
			if (existing) {
				throw new ApiError(
					409,
					"IDEMPOTENCY_KEY_CONFLICT",
					"This idempotency key was already used.",
				);
			}
		}
		throw error;
	}

	try {
		for (const [index, attachment] of send.attachments.entries()) {
			await env.MAIL.put(storedAttachments[index].kvKey, attachment.bytes);
		}
		await env.MAIL.put(parsedKey, JSON.stringify(stored));
	} catch {
		await env.DB.prepare(
			"UPDATE mail_receipts SET send_status = 'failed', parse_status = 'failed' WHERE id = ?",
		)
			.bind(id)
			.run();
		throw new ApiError(502, "STORAGE_FAILED", "The sent message could not be stored.");
	}

	const builder: EmailMessageBuilder = {
		from: builderAddress(send.from),
		to: send.to.map(builderAddress),
		subject: send.subject,
		text: send.text,
		html: send.html,
		replyTo: send.replyTo,
		headers: { ...send.headers, ...internalHeaders },
		attachments: send.attachments.map((attachment): EmailAttachment =>
			attachment.disposition === "inline"
				? {
						filename: attachment.filename,
						type: attachment.type,
						disposition: "inline" as const,
						contentId: attachment.contentId ?? "attachment",
						content: attachment.bytes,
					}
				: {
						filename: attachment.filename,
						type: attachment.type,
						disposition: "attachment" as const,
						content: attachment.bytes,
					},
		),
	};
	if (send.cc.length) {
		builder.cc = send.cc.map(builderAddress);
	}
	if (send.bcc.length) {
		builder.bcc = send.bcc.map(builderAddress);
	}

	let providerMessageId: string;
	try {
		providerMessageId = (await binding.send(builder)).messageId;
	} catch (error) {
		await env.DB.prepare("UPDATE mail_receipts SET send_status = 'failed' WHERE id = ?")
			.bind(id)
			.run();
		throw providerError(error);
	}
	await env.DB.prepare(
		"UPDATE mail_receipts SET provider_message_id = ?, send_status = 'sent', status = 'indexed' WHERE id = ?",
	)
		.bind(providerMessageId, id)
		.run();
	const row = await getMessageRow(env, id);
	if (!row) {
		throw new ApiError(502, "STORAGE_FAILED", "The sent message could not be stored.");
	}
	return { row, deduped: false };
}

function messageIdOr404(id: string): string {
	if (!/^[a-f0-9-]{36}$/i.test(id)) {
		throw new ApiError(404, "NOT_FOUND", "Message not found.");
	}
	return id;
}

async function requireMessage(env: Env, id: string): Promise<MessageRow> {
	const row = await getMessageRow(env, messageIdOr404(id));
	if (!row) {
		throw new ApiError(404, "NOT_FOUND", "Message not found.");
	}
	return row;
}

function intParam(url: URL, name: string, fallback: number, min: number, max: number): number {
	const raw = url.searchParams.get(name);
	if (raw === null) {
		return fallback;
	}
	if (!/^\d+$/.test(raw)) {
		throw badRequest(`${name} must be an integer.`);
	}
	const value = Number(raw);
	if (value < min || value > max) {
		throw badRequest(`${name} is out of range.`);
	}
	return value;
}

function boolParam(url: URL, name: string): boolean | undefined {
	const raw = url.searchParams.get(name);
	if (raw === null) {
		return undefined;
	}
	if (raw === "true") {
		return true;
	}
	if (raw === "false") {
		return false;
	}
	throw badRequest(`${name} must be true or false.`);
}

function escapeLike(value: string): string {
	return value
		.replaceAll("\\", String.raw`\\`)
		.replaceAll("%", String.raw`\%`)
		.replaceAll("_", String.raw`\_`);
}

async function listMessages(request: Request, env: Env): Promise<Response> {
	const url = new URL(request.url);
	const limit = intParam(url, "limit", 25, 1, 100);
	const offset = intParam(url, "offset", 0, 0, 100_000);
	const folder = url.searchParams.get("folder") ?? "inbox";
	if (!["inbox", "sent", "archive", "trash", "all"].includes(folder)) {
		throw badRequest("folder is invalid.");
	}
	const clauses: Array<string> = [];
	const params: Array<string | number> = [];
	if (folder === "inbox") {
		clauses.push("direction = 'in'", "deleted_at IS NULL", "archived_at IS NULL");
	} else if (folder === "sent") {
		clauses.push("direction = 'out'", "deleted_at IS NULL", "archived_at IS NULL");
	} else if (folder === "archive") {
		clauses.push("archived_at IS NOT NULL", "deleted_at IS NULL");
	} else if (folder === "trash") {
		clauses.push("deleted_at IS NOT NULL");
	}
	const unread = boolParam(url, "unread");
	if (unread === true) {
		clauses.push("read_at IS NULL");
	} else if (unread === false) {
		clauses.push("read_at IS NOT NULL");
	}
	const starred = boolParam(url, "starred");
	if (starred === true) {
		clauses.push("starred_at IS NOT NULL");
	} else if (starred === false) {
		clauses.push("starred_at IS NULL");
	}
	const recipient = url.searchParams.get("recipient");
	if (recipient !== null) {
		const parsed = validEmail(recipient);
		if (!parsed) {
			throw badRequest("recipient must be a valid email address.");
		}
		clauses.push("recipient = ?");
		params.push(parsed);
	}
	const query = url.searchParams.get("q")?.trim() ?? "";
	if (query.length > 200) {
		throw badRequest("q is too long.");
	}
	if (query) {
		const pattern = `%${escapeLike(query.toLowerCase())}%`;
		clauses.push(
			String.raw`(lower(sender) LIKE ? ESCAPE '\' OR lower(from_header) LIKE ? ESCAPE '\' OR lower(recipient) LIKE ? ESCAPE '\' OR lower(subject) LIKE ? ESCAPE '\' OR lower(preview) LIKE ? ESCAPE '\' OR lower(message_id) LIKE ? ESCAPE '\')`,
		);
		params.push(pattern, pattern, pattern, pattern, pattern, pattern);
	}
	const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
	const total = await env.DB.prepare(`SELECT COUNT(*) AS total FROM mail_receipts ${where}`)
		.bind(...params)
		.first<{ total: number }>();
	const rows = await env.DB.prepare(
		`SELECT ${MESSAGE_COLUMNS} FROM mail_receipts ${where} ORDER BY received_at DESC, id DESC LIMIT ? OFFSET ?`,
	)
		.bind(...params, limit, offset)
		.all<MessageRow>();
	return json({ messages: rows.results.map(summary), total: total?.total ?? 0, limit, offset });
}

async function getMessage(env: Env, id: string): Promise<Response> {
	const loaded = await loadStoredMessage(env, await requireMessage(env, id));
	const base = summary(loaded.row);
	if (!loaded.message) {
		return json({
			...base,
			headers: [],
			from: [],
			to: storedList(loaded.row.to_addresses),
			cc: storedList(loaded.row.cc_addresses),
			bcc: storedList(loaded.row.bcc_addresses),
			replyTo: [],
			text: null,
			html: null,
			attachments: [],
			rawUrl: loaded.row.direction === "in" ? `/messages/${loaded.row.id}/raw` : null,
		});
	}
	const message = loaded.message;
	return json({
		...base,
		headers: message.headers,
		from: message.from,
		to: message.to,
		cc: message.cc,
		bcc: message.bcc,
		replyTo: message.replyTo,
		text: message.text,
		html: message.html,
		attachments: message.attachments.map((attachment) => ({
			...attachment,
			downloadUrl: `/messages/${loaded.row.id}/attachments/${attachment.index}`,
		})),
		rawUrl: loaded.row.direction === "in" ? `/messages/${loaded.row.id}/raw` : null,
	});
}

async function patchMessage(request: Request, env: Env, id: string): Promise<Response> {
	const row = await requireMessage(env, id);
	const body = await readJson(request, 16 * 1024);
	if (!isRecord(body)) {
		throw badRequest("Request body must be an object.");
	}
	const allowed = new Set(["read", "starred", "archived", "deleted"]);
	const sets: Array<string> = [];
	for (const [key, value] of Object.entries(body)) {
		if (!allowed.has(key) || typeof value !== "boolean") {
			throw badRequest("Patch only accepts boolean read, starred, archived, or deleted fields.");
		}
		const column = `${key}_at`;
		sets.push(value ? `${column} = CURRENT_TIMESTAMP` : `${column} = NULL`);
	}
	if (!sets.length) {
		throw badRequest("Patch must include at least one field.");
	}
	await env.DB.prepare(`UPDATE mail_receipts SET ${sets.join(", ")} WHERE id = ?`)
		.bind(row.id)
		.run();
	return json(summary((await getMessageRow(env, row.id)) ?? row));
}

function safeFilename(filename: string, fallback: string): string {
	const last = filename.split(/[\\/]/).at(-1) ?? "";
	let ascii = "";
	for (const character of last) {
		const code = character.codePointAt(0) ?? 0;
		ascii += code >= 32 && code <= 126 && character !== '"' && character !== "\\" ? character : "_";
	}
	ascii = ascii.trim();
	return ascii && ascii !== "." && ascii !== ".." ? ascii.slice(0, 255) : fallback;
}

async function deleteMessage(request: Request, env: Env, id: string): Promise<Response> {
	const url = new URL(request.url);
	const permanent = boolParam(url, "permanent") ?? false;
	const row = await requireMessage(env, id);
	if (!permanent) {
		await env.DB.prepare("UPDATE mail_receipts SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?")
			.bind(row.id)
			.run();
		return json(summary((await getMessageRow(env, row.id)) ?? row));
	}

	const keys = new Set<string>([row.kv_key]);
	if (row.parsed_kv_key) {
		keys.add(row.parsed_kv_key);
		const parsed = await env.MAIL.get<StoredMessage>(row.parsed_kv_key, "json");
		for (const attachment of parsed?.attachments ?? []) {
			keys.add(attachment.kvKey);
		}
	}
	for (const key of keys) {
		await env.MAIL.delete(key);
	}
	await env.DB.prepare("DELETE FROM mail_receipts WHERE id = ?").bind(row.id).run();
	return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

async function rawMessage(env: Env, id: string): Promise<Response> {
	const row = await requireMessage(env, id);
	if (row.direction !== "in") {
		throw new ApiError(
			409,
			"RAW_NOT_AVAILABLE",
			"Raw MIME is only available for received messages.",
		);
	}
	const stream = await env.MAIL.get(row.kv_key, "stream");
	if (!stream) {
		throw new ApiError(404, "NOT_FOUND", "Raw message not found.");
	}
	return new Response(stream, {
		headers: {
			"Cache-Control": "no-store",
			"Content-Type": "message/rfc822",
			"Content-Disposition": `attachment; filename="message-${row.id}.eml"`,
			"X-Content-Type-Options": "nosniff",
		},
	});
}

async function attachmentDownload(env: Env, id: string, rawIndex: string): Promise<Response> {
	if (!/^\d+$/.test(rawIndex)) {
		throw new ApiError(404, "NOT_FOUND", "Attachment not found.");
	}
	const loaded = await loadStoredMessage(env, await requireMessage(env, id));
	const attachment = loaded.message?.attachments[Number(rawIndex)];
	if (!attachment) {
		throw new ApiError(404, "NOT_FOUND", "Attachment not found.");
	}
	const stream = await env.MAIL.get(attachment.kvKey, "stream");
	if (!stream) {
		throw new ApiError(404, "NOT_FOUND", "Attachment not found.");
	}
	const filename = safeFilename(attachment.filename, `attachment-${attachment.index}`);
	return new Response(stream, {
		headers: {
			"Cache-Control": "no-store",
			"Content-Type": attachment.mimeType || "application/octet-stream",
			"Content-Disposition": `${attachment.disposition === "inline" ? "inline" : "attachment"}; filename="${filename}"`,
			"Content-Security-Policy": "default-src 'none'; sandbox",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

function clientToken(request: Request): string | null {
	const token = request.headers.get("idempotency-key")?.trim();
	if (!token) {
		return null;
	}
	if (!/^[A-Za-z0-9._:-]{1,128}$/.test(token)) {
		throw badRequest("Idempotency-Key is invalid.");
	}
	return token;
}

async function sendMessage(request: Request, env: Env): Promise<Response> {
	const body = await readJson(request, 40 * 1024 * 1024);
	if (!isRecord(body)) {
		throw badRequest("Request body must be an object.");
	}
	const result = await executeSend(env, normalizeSend(body, env), clientToken(request), {});
	return json(
		{
			...summary(result.row),
		},
		result.deduped ? 200 : 201,
	);
}

function capReferences(value: string): string {
	const tokens = value.split(/\s+/).filter(Boolean);
	while (tokens.length > 1 && encoder.encode(tokens.join(" ")).byteLength > 2048) {
		tokens.shift();
	}
	return tokens.join(" ");
}

async function replyMessage(request: Request, env: Env, id: string): Promise<Response> {
	const original = await requireMessage(env, id);
	if (original.direction !== "in") {
		throw badRequest("Only received messages can be replied to.");
	}
	const body = await readJson(request, MAX_MAIL_BYTES + 1024 * 1024);
	if (!isRecord(body)) {
		throw badRequest("Request body must be an object.");
	}
	const loaded = await loadStoredMessage(env, original);
	const row = loaded.row;
	const message = loaded.message;
	const sender = message?.from[0] ?? { name: "", address: row.sender };
	const recipient = validEmail(sender.address);
	if (!recipient) {
		throw badRequest("The original sender address is invalid.");
	}
	const { text, html } = bodyPair(body);
	const subject =
		typeof body.subject === "string" && cleanHeader(body.subject, 998)
			? cleanHeader(body.subject, 998)
			: /^re:/i.test(row.subject)
				? row.subject
				: `Re: ${row.subject || "(no subject)"}`;
	const fromName = cleanName(body.fromName, "fromName") || "InboxAgents";
	const cc = parseAddressList(body.cc, "cc");
	const bcc = parseAddressList(body.bcc, "bcc");
	if (cc.length + bcc.length + 1 > 50) {
		throw badRequest("Too many recipients.");
	}
	const attachments = parseAttachments(body.attachments);
	const estimatedSize =
		encoder.encode(text).byteLength +
		encoder.encode(html).byteLength +
		attachments.reduce((sum, attachment) => sum + attachment.size, 0) +
		4096;
	if (estimatedSize > MAX_MAIL_BYTES) {
		throw new ApiError(413, "CONTENT_TOO_LARGE", "Message exceeds the 25 MiB limit.");
	}
	const internalHeaders: Record<string, string> = {
		"X-InboxAgents-Reply-To": row.id,
	};
	const originalMessageId = row.message_id || message?.messageId || null;
	if (originalMessageId) {
		internalHeaders["In-Reply-To"] = originalMessageId;
		const references = capReferences(
			[row.references_header || message?.references || "", originalMessageId].join(" ").trim(),
		);
		if (references) {
			internalHeaders.References = references;
		}
	}
	const result = await executeSend(
		env,
		{
			from: { name: fromName, address: env.MAIL_FROM },
			to: [{ name: sender.name, address: recipient }],
			cc,
			bcc,
			replyTo: row.recipient,
			subject,
			text,
			html,
			headers: validateHeaders(body.headers),
			attachments,
			estimatedSize,
		},
		clientToken(request),
		internalHeaders,
	);
	return json({ ...summary(result.row) }, result.deduped ? 200 : 201);
}

function methodNotAllowed(allow: Array<string>): ApiError {
	return new ApiError(405, "METHOD_NOT_ALLOWED", `Method not allowed. Use ${allow.join(", ")}.`);
}

export const TOKEN_SCOPES = ["mailbox:read", "mailbox:write", "send"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

export type AuthContext =
	| { via: "access"; email: string }
	| { via: "token"; id: string; prefix: string; scopes: Set<TokenScope> };

interface TokenRow {
	id: string;
	name: string;
	token_hash: string;
	prefix: string;
	scopes: string;
	created_at: string;
	expires_at: string | null;
	revoked_at: string | null;
	last_used_at: string | null;
	rotated_at: string | null;
}

function parseTokenScopes(value: string): Set<TokenScope> {
	try {
		const parsed: unknown = JSON.parse(value);
		if (!Array.isArray(parsed)) {
			return new Set();
		}
		return new Set(
			parsed.filter((scope): scope is TokenScope =>
				TOKEN_SCOPES.some((allowed) => allowed === scope),
			),
		);
	} catch {
		return new Set();
	}
}

async function sha256Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function generateApiToken(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	const encoded = btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll(/=+$/g, "");
	return `ia_${encoded}`;
}

export async function resolveAuth(
	request: Request,
	env: Env,
	audience?: string,
	identityEmail?: string,
): Promise<AuthContext> {
	const url = new URL(request.url);
	const origin = request.headers.get("origin");
	if (url.hostname !== env.INBOX_HOST || (origin !== null && origin !== url.origin)) {
		throw new ApiError(403, "FORBIDDEN", "Access denied.");
	}
	const authorization = request.headers.get("authorization");
	if (authorization !== null) {
		const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
		const presented = match?.[1]?.trim() ?? "";
		if (!/^ia_[A-Za-z0-9_-]{32,}$/.test(presented)) {
			throw new ApiError(401, "UNAUTHORIZED", "Invalid API token.");
		}
		const hash = await sha256Hex(presented);
		const row = await env.DB.prepare(
			"SELECT id, name, token_hash, prefix, scopes, created_at, expires_at, revoked_at, last_used_at FROM api_tokens WHERE token_hash = ?",
		)
			.bind(hash)
			.first<TokenRow>();
		if (!row || row.revoked_at || (row.expires_at && Date.parse(row.expires_at) <= Date.now())) {
			throw new ApiError(401, "UNAUTHORIZED", "Invalid API token.");
		}
		// Recheck the credential in the same statement that claims the quota.
		const claim = await env.DB.prepare(`UPDATE api_tokens SET
			request_count = CASE WHEN window_minute = unixepoch()/60 THEN request_count + 1 ELSE 1 END,
			window_minute = unixepoch()/60, last_used_at = CURRENT_TIMESTAMP
			WHERE id = ? AND token_hash = ? AND revoked_at IS NULL
			AND (expires_at IS NULL OR julianday(expires_at) > julianday('now'))
			AND (window_minute <> unixepoch()/60 OR request_count < 60)`)
			.bind(row.id, hash)
			.run();
		if (!claim.meta.changes) {
			throw new ApiError(429, "RATE_LIMITED", "Token unavailable or rate limit reached.");
		}
		return { via: "token", id: row.id, prefix: row.prefix, scopes: parseTokenScopes(row.scopes) };
	}
	if (
		!audience ||
		audience !== env.ACCESS_AUD ||
		!identityEmail ||
		identityEmail.toLowerCase() !== env.ADMIN_EMAIL.toLowerCase()
	) {
		throw new ApiError(403, "FORBIDDEN", "Access denied.");
	}
	return { via: "access", email: identityEmail };
}

export function authHasScopes(auth: AuthContext, scopes: Array<TokenScope>): boolean {
	return auth.via === "access" || scopes.every((scope) => auth.scopes.has(scope));
}

function requireScopes(auth: AuthContext, scopes: Array<TokenScope>): void {
	if (!authHasScopes(auth, scopes)) {
		throw new ApiError(403, "FORBIDDEN", "The API token lacks the required scope.");
	}
}

function requireAdmin(auth: AuthContext): void {
	if (auth.via !== "access") {
		throw new ApiError(403, "FORBIDDEN", "This operation requires the Access administrator.");
	}
}

function tokenSummary(row: TokenRow) {
	return {
		id: row.id,
		name: row.name,
		prefix: row.prefix,
		scopes: [...parseTokenScopes(row.scopes)],
		createdAt: row.created_at,
		expiresAt: row.expires_at,
		revokedAt: row.revoked_at,
		lastUsedAt: row.last_used_at,
		rotatedAt: row.rotated_at,
	};
}

async function createToken(request: Request, env: Env, auth: AuthContext): Promise<Response> {
	requireAdmin(auth);
	const body = await readJson(request, 16 * 1024);
	if (!isRecord(body)) {
		throw badRequest("Request body must be an object.");
	}
	const name = typeof body.name === "string" ? cleanHeader(body.name, 80) : "";
	if (!name) {
		throw badRequest("name is required.");
	}
	if (!Array.isArray(body.scopes) || !body.scopes.length) {
		throw badRequest("scopes must be a non-empty array.");
	}
	const requested = new Set<string>();
	for (const scope of body.scopes) {
		if (typeof scope !== "string" || !(TOKEN_SCOPES as ReadonlyArray<string>).includes(scope)) {
			throw badRequest("scopes contains an unsupported value.");
		}
		requested.add(scope);
	}
	const scopes = TOKEN_SCOPES.filter((scope) => requested.has(scope));
	let expiresAt: string | null = null;
	if (body.expiresInDays !== undefined) {
		if (
			typeof body.expiresInDays !== "number" ||
			!Number.isInteger(body.expiresInDays) ||
			body.expiresInDays < 1 ||
			body.expiresInDays > 3650
		) {
			throw badRequest("expiresInDays must be an integer between 1 and 3650.");
		}
		expiresAt = new Date(Date.now() + body.expiresInDays * 86_400_000).toISOString();
	}
	const token = generateApiToken();
	const id = crypto.randomUUID();
	await env.DB.prepare(
		"INSERT INTO api_tokens (id, name, token_hash, prefix, scopes, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
	)
		.bind(id, name, await sha256Hex(token), token.slice(0, 12), JSON.stringify(scopes), expiresAt)
		.run();
	return json({ id, name, prefix: token.slice(0, 12), scopes, expiresAt, token }, 201);
}

async function listTokens(env: Env, auth: AuthContext): Promise<Response> {
	requireAdmin(auth);
	const rows = await env.DB.prepare(
		"SELECT id, name, prefix, scopes, created_at, expires_at, revoked_at, last_used_at, rotated_at FROM api_tokens ORDER BY created_at DESC, id DESC",
	).all<TokenRow>();
	return json({ tokens: rows.results.map(tokenSummary) });
}

async function revokeToken(env: Env, auth: AuthContext, id: string): Promise<Response> {
	requireAdmin(auth);
	if (!/^[a-f0-9-]{36}$/i.test(id)) {
		throw new ApiError(404, "NOT_FOUND", "Token not found.");
	}
	const result = await env.DB.prepare(
		"UPDATE api_tokens SET revoked_at = COALESCE(revoked_at, CURRENT_TIMESTAMP) WHERE id = ?",
	)
		.bind(id)
		.run();
	if (!result.meta.changes) {
		throw new ApiError(404, "NOT_FOUND", "Token not found.");
	}
	return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

async function rotateToken(env: Env, auth: AuthContext, id: string): Promise<Response> {
	requireAdmin(auth);
	const token = generateApiToken();
	const prefix = token.slice(0, 12);
	const result = await env.DB.prepare(`UPDATE api_tokens SET token_hash = ?, prefix = ?,
		rotated_at = CURRENT_TIMESTAMP, last_used_at = NULL
		WHERE id = ? AND revoked_at IS NULL
		AND (expires_at IS NULL OR julianday(expires_at) > julianday('now'))`)
		.bind(await sha256Hex(token), prefix, id)
		.run();
	if (!result.meta.changes) {
		throw new ApiError(404, "NOT_FOUND", "Active token not found.");
	}
	return json({ id, prefix, token });
}

export async function handleApi(request: Request, env: Env, auth: AuthContext): Promise<Response> {
	try {
		const url = new URL(request.url);
		const rawSegments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
		const segments = rawSegments[0] === "v1" ? rawSegments.slice(1) : rawSegments;
		const routePath = `/${segments.join("/")}`;
		if (routePath === "/openapi.json") {
			if (request.method !== "GET") {
				return failure(methodNotAllowed(["GET"]));
			}
			requireScopes(auth, ["mailbox:read"]);
			return json(openApiDocument);
		}
		if (routePath === "/metrics") {
			requireAdmin(auth);
			if (request.method !== "GET") {
				return failure(methodNotAllowed(["GET"]));
			}
			const [mail, tokens] = await env.DB.batch([
				env.DB.prepare(`SELECT direction, status, parse_status, send_status, COUNT(*) AS total
					FROM mail_receipts GROUP BY direction, status, parse_status, send_status`),
				env.DB.prepare(`SELECT COUNT(*) AS active,
					COALESCE(SUM(CASE WHEN window_minute = unixepoch()/60 THEN request_count ELSE 0 END),0) AS requests_this_minute
					FROM api_tokens WHERE revoked_at IS NULL AND (expires_at IS NULL OR julianday(expires_at) > julianday('now'))`),
			]);
			return json({ mail: mail.results, tokens: tokens.results[0] });
		}
		if (segments[0] === "tokens") {
			if (segments.length === 3 && segments[2] === "rotate") {
				if (request.method !== "POST") {
					return failure(methodNotAllowed(["POST"]));
				}
				return await rotateToken(env, auth, segments[1] ?? "");
			}
			if (segments.length === 1) {
				if (request.method === "GET") {
					return await listTokens(env, auth);
				}
				if (request.method === "POST") {
					return await createToken(request, env, auth);
				}
				return failure(methodNotAllowed(["GET", "POST"]));
			}
			if (segments.length === 2) {
				if (request.method !== "DELETE") {
					return failure(methodNotAllowed(["DELETE"]));
				}
				return await revokeToken(env, auth, segments[1] ?? "");
			}
			return json({ error: { code: "NOT_FOUND", message: "Not found." } }, 404);
		}
		if (routePath === "/send") {
			if (request.method !== "POST") {
				return failure(methodNotAllowed(["POST"]));
			}
			requireScopes(auth, ["send"]);
			return await sendMessage(request, env);
		}
		if (segments[0] !== "messages") {
			return json({ error: { code: "NOT_FOUND", message: "Not found." } }, 404);
		}
		if (segments.length === 1) {
			if (request.method !== "GET") {
				return failure(methodNotAllowed(["GET"]));
			}
			requireScopes(auth, ["mailbox:read"]);
			return await listMessages(request, env);
		}
		const id = segments[1] ?? "";
		if (segments.length === 2) {
			if (request.method === "GET") {
				requireScopes(auth, ["mailbox:read"]);
				return await getMessage(env, id);
			}
			if (request.method === "PATCH") {
				requireScopes(auth, ["mailbox:write"]);
				return await patchMessage(request, env, id);
			}
			if (request.method === "DELETE") {
				requireScopes(auth, ["mailbox:write"]);
				return await deleteMessage(request, env, id);
			}
			return failure(methodNotAllowed(["GET", "PATCH", "DELETE"]));
		}
		if (segments.length === 3 && segments[2] === "raw") {
			if (request.method !== "GET") {
				return failure(methodNotAllowed(["GET"]));
			}
			requireScopes(auth, ["mailbox:read"]);
			return await rawMessage(env, id);
		}
		if (segments.length === 3 && segments[2] === "reply") {
			if (request.method !== "POST") {
				return failure(methodNotAllowed(["POST"]));
			}
			requireScopes(auth, ["send", "mailbox:read"]);
			return await replyMessage(request, env, id);
		}
		if (segments.length === 4 && segments[2] === "attachments") {
			if (request.method !== "GET") {
				return failure(methodNotAllowed(["GET"]));
			}
			requireScopes(auth, ["mailbox:read"]);
			return await attachmentDownload(env, id, segments[3] ?? "");
		}
		return json({ error: { code: "NOT_FOUND", message: "Not found." } }, 404);
	} catch (error) {
		if (error instanceof ApiError) {
			return failure(error);
		}
		console.error({ event: "api_failed" });
		return json({ error: { code: "INTERNAL_ERROR", message: "Internal error." } }, 500);
	}
}

export async function apiRequest(
	request: Request,
	env: Env,
	audience?: string,
	identityEmail?: string,
): Promise<Response> {
	try {
		const auth = await resolveAuth(request, env, audience, identityEmail);
		return await handleApi(request, env, auth);
	} catch (error) {
		if (error instanceof ApiError) {
			return failure(error);
		}
		console.error({ event: "api_failed" });
		return json({ error: { code: "INTERNAL_ERROR", message: "Internal error." } }, 500);
	}
}
