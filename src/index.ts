import { apiRequest } from "./api.js";
import { getMessageRow, parseAndStore, receiveEmail } from "./mail.js";
import { handleMcp } from "./mcp.js";

export { receiveEmail } from "./mail.js";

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
		if (schema && schema >= 5 && env.EVENTS) {
			return Response.json({ status: "ok", schema }, { headers });
		}
	} catch {
		console.error({ event: "readiness_failed" });
	}
	return Response.json({ status: "unavailable" }, { status: 503, headers });
}

export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		if (url.pathname === "/health") {
			return health(request, env, ctx.access?.aud);
		}
		if (
			url.pathname === "/mcp" ||
			url.pathname === "/send" ||
			url.pathname === "/messages" ||
			url.pathname.startsWith("/messages/") ||
			url.pathname === "/openapi.json" ||
			url.pathname.startsWith("/v1/")
		) {
			let identityEmail: string | undefined;
			try {
				identityEmail = (await ctx.access?.getIdentity())?.email;
			} catch {
				identityEmail = undefined;
			}
			const isMcp = url.pathname === "/mcp" || url.pathname === "/v1/mcp";
			const handler = isMcp ? handleMcp : apiRequest;
			const response = await handler(request, env, ctx.access?.aud, identityEmail);
			if (!response.headers.has("X-Request-Id")) {
				response.headers.set("X-Request-Id", crypto.randomUUID());
			}
			if (response.status >= 400) {
				console.warn({
					event: "request_failed",
					service: isMcp ? "mcp" : "api",
					status: response.status,
					requestId: response.headers.get("X-Request-Id"),
				});
			}
			return response;
		}
		return new Response(null, { status: 404 });
	},
	async email(message, env) {
		return receiveEmail(message, env);
	},
	async queue(batch, env) {
		for (const message of batch.messages) {
			const body = message.body;
			if (typeof body !== "object" || !body || !("type" in body)) {
				// Never log queue payloads; they may identify a stored message.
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
				const row = await getMessageRow(env, id);
				if (!row || row.status === "pending") {
					message.retry();
					continue;
				}
				try {
					await parseAndStore(env, row);
				} catch {
					console.error({ event: "mail_parse_failed" });
					message.retry();
					continue;
				}
				const parsed = await getMessageRow(env, id);
				if (parsed?.status !== "indexed") {
					message.retry();
					continue;
				}
				await env.DB.prepare(
					"INSERT INTO event_receipts (event_id, kind) VALUES (?, ?) ON CONFLICT(event_id) DO NOTHING",
				)
					.bind(`${id}:mail.received`, body.type)
					.run();
				message.ack();
				continue;
			}
			if (body.type !== "infra.probe") {
				// Never log queue payloads; they may identify a stored message.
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
