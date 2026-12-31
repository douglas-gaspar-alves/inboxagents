export async function health(request: Request, env: Env, audience?: string): Promise<Response> {
	const url = new URL(request.url);
	if (!audience || audience !== env.ACCESS_AUD || url.hostname !== env.INBOX_HOST) {
		return new Response(null, { status: 403 });
	}
	if (url.pathname !== "/health") {
		return new Response(null, { status: 404 });
	}
	if (request.method !== "GET") {
		return new Response(null, { status: 405, headers: { Allow: "GET" } });
	}

	const headers = { "Cache-Control": "no-store" };
	try {
		const [schema] = await Promise.all([
			env.DB.prepare("SELECT MAX(version) AS version FROM inboxagents_schema").first<number>(
				"version",
			),
			env.MAIL.get("infra:probe", "stream").then((stream) => stream?.cancel()),
		]);
		if (schema && env.EVENTS) {
			return Response.json({ status: "ok", schema }, { headers });
		}
	} catch {
		console.error({ event: "readiness_failed" });
	}
	return Response.json({ status: "unavailable" }, { status: 503, headers });
}

const MAX_MAIL_BYTES = 25 * 1024 * 1024;

interface MailReceiptRow {
	id: string;
	kv_key: string;
	status: string;
}

function cleanHeader(value: string | null, limit: number): string {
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
	return Boolean(base) && recipient.startsWith(`${base}+`);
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

export default {
	fetch(request, env, ctx) {
		// The platform supplies this context after authentication, unlike request headers.
		return health(request, env, ctx.access?.aud);
	},
	async email(message, env) {
		return receiveEmail(message, env);
	},
	async queue(batch, env) {
		for (const message of batch.messages) {
			const body = message.body;
			if (typeof body !== "object" || !body || !("type" in body)) {
				// Mail events are not supported in this version. Never log their payloads.
				console.warn({ event: "unsupported_event" });
				message.retry();
				continue;
			}
			if (body.type === "mail.received") {
				const id =
					"id" in body && typeof body.id === "string" && /^[a-f0-9-]{36}$/i.test(body.id)
						? body.id
						: null;
				if (!id) {
					message.retry();
					continue;
				}
				const receipt = await env.DB.prepare("SELECT status FROM mail_receipts WHERE id = ?")
					.bind(id)
					.first<{ status: string }>();
				if (!receipt || receipt.status === "pending") {
					message.retry();
					continue;
				}
				if (receipt.status !== "indexed") {
					await env.DB.prepare("UPDATE mail_receipts SET status = 'indexed' WHERE id = ?")
						.bind(id)
						.run();
					await env.DB.prepare(
						"INSERT INTO event_receipts (event_id, kind) VALUES (?, ?) ON CONFLICT(event_id) DO NOTHING",
					)
						.bind(`${id}:mail.received`, body.type)
						.run();
				}
				message.ack();
				continue;
			}
			if (body.type !== "infra.probe") {
				// Mail events are not supported in this version. Never log their payloads.
				console.warn({ event: "unsupported_event" });
				message.retry();
				continue;
			}
			await env.DB.prepare(
				"INSERT INTO event_receipts (event_id, kind) VALUES (?, ?) ON CONFLICT(event_id) DO NOTHING",
			)
				.bind(message.id, body.type)
				.run();
			message.ack();
		}
	},
} satisfies ExportedHandler<Env, unknown>;
