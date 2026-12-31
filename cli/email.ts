import { list } from "./cloudflare.js";
import type { Cloudflare } from "./cloudflare.js";
import { field, object, Problem } from "./model.js";
import type { Row, Target } from "./model.js";
import type { State } from "./state.js";

export interface EmailInspection {
	routing: "create" | "keep";
	dns: "create" | "keep";
	rule: "create" | "keep";
	subaddress: "create" | "keep";
	catchAllAction: "create" | "keep" | "disable";
	needsEnable: boolean;
	ruleId?: string;
	catchAllId?: string;
}

export interface EmailRoutes {
	ruleId?: string;
	catchAllId?: string;
}

function conflict(what: string): never {
	throw new Problem(
		"CONFLICT",
		`Conflito em ${what}. Confira a Cloudflare e o estado local; configurações externas não serão substituídas.`,
	);
}

function isJson(value: unknown): boolean {
	if (value === null || typeof value === "string" || typeof value === "boolean") {
		return true;
	}
	if (typeof value === "number") {
		return Number.isFinite(value);
	}
	if (Array.isArray(value)) {
		return value.every(isJson);
	}
	return value !== null && typeof value === "object" && Object.values(value).every(isJson);
}

function isRow(value: unknown): value is Row {
	return value !== null && typeof value === "object" && !Array.isArray(value) && isJson(value);
}

function text(value: unknown): string {
	return typeof value === "string" ? value.trim().toLowerCase().replace(/\.$/, "") : "";
}

function recordList(value: unknown): Array<Row> {
	return Array.isArray(value) ? value.filter(isRow) : [];
}

function workerAction(actions: unknown, worker: string): boolean {
	const list = recordList(actions);
	if (list.length !== 1) {
		return false;
	}
	const action = list[0];
	const values = Array.isArray(action?.value) ? action.value : [];
	return action?.type === "worker" && values.length === 1 && values[0] === worker;
}

function literalMatcher(matchers: unknown, address: string): boolean {
	const list = recordList(matchers);
	return (
		list.length === 1 &&
		list[0]?.type === "literal" &&
		text(list[0].field) === "to" &&
		text(list[0].value) === address
	);
}

function managedByWorker(rule: Row, savedId: string | undefined, worker: string): boolean {
	if (savedId && rule.id === savedId) {
		return true;
	}
	if (text(rule.source) !== "wrangler") {
		return false;
	}
	const owner = text(rule.owner_worker_name);
	return !owner || owner === worker;
}

async function records(cf: Cloudflare, t: Target, name: string): Promise<Array<Row>> {
	return list(cf, ["dns", "records", "list", "--zone", t.zoneId, "--name", name], t.account);
}

export function plannedEmail(t: Target): EmailInspection {
	return {
		routing: "create",
		dns: "create",
		rule: "create",
		subaddress: "create",
		catchAllAction: t.catchAll ? "create" : "keep",
		needsEnable: t.emailRouting,
	};
}

export async function inspectEmail(
	cf: Cloudflare,
	t: Target,
	state: State,
): Promise<EmailInspection> {
	const settings = object(
		await cf.json(["email-routing", "settings", "get", "--zone", t.zoneId], t.account),
	);
	const enabled = settings.enabled === true;
	const [domainRecords, dkimRecords] = await Promise.all([
		records(cf, t, t.mailDomain),
		records(cf, t, `cf2024-1._domainkey.${t.mailDomain}`),
	]);

	const expectedMx = new Set([
		"route1.mx.cloudflare.net",
		"route2.mx.cloudflare.net",
		"route3.mx.cloudflare.net",
	]);
	const mx = domainRecords.filter((record) => text(record.type) === "mx");
	const externalMx = mx.filter((record) => !expectedMx.has(text(record.content)));
	if (externalMx.length) {
		conflict(`MX de ${t.mailDomain}`);
	}
	const mxReady =
		mx.length === expectedMx.size && mx.every((record) => expectedMx.has(text(record.content)));

	const spf = domainRecords.filter(
		(record) =>
			text(record.type) === "txt" &&
			text(record.content).replaceAll(/^"|"$/g, "").startsWith("v=spf1"),
	);
	if (spf.length > 1) {
		conflict(`SPF de ${t.mailDomain}`);
	}
	const spfContent = spf[0] ? text(spf[0].content) : "";
	if (spf.length && !spfContent.includes("_spf.mx.cloudflare.net")) {
		throw new Problem(
			"SPF",
			"Inclua manualmente include:_spf.mx.cloudflare.net no SPF existente e repita o plano.",
		);
	}

	const dkim = dkimRecords.filter(
		(record) =>
			text(record.type) === "txt" &&
			text(record.content).replaceAll(/^"|"$/g, "").startsWith("v=dkim1;"),
	);
	if (dkimRecords.some((record) => text(record.type) === "txt") && !dkim.length) {
		conflict(`DKIM de ${t.mailDomain}`);
	}

	const dnsReady = mxReady && spf.length === 1 && dkim.length >= 1;
	const inspection: EmailInspection = {
		routing: enabled ? "keep" : "create",
		dns: dnsReady ? "keep" : "create",
		rule: "create",
		subaddress: settings.support_subaddress === true ? "keep" : "create",
		catchAllAction: t.catchAll ? "create" : "keep",
		needsEnable: !enabled || !dnsReady,
	};
	if (!enabled) {
		return inspection;
	}

	const rules = await list(
		cf,
		["email-routing", "rules", "list-account", "--zone", t.zoneId],
		t.account,
	);
	const candidates = rules.filter((rule) => literalMatcher(rule.matchers, t.mailAddress));
	if (candidates.length > 1) {
		conflict(`regra de ${t.mailAddress}`);
	}
	const [literal] = candidates;
	if (literal) {
		const id = typeof literal.id === "string" && literal.id ? literal.id : field(literal, "id");
		if (
			!workerAction(literal.actions, t.name) ||
			!managedByWorker(literal, state.mailRule, t.name)
		) {
			conflict(`regra de ${t.mailAddress}`);
		}
		inspection.ruleId = id;
		inspection.rule = literal.enabled === true ? "keep" : "create";
	} else if (state.mailRule) {
		conflict(`regra de ${t.mailAddress} removida externamente`);
	}

	const catchAllBody = object(
		await cf.json(["email-routing", "rules", "catch-all", "get", "--zone", t.zoneId], t.account),
	);
	const catchAll = isRow(catchAllBody.catch_all)
		? catchAllBody.catch_all
		: isRow(catchAllBody.rule)
			? catchAllBody.rule
			: catchAllBody;
	if (typeof catchAll.id === "string" && catchAll.id) {
		inspection.catchAllId = catchAll.id;
	}
	const catchAllEnabled = catchAll.enabled === true;
	if (!catchAllEnabled) {
		inspection.catchAllAction = t.catchAll ? "create" : "keep";
	} else if (workerAction(catchAll.actions, t.name)) {
		if (t.catchAll) {
			if (!managedByWorker(catchAll, state.mailCatchAll, t.name)) {
				conflict("catch-all do Email Routing");
			}
			inspection.catchAllAction = "keep";
		} else {
			inspection.catchAllAction = managedByWorker(catchAll, state.mailCatchAll, t.name)
				? "disable"
				: "keep";
		}
	} else if (t.catchAll) {
		conflict("catch-all do Email Routing");
	}
	return inspection;
}

export async function enableEmail(cf: Cloudflare, t: Target): Promise<void> {
	await cf.run(["email-routing", "enable", "--zone", t.zoneId], t.account);
}

export async function enableSubaddress(cf: Cloudflare, t: Target): Promise<void> {
	await cf.run(
		["email-routing", "settings", "edit", "--zone", t.zoneId, "--support-subaddress", "true"],
		t.account,
	);
}

export async function verifyEmail(cf: Cloudflare, t: Target, state: State): Promise<EmailRoutes> {
	const result = await inspectEmail(cf, t, state);
	if (
		result.needsEnable ||
		result.routing !== "keep" ||
		result.dns !== "keep" ||
		result.rule !== "keep" ||
		result.subaddress !== "keep" ||
		result.catchAllAction !== "keep"
	) {
		throw new Problem(
			"EMAIL_PENDING",
			"Infraestrutura publicada, mas o Email Routing ainda não foi confirmado. Repita setup.",
		);
	}
	return { ruleId: result.ruleId, catchAllId: result.catchAllId };
}
