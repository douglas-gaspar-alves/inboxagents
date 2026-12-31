import { readdir } from "node:fs/promises";
import { list } from "./cloudflare.js";
import type { Cloudflare } from "./cloudflare.js";
import { inspectEmail, plannedEmail } from "./email.js";
import type { EmailInspection } from "./email.js";
import { inspectSending, plannedSending } from "./sending.js";
import type { SendingInspection } from "./sending.js";
import { names, field, object, rows, Problem, resources } from "./model.js";
import type { Target, Resource, Row } from "./model.js";
import type { State } from "./state.js";
import { buildFingerprint, migrations } from "./worker.js";

const inventory = {
	db: { command: ["d1", "list"], name: "name", id: "uuid" },
	kv: { command: ["kv", "namespaces", "list"], name: "title", id: "id" },
	queue: { command: ["queues", "list"], name: "queue_name", id: "queue_id" },
	policy: { command: ["zero-trust", "access", "policies", "list"], name: "name", id: "id" },
	app: { command: ["zero-trust", "access", "applications", "list"], name: "name", id: "id" },
	worker: { command: ["workers", "list"], name: "name", id: "id" },
};

export function resourceId(key: Resource, item: Row) {
	const id = field(item, inventory[key].id);
	if (!/^(?:[\da-f]{32}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i.test(id)) {
		throw new Problem("RESOURCE_ID", `Identificador inválido: ${key}.`);
	}
	return id;
}

function conflict(what: string): never {
	throw new Problem(
		"CONFLICT",
		`Conflito em ${what}. Confira o estado local e a conta; recursos externos não serão substituídos.`,
	);
}

// Detect a pre-existing rule, including paths and wildcard hostnames, before
// creating any application which could take precedence over another policy.
function matchesApp(app: Row, host: string) {
	const domains = [app.domain];
	if (Array.isArray(app.self_hosted_domains)) {
		domains.push(...app.self_hosted_domains);
	}
	if (Array.isArray(app.destinations)) {
		for (const value of rows(app.destinations)) {
			domains.push(value.uri);
		}
	}
	return domains.some((value) => {
		if (typeof value !== "string") {
			return false;
		}
		const pattern =
			value
				.toLowerCase()
				.replace(/^https?:\/\//, "")
				.split(/[/:]/)[0] ?? "";
		if (pattern === host || (pattern.startsWith("*.") && host.endsWith(pattern.slice(1)))) {
			return true;
		}
		const labels = pattern.split(".");
		const selected = host.split(".");
		return (
			labels.length === selected.length &&
			labels.every((label, i) => label === "*" || label === selected[i])
		);
	});
}

export async function verifyAccess(cf: Cloudflare, t: Target, state: State) {
	const { policy, app } = state.ids;
	if (!policy) {
		if (app) {
			conflict("Access");
		}
		return;
	}
	const rule = object(
		await cf.json(["zero-trust", "access", "policies", "get", policy], t.account),
	);
	const include = rows(rule.include);
	if (
		rule.decision !== "allow" ||
		include.length !== 1 ||
		!include[0]?.email ||
		object(include[0].email).email !== t.email ||
		Object.keys(include[0] ?? {}).length !== 1 ||
		rule.name !== names(t).policy ||
		(rule.exclude && rows(rule.exclude).length) ||
		(rule.require && rows(rule.require).length)
	) {
		conflict("política do Access");
	}
	if (!app) {
		return;
	}
	const application = object(
		await cf.json(["zero-trust", "access", "applications", "get", app], t.account),
	);
	const policies = rows(application.policies);
	if (
		application.type !== "self_hosted" ||
		application.domain !== t.host ||
		application.name !== names(t).app ||
		policies.length !== 1 ||
		policies[0]?.id !== policy
	) {
		conflict("aplicação do Access");
	}
	return field(application, "aud");
}

export async function dns(cf: Cloudflare, t: Target) {
	const records = rows(
		await cf.json(["dns", "records", "list", "--zone", t.zoneId, "--name", t.host], t.account),
	);
	if (records.length > 1 || records.some((r) => r.name !== t.host || r.proxied !== true)) {
		conflict(`DNS de ${t.host}`);
	}
	return records;
}

export async function activeDeployment(cf: Cloudflare, t: Target) {
	const result = await cf.json(
		["workers", "deployments", "list", "--worker", t.name, "--per-page", "1"],
		t.account,
	);
	const [latest] = rows(Array.isArray(result) ? result : result.deployments);
	if (!latest || rows(latest.versions).length !== 1) {
		conflict("versão ativa do Worker");
	}
	return field(latest, "id");
}

async function sql(cf: Cloudflare, t: Target, db: string, query: string) {
	const [result] = rows(await cf.json(["d1", "query", db, "--sql", query], t.account));
	if (!result?.success) {
		throw new Problem("D1_QUERY", "Não foi possível conferir o esquema D1.");
	}
	return rows(result.results);
}

export async function pendingMigrations(cf: Cloudflare, t: Target, db?: string) {
	const all = (await readdir(migrations)).filter((file) => file.endsWith(".sql")).sort();
	if (!db) {
		return all;
	}
	// `cf d1 migrations list` itself creates a table on an empty database.
	// Use SELECT only so even a partially-provisioned installation can be planned safely.
	const found = await sql(
		cf,
		t,
		db,
		"SELECT name FROM sqlite_master WHERE type='table' AND name='d1_migrations'",
	);
	if (!found.length) {
		return all;
	}
	const applied = await sql(cf, t, db, "SELECT name FROM d1_migrations ORDER BY id");
	if (applied.some((item, index) => field(item, "name") !== all[index])) {
		conflict("histórico de migrations");
	}
	return all.slice(applied.length);
}

export function plan(
	t: Target,
	state: State,
	pending: Array<string>,
	build: string,
	email?: EmailInspection,
	sending?: SendingInspection,
) {
	const ids = names(t);
	const emailInspection = email ?? (t.emailRouting ? plannedEmail(t) : undefined);
	const emailSummary = t.emailRouting
		? {
				enabled: true,
				domain: t.mailDomain,
				address: t.mailAddress,
				catchAll: t.catchAll,
				routing: emailInspection?.routing ?? "create",
				dns: emailInspection?.dns ?? "create",
				rule: emailInspection?.rule ?? "create",
				subaddress: emailInspection?.subaddress ?? "create",
				catchAllAction: emailInspection?.catchAllAction ?? "keep",
				needsEnable: emailInspection?.needsEnable ?? true,
			}
		: {
				enabled: false,
				domain: t.mailDomain,
				address: t.mailAddress,
				catchAll: false,
				routing: "keep" as const,
				dns: "keep" as const,
				rule: "keep" as const,
				subaddress: "keep" as const,
				catchAllAction: "keep" as const,
				needsEnable: false,
			};
	const sendingInspection = sending ?? plannedSending(t);
	const sendingSummary = t.emailSending
		? {
				enabled: true,
				domain: t.mailDomain,
				address: t.sendFrom,
				action: sendingInspection.action,
				dnsStatus: sendingInspection.dnsStatus ?? "create",
			}
		: {
				enabled: false,
				domain: t.mailDomain,
				address: t.sendFrom,
				action: "keep" as const,
				dnsStatus: "keep" as const,
			};
	const bindingChanged =
		(state.sendingEnabled ?? false) !== t.emailSending ||
		(t.emailSending && state.sendAddress !== t.sendFrom);
	const emailDeploy = emailSummary.rule !== "keep" || emailSummary.catchAllAction !== "keep";
	const emailChanged = emailDeploy || emailSummary.subaddress !== "keep";
	const deploy = !state.ids.worker || state.build !== build || emailDeploy || bindingChanged;
	const confirmDomain = Boolean(state.ids.worker && (!state.dns || !state.deployment));
	const actions = resources.map((key) => ({
		resource: key,
		name: ids[key],
		action: !state.ids[key] ? "create" : key === "worker" && deploy ? "deploy" : "keep",
	}));
	return {
		actions,
		migrations: pending,
		deploy,
		confirmDomain,
		build,
		https: `https://${t.host}/health`,
		access: t.email,
		email: emailSummary,
		sending: sendingSummary,
		changed:
			pending.length > 0 ||
			actions.some((step) => step.action !== "keep") ||
			emailSummary.needsEnable ||
			emailChanged ||
			sendingSummary.action !== "keep" ||
			bindingChanged,
	};
}

export async function inspect(cf: Cloudflare, t: Target, state: State) {
	const ids = names(t);
	const [organization, records, listings, build] = await Promise.all([
		cf.json(["zero-trust", "organization", "get"], t.account),
		dns(cf, t),
		Promise.all(
			resources.map(async (key) => ({
				key,
				items: await list(cf, inventory[key].command, t.account),
			})),
		),
		buildFingerprint(),
	]);
	if (!object(organization).auth_domain) {
		throw new Problem("ACCESS", "Habilite o Zero Trust antes da instalação.");
	}
	for (const { key, items } of listings) {
		const matches = items.filter(
			(item) =>
				field(item, inventory[key].name) === ids[key] ||
				(key === "app" && matchesApp(item, t.host)),
		);
		const [match] = matches;
		if (matches.length > 1 || (match ? resourceId(key, match) : undefined) !== state.ids[key]) {
			conflict(ids[key]);
		}
	}
	if (records.length && (!state.ids.worker || (state.dns && records[0]?.id !== state.dns))) {
		conflict(`DNS de ${t.host}`);
	}
	if (state.ids.worker && (!state.dns || !state.deployment) && state.build !== build) {
		conflict("publicação anterior sem confirmação");
	}
	if (state.dns && records.length === 0) {
		conflict("domínio do Worker");
	}
	if (state.ids.worker) {
		const current = await activeDeployment(cf, t);
		if (state.deployment && current !== state.deployment) {
			conflict("publicação externa do Worker");
		}
	}
	await verifyAccess(cf, t, state);
	const email = t.emailRouting ? await inspectEmail(cf, t, state) : undefined;
	const sending = t.emailSending ? await inspectSending(cf, t, state) : undefined;
	const pending = await pendingMigrations(cf, t, state.ids.db);
	return plan(t, state, pending, build, email, sending);
}
