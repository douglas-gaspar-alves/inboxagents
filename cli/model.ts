import { domainToASCII } from "node:url";

// Only messages from this error type may be shown by the CLI. Never echo raw cf errors.
export class Problem extends Error {
	constructor(
		public readonly code: string,
		message: string,
	) {
		super(message);
	}
}

type Json = string | boolean | number | null | Array<Json> | Row;
export interface Row {
	[key: string]: Json;
}

function isRow(value: unknown): value is Row {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function object(value: unknown): Row {
	if (!isRow(value)) {
		throw new Problem("BAD_RESPONSE", "O cf retornou um objeto inválido.");
	}
	return value;
}

export function rows(value: unknown): Array<Row> {
	if (!Array.isArray(value)) {
		throw new Problem("BAD_RESPONSE", "O cf não retornou uma lista.");
	}
	return value.map(object);
}

export function field(data: Row, key: string): string {
	const value = data[key];
	if (typeof value !== "string" || !value || /[\p{Cc}]/u.test(value)) {
		throw new Problem("BAD_RESPONSE", `Campo ausente ou inválido: ${key}.`);
	}
	return value;
}

export function accountId(id: string): string {
	if (!/^[a-f0-9]{32}$/.test(id)) {
		throw new Problem("ACCOUNT", "ID da conta inválido.");
	}
	return id;
}

export function domain(value: string): string {
	if (!value || /[\s:/\\?#@%]/.test(value)) {
		throw new Problem("DOMAIN", "Use um domínio sem URL ou porta.");
	}
	const ascii = domainToASCII(value).toLowerCase();
	const labels = ascii.split(".");
	if (
		ascii.length > 253 ||
		labels.length < 2 ||
		/^\d+$/.test(labels.at(-1) ?? "") ||
		labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
	) {
		throw new Problem("DOMAIN", "Domínio inválido.");
	}
	return ascii;
}

export interface Target {
	account: string;
	zoneId: string;
	zone: string;
	host: string;
	email: string;
	name: string;
	mailDomain: string;
	mailAddress: string;
	catchAll: boolean;
	emailRouting: boolean;
	sendFrom: string;
	emailSending: boolean;
}

export type TargetInput = Omit<
	Target,
	"mailDomain" | "mailAddress" | "catchAll" | "emailRouting" | "sendFrom" | "emailSending"
> &
	Partial<
		Pick<
			Target,
			"mailDomain" | "mailAddress" | "catchAll" | "emailRouting" | "sendFrom" | "emailSending"
		>
	>;

function mailboxAddress(value: string): string {
	const email = value.toLowerCase();
	const parts = email.split("@");
	if (
		parts.length !== 2 ||
		email.length > 254 ||
		!/^[a-z0-9_.-]{1,64}$/.test(parts[0] ?? "") ||
		(parts[0]?.startsWith(".") ?? true) ||
		email.includes("..") ||
		email.includes(".@")
	) {
		throw new Problem(
			"MAIL_ADDRESS",
			"Informe um endereço de caixa válido, sem plus addressing ou catch-all.",
		);
	}
	return email;
}

export function target(input: TargetInput): Target {
	const zone = domain(input.zone);
	const host = domain(input.host);
	if (!host.endsWith(`.${zone}`)) {
		throw new Problem("HOST", "Escolha um subdomínio exclusivo da zona selecionada.");
	}
	const email = input.email.toLowerCase();
	if (
		email.length > 254 ||
		!/^[a-z0-9_+.-]{1,64}@[a-z0-9.-]+$/.test(email) ||
		email.startsWith(".") ||
		email.includes("..") ||
		email.includes(".@")
	) {
		throw new Problem("EMAIL", "Informe um único e-mail válido para o Access.");
	}
	domain(email.split("@")[1] ?? "");
	const mailDomain = domain(input.mailDomain ?? zone);
	if (mailDomain !== zone) {
		throw new Problem(
			"EMAIL_DOMAIN",
			"Na Fase 04, o Email Routing usa o domínio raiz da zona selecionada.",
		);
	}
	const mailAddress = mailboxAddress(input.mailAddress ?? `inbox@${mailDomain}`);
	if (domain(mailAddress.split("@")[1] ?? "") !== mailDomain) {
		throw new Problem(
			"MAIL_ADDRESS",
			"O endereço da caixa precisa ficar no domínio de e-mail selecionado.",
		);
	}
	const emailRouting = input.emailRouting ?? true;
	const sendFrom = mailboxAddress(input.sendFrom ?? mailAddress);
	if (domain(sendFrom.split("@")[1] ?? "") !== mailDomain) {
		throw new Problem(
			"SEND_ADDRESS",
			"O remetente precisa ficar no domínio de e-mail selecionado.",
		);
	}
	const emailSending = input.emailSending ?? emailRouting;
	if (emailSending && !emailRouting) {
		throw new Problem("EMAIL_SENDING", "O envio requer o Email Routing habilitado.");
	}
	if (!/^[a-z][a-z0-9-]{0,46}[a-z0-9]$/.test(input.name)) {
		throw new Problem("NAME", "Use 2 a 48 caracteres: letras minúsculas, números e hifens.");
	}
	return {
		name: input.name,
		account: accountId(input.account),
		zoneId: accountId(input.zoneId),
		zone,
		host,
		email,
		mailDomain,
		mailAddress,
		catchAll: input.catchAll ?? false,
		emailRouting,
		sendFrom,
		emailSending,
	};
}

export function names(t: Target) {
	return {
		db: `${t.name}-db`,
		kv: `${t.name}-mail`,
		queue: `${t.name}-events`,
		policy: `${t.name}-admin`,
		app: `${t.name}-access`,
		worker: t.name,
	};
}

export type Resource = keyof ReturnType<typeof names>;
export const resources: Array<Resource> = ["db", "kv", "queue", "policy", "app", "worker"];
export const freeNotice =
	"Nenhuma assinatura ou upgrade será solicitado. Valem as cotas e tarifas do plano atual da conta.";
