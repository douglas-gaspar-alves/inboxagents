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

export default {
	fetch(request, env, ctx) {
		// The platform supplies this context after authentication, unlike request headers.
		return health(request, env, ctx.access?.aud);
	},
	async queue(batch, env) {
		for (const message of batch.messages) {
			const body = message.body;
			if (typeof body !== "object" || !body || !("type" in body) || body.type !== "infra.probe") {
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
