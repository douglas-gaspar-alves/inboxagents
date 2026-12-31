import type { Cloudflare } from "./cloudflare.js";
import {
	activeDeployment,
	dns,
	inspect,
	pendingMigrations,
	resourceId,
	verifyAccess,
} from "./inspect.js";
import { enableEmail, enableSubaddress, verifyEmail } from "./email.js";
import { ensureSending, verifySending } from "./sending.js";
import { field, names, object, Problem } from "./model.js";
import type { Target } from "./model.js";
import type { State } from "./state.js";
import { migrations, publish } from "./worker.js";

type InstallationPlan = Awaited<ReturnType<typeof inspect>>;

export async function apply(
	cf: Cloudflare,
	cwd: string,
	t: Target,
	state: State,
	approved: InstallationPlan,
	save: (checkpoint: State) => Promise<void>,
) {
	// A user may have spent time reviewing the plan. Don't apply a stale review.
	const current = await inspect(cf, t, state);
	if (JSON.stringify(current) !== JSON.stringify(approved)) {
		throw new Problem("STALE", "O plano mudou. Execute plan novamente.");
	}
	const ids = state.ids;
	const n = names(t);
	if (!current.changed && state.deployment && state.dns) {
		return current;
	}
	async function create(key: "db" | "kv" | "queue" | "policy" | "app", args: Array<string>) {
		if (ids[key]) {
			return;
		}
		const item = object(await cf.json(args, t.account));
		ids[key] = resourceId(key, item);
		await save(state);
	}

	await create("db", ["d1", "create", "--name", n.db]);
	if (!ids.db) {
		throw new Problem("D1", "Banco D1 indisponível.");
	}
	if (current.migrations.length) {
		await cf.run(["d1", "migrations", "apply", ids.db, "--dir", migrations], t.account);
		if ((await pendingMigrations(cf, t, ids.db)).length) {
			throw new Problem("MIGRATIONS", "Ainda há migrations pendentes.");
		}
	}
	await create("kv", ["kv", "namespaces", "create", "--title", n.kv]);
	await create("queue", ["queues", "create", "--queue-name", n.queue]);
	await create("policy", [
		"zero-trust",
		"access",
		"policies",
		"create",
		"--body",
		JSON.stringify({
			name: n.policy,
			decision: "allow",
			include: [{ email: { email: t.email } }],
		}),
	]);
	await verifyAccess(cf, t, state);
	await create("app", [
		"zero-trust",
		"access",
		"applications",
		"create",
		"--body",
		JSON.stringify({
			type: "self_hosted",
			name: n.app,
			domain: t.host,
			session_duration: "8h",
			policies: [{ id: ids.policy, precedence: 1 }],
		}),
	]);
	const aud = await verifyAccess(cf, t, state);
	if (!aud || !ids.kv || !ids.queue) {
		throw new Problem("BINDINGS", "Recursos incompletos. Publicação bloqueada.");
	}
	if (t.emailRouting && current.email.needsEnable) {
		await enableEmail(cf, t);
		state.mailEnabled = true;
		await save(state);
	}
	if (t.emailRouting && current.email.subaddress === "create") {
		await enableSubaddress(cf, t);
		state.mailEnabled = true;
		await save(state);
	}
	if (t.emailSending) {
		await ensureSending(cf, t, state, save);
	}
	if (current.deploy) {
		await publish(cf, cwd, t, { db: ids.db, kv: ids.kv, aud }, async () => {
			// Recheck after the dry run. Headless cf deploy can replace pre-existing records.
			const ready = await inspect(cf, t, state);
			if (
				ready.build !== current.build ||
				ready.migrations.length ||
				ready.email.needsEnable ||
				ready.email.rule !== current.email.rule ||
				ready.email.catchAllAction !== current.email.catchAllAction ||
				(t.emailSending && ready.sending.action !== "keep")
			) {
				throw new Problem(
					"STALE",
					"O build, as migrations ou o Email Routing mudaram antes do deploy.",
				);
			}
		});
		const remote = object(await cf.json(["workers", "get", t.name], t.account));
		const worker = resourceId("worker", remote);
		if (remote.name !== t.name || (ids.worker && ids.worker !== worker)) {
			throw new Problem("WORKER", "Não foi possível validar o Worker publicado.");
		}
		ids.worker = worker;
		state.build = current.build;
		state.sendingEnabled = t.emailSending;
		state.sendAddress = t.sendFrom;
		delete state.deployment;
		await save(state);
	}
	if (t.emailRouting) {
		const routes = await verifyEmail(cf, t, state);
		state.mailRule = routes.ruleId;
		state.mailCatchAll = routes.catchAllId;
		state.mailEnabled = true;
		await save(state);
	}
	if (t.emailSending) {
		state.sendingTag = await verifySending(cf, t, state);
		state.sendingEnabled = true;
		state.sendAddress = t.sendFrom;
		await save(state);
	}
	if (!state.deployment || !state.dns) {
		const records = await dns(cf, t);
		if (records.length === 1 && !state.dns) {
			state.dns = field(object(records[0]), "id");
		}
		state.deployment = await activeDeployment(cf, t);
		await save(state);
		if (!state.dns) {
			throw new Problem(
				"DNS_PENDING",
				"Worker publicado. DNS ainda não confirmado; repita setup após a propagação.",
			);
		}
	}
	const final = await inspect(cf, t, state);
	if (final.changed) {
		throw new Problem("INCOMPLETE", "A instalação requer nova verificação.");
	}
	return final;
}

// Observe Access at the edge without sending credentials or following a redirect.
export async function checkHttps(url: string) {
	try {
		const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8000) });
		await response.body?.cancel();
		if (response.ok) {
			throw new Problem(
				"OPEN",
				"O endereço respondeu sem autenticação. Revise o Cloudflare Access.",
			);
		}
		const location = response.headers.get("location");
		if (response.status === 302 && location) {
			const login = new URL(location);
			if (login.protocol === "https:" && login.hostname.endsWith(".cloudflareaccess.com")) {
				return "access-login";
			}
		}
		if ([401, 403].includes(response.status)) {
			return "denied";
		}
	} catch (error) {
		if (error instanceof Problem) {
			throw error;
		}
	}
	return "pending";
}
