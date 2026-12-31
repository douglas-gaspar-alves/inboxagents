import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeEach, expect, it } from "vite-plus/test";
import sql from "../migrations/0001_foundation.sql?raw";
import worker, { health } from "../src/index";

const url = "https://inbox.localhost/health";

beforeEach(async () => {
	await env.DB.exec(
		"DROP TABLE IF EXISTS inboxagents_schema; DROP TABLE IF EXISTS event_receipts;",
	);
	// Execute the same complete SQL statements as the CLI migration.
	await env.DB.exec(
		sql
			.replaceAll(/^--.*$/gm, "")
			.replaceAll("\n", " ")
			.trim(),
	);
});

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
	expect(await response.json()).toEqual({ status: "ok", schema: 1 });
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
