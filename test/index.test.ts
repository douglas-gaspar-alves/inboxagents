import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeEach, expect, it } from "vite-plus/test";
import foundation from "../migrations/0001_foundation.sql?raw";
import routing from "../migrations/0002_email_routing.sql?raw";
import worker, { health, receiveEmail } from "../src/index";

const url = "https://inbox.localhost/health";

function migrationSql(sql: string): string {
	return sql
		.replaceAll(/^--.*$/gm, "")
		.replaceAll("\n", " ")
		.trim();
}

beforeEach(async () => {
	await env.DB.exec(
		"DROP TABLE IF EXISTS mail_receipts; DROP TABLE IF EXISTS inboxagents_schema; DROP TABLE IF EXISTS event_receipts;",
	);
	// Execute the same complete SQL statements as the CLI migrations.
	await env.DB.exec(`${migrationSql(foundation)} ${migrationSql(routing)}`);
});

function fakeEmail(
	options: { to?: string; from?: string; messageId?: string; raw?: string; rawSize?: number } = {},
) {
	const raw = options.raw ?? "From: sender@example.net\r\n\r\nbody";
	const bytes = new TextEncoder().encode(raw);
	let rejected: string | undefined;
	let consumed = false;
	const headers = new Headers({ subject: "Test subject" });
	if (options.messageId !== null) {
		headers.set("message-id", options.messageId ?? "<test@example.net>");
	}
	const message: ForwardableEmailMessage = {
		from: options.from ?? "sender@example.net",
		to: options.to ?? env.MAIL_ADDRESS,
		headers,
		raw: new ReadableStream<Uint8Array>({
			pull(controller) {
				if (consumed) {
					return;
				}
				consumed = true;
				controller.enqueue(bytes);
				controller.close();
			},
		}),
		rawSize: options.rawSize ?? bytes.byteLength,
		canBeForwarded: true,
		setReject(reason) {
			rejected = reason;
		},
		async forward() {
			return { messageId: "forwarded" };
		},
		reply() {
			throw new Error("not used");
		},
	};
	return { message, rejected: () => rejected, consumed: () => consumed };
}

it("rejects a forged header without the platform Access context", async () => {
	const response = await exports.default.fetch(url, {
		headers: { "Cf-Access-Jwt-Assertion": "untrusted" },
	});
	expect(response.status).toBe(403);
});

it("requires the selected audience and hostname", async () => {
	expect((await health(new Request(url), env, "wrong")).status).toBe(403);
	expect(
		(await health(new Request("https://other.example/health"), env, env.ACCESS_AUD)).status,
	).toBe(403);
});

it("checks the schema and the local KV binding behind Access", async () => {
	await env.MAIL.put("infra:probe", "test");
	const response = await health(new Request(url), env, env.ACCESS_AUD);
	expect(await response.json()).toEqual({ status: "ok", schema: 2 });
	expect(response.headers.get("cache-control")).toBe("no-store");
	expect((await health(new Request(url, { method: "POST" }), env, env.ACCESS_AUD)).status).toBe(
		405,
	);
	expect((await health(new Request(`${url}/unknown`), env, env.ACCESS_AUD)).status).toBe(404);
});

it("does not claim readiness when the schema is missing", async () => {
	await env.DB.exec("DROP TABLE inboxagents_schema");
	const response = await health(new Request(url), env, env.ACCESS_AUD);
	expect(response.status).toBe(503);
	expect(await response.json()).toEqual({ status: "unavailable" });
});

it("handles redelivery without recording a duplicate or logging the payload", async () => {
	for (const attempts of [1, 2]) {
		const ctx = createExecutionContext();
		const batch = createMessageBatch("inboxagents-local-events", [
			{ id: "evt", timestamp: new Date(), attempts, body: { type: "infra.probe" } },
			{ id: "unsupported", timestamp: new Date(), attempts, body: {} },
		]);
		await worker.queue(batch, env);
		const result = await getQueueResult(batch, ctx);
		expect(result.explicitAcks).toEqual(["evt"]);
		expect(result.retryMessages.map((m) => m.msgId)).toEqual(["unsupported"]);
	}
	expect(await env.DB.prepare("SELECT count(*) AS total FROM event_receipts").first("total")).toBe(
		1,
	);
});

it("stores the raw message once and deduplicates a retry by recipient and Message-ID", async () => {
	const first = fakeEmail({ raw: "first body" });
	await receiveEmail(first.message, env);
	const row = await env.DB.prepare(
		"SELECT id, kv_key, status, sender, subject FROM mail_receipts",
	).first<{ id: string; kv_key: string; status: string; sender: string; subject: string }>();
	expect(row).toMatchObject({
		status: "queued",
		sender: "sender@example.net",
		subject: "Test subject",
	});
	expect(await env.MAIL.get(row!.kv_key, "text")).toBe("first body");

	const retry = fakeEmail({ raw: "different retry body" });
	await receiveEmail(retry.message, env);
	expect(await env.DB.prepare("SELECT count(*) AS total FROM mail_receipts").first("total")).toBe(
		1,
	);
	expect(await env.MAIL.get(row!.kv_key, "text")).toBe("first body");
});

it("accepts plus addressing and the explicit catch-all mode", async () => {
	await receiveEmail(
		fakeEmail({ to: "inbox+order@example.org", messageId: "<plus@example.net>" }).message,
		env,
	);
	const catchAllEnv = Object.assign({}, env, { MAIL_CATCH_ALL: "true" });
	await receiveEmail(
		fakeEmail({ to: "anyone@example.org", messageId: "<anyone@example.net>" }).message,
		catchAllEnv,
	);
	expect(await env.DB.prepare("SELECT count(*) AS total FROM mail_receipts").first("total")).toBe(
		2,
	);
});

it("rejects unaccepted recipients and oversized messages without storing them", async () => {
	const wrong = fakeEmail({ to: "other@example.org" });
	await receiveEmail(wrong.message, env);
	expect(wrong.rejected()).toBeTruthy();

	const large = fakeEmail({ rawSize: 25 * 1024 * 1024 + 1 });
	await receiveEmail(large.message, env);
	expect(large.rejected()).toBeTruthy();
	expect(await env.DB.prepare("SELECT count(*) AS total FROM mail_receipts").first("total")).toBe(
		0,
	);
});

it("resumes a pending receipt without changing its identifier", async () => {
	const id = "11111111-1111-4111-8111-111111111111";
	await env.DB.prepare(
		`INSERT INTO mail_receipts
		 (id, recipient, sender, message_id, subject, raw_size, kv_key, status)
		 VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
	)
		.bind(
			id,
			env.MAIL_ADDRESS,
			"old@example.net",
			"<pending@example.net>",
			"",
			0,
			`mail/${id}/raw.eml`,
		)
		.run();
	await receiveEmail(
		fakeEmail({ messageId: "<pending@example.net>", raw: "resumed" }).message,
		env,
	);
	const row = await env.DB.prepare("SELECT id, status FROM mail_receipts").first<{
		id: string;
		status: string;
	}>();
	expect(row).toEqual({ id, status: "queued" });
	expect(await env.MAIL.get(`mail/${id}/raw.eml`, "text")).toBe("resumed");
});

it("indexes a queued mail receipt once", async () => {
	const id = "22222222-2222-4222-8222-222222222222";
	await env.DB.prepare(
		`INSERT INTO mail_receipts
		 (id, recipient, sender, message_id, subject, raw_size, kv_key, status)
		 VALUES (?, ?, ?, ?, ?, ?, ?, 'queued')`,
	)
		.bind(
			id,
			env.MAIL_ADDRESS,
			"sender@example.net",
			"<queued@example.net>",
			"Queued",
			4,
			`mail/${id}/raw.eml`,
		)
		.run();
	for (const attempts of [1, 2]) {
		const ctx = createExecutionContext();
		const batch = createMessageBatch("inboxagents-local-events", [
			{ id: "queue-1", timestamp: new Date(), attempts, body: { type: "mail.received", id } },
		]);
		await worker.queue(batch, env);
		const result = await getQueueResult(batch, ctx);
		expect(result.explicitAcks).toEqual(["queue-1"]);
	}
	expect(
		await env.DB.prepare("SELECT status FROM mail_receipts WHERE id = ?").bind(id).first("status"),
	).toBe("indexed");
	expect(await env.DB.prepare("SELECT count(*) AS total FROM event_receipts").first("total")).toBe(
		1,
	);
});
