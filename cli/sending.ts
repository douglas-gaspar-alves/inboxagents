import type { Cloudflare } from "./cloudflare.js";
import { field, Problem, rows } from "./model.js";
import type { Row, Target } from "./model.js";
import type { State } from "./state.js";

export interface SendingInspection {
	action: "create" | "keep" | "fix";
	dnsStatus?: string;
	subdomainId?: string;
}

const fatalCodes = new Set([
	"mx.foreign",
	"spf.foreign",
	"spf.multiple",
	"dkim.conflict",
	"dmarc.multiple",
	"dmarc.incompatible",
	"domainkey.delegated",
	"sending_subdomain.conflict",
]);

function conflict(what: string): never {
	throw new Problem(
		"CONFLICT",
		`Conflito em ${what}. Confira a Cloudflare e o estado local; configurações externas não serão substituídas.`,
	);
}

function isRow(value: unknown): value is Row {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
	return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function tag(value: Row): string {
	const id = field(value, "tag");
	if (!/^[a-f0-9]{32}$/i.test(id)) {
		throw new Problem("BAD_RESPONSE", "O cf retornou um identificador de envio inválido.");
	}
	return id;
}

function errorCodes(result: Row): Array<string> {
	if (!Array.isArray(result.errors)) {
		return [];
	}
	return result.errors
		.filter(isRow)
		.map((error) => text(error.code))
		.filter(Boolean);
}

function resultObject(value: Row | Array<Row>): Row {
	if (Array.isArray(value)) {
		throw new Problem("BAD_RESPONSE", "O cf retornou um objeto inválido.");
	}
	return isRow(value.result) ? value.result : value;
}

export function plannedSending(t: Target): SendingInspection {
	return { action: t.emailSending ? "create" : "keep" };
}

export async function inspectSending(
	cf: Cloudflare,
	t: Target,
	state: State,
): Promise<SendingInspection> {
	const listed = await cf.json(
		["email-sending", "subdomains", "list", "--zone", t.zoneId],
		t.account,
	);
	const items = Array.isArray(listed)
		? rows(listed)
		: Array.isArray(listed.result)
			? rows(listed.result)
			: [listed];
	const candidates = items.filter((item) => text(item.name) === t.mailDomain);
	if (candidates.length > 1) {
		conflict(`domínio de envio ${t.mailDomain}`);
	}
	const [candidate] = candidates;
	if (!candidate) {
		const preview = resultObject(
			await cf.json(
				["email-sending", "subdomains", "preview", "--zone", t.zoneId, "--name", t.mailDomain],
				t.account,
			),
		);
		if (errorCodes(preview).some((code) => fatalCodes.has(code))) {
			conflict(`DNS do Email Sending de ${t.mailDomain}`);
		}
		return { action: "create" };
	}

	const id = tag(candidate);
	if (state.sendingTag && state.sendingTag !== id) {
		conflict(`domínio de envio ${t.mailDomain}`);
	}
	if (candidate.enabled !== true) {
		return { action: "create", subdomainId: id };
	}

	const status = resultObject(
		await cf.json(
			["email-sending", "subdomains", "dns", "status", id, "--zone", t.zoneId],
			t.account,
		),
	);
	if (errorCodes(status).some((code) => fatalCodes.has(code))) {
		conflict(`DNS do Email Sending de ${t.mailDomain}`);
	}
	const dnsStatus = text(status.status) || undefined;
	return {
		action: dnsStatus === "ready" && !errorCodes(status).length ? "keep" : "fix",
		dnsStatus,
		subdomainId: id,
	};
}

async function createSending(cf: Cloudflare, t: Target): Promise<string> {
	const created = resultObject(
		await cf.json(
			["email-sending", "subdomains", "create", "--zone", t.zoneId, "--name", t.mailDomain],
			t.account,
		),
	);
	if (text(created.name) !== t.mailDomain || created.enabled !== true) {
		throw new Problem("SENDING", "Não foi possível confirmar o domínio de envio criado.");
	}
	return tag(created);
}

export async function ensureSending(
	cf: Cloudflare,
	t: Target,
	state: State,
	save: (checkpoint: State) => Promise<void>,
): Promise<void> {
	const inspection = await inspectSending(cf, t, state);
	if (inspection.action === "create") {
		state.sendingTag = await createSending(cf, t);
		await save(state);
		return;
	}
	if (inspection.action === "fix") {
		if (!inspection.subdomainId) {
			throw new Problem("SENDING", "Domínio de envio indisponível para reparo de DNS.");
		}
		await cf.run(
			["email-sending", "subdomains", "dns", "fix", inspection.subdomainId, "--zone", t.zoneId],
			t.account,
		);
		state.sendingTag = inspection.subdomainId;
		await save(state);
	}
}

export async function verifySending(
	cf: Cloudflare,
	t: Target,
	state: State,
): Promise<string | undefined> {
	const result = await inspectSending(cf, t, state);
	if (result.action !== "keep") {
		throw new Problem(
			"SENDING_PENDING",
			"Worker publicado, mas o domínio de envio ainda não foi confirmado. Repita setup.",
		);
	}
	return result.subdomainId;
}
