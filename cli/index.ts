#!/usr/bin/env node
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stdin, stderr, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { accounts, Cli, identity, zones } from "./cloudflare.js";
import { inspect, pendingMigrations, plan } from "./inspect.js";
import { accountId, domain, field, freeNotice, object, Problem, target } from "./model.js";
import type { Target } from "./model.js";
import { apply, checkHttps } from "./provision.js";
import { cloudflareBin } from "./runtime.js";
import { stateFile } from "./state.js";
import { buildFingerprint, preview } from "./worker.js";

const help = `InboxAgents · infraestrutura de e-mail na Cloudflare

  inboxagents doctor               Node.js, cf, autenticação e permissões
  inboxagents install-cf           Preparar o cf local sem login
  inboxagents login [--no-browser] Login interativo via cf
  inboxagents accounts             Listar contas
  inboxagents domains              Listar zonas ativas
  inboxagents plan                 Conferir recursos e simular o deploy
  inboxagents setup                Revisar e aplicar (alias: deploy)
  inboxagents status               Conferir a instalação e testar HTTPS

  --account ID       Conta selecionada; obrigatório se houver mais de uma
  --domain ZONA      Domínio ativo na Cloudflare
  --hostname HOST    Subdomínio dedicado (padrão: inbox.ZONA)
  --name NOME        Prefixo dos recursos (padrão: inboxagents)
  --allow-email EMAIL  Única identidade autorizada pelo Access
  --mail-domain DOM  Domínio raiz do Email Routing (padrão: --domain)
  --mail-address ENDEREÇO  Caixa principal (padrão: inbox@DOMÍNIO_DE_EMAIL)
  --catch-all        Enviar todo o domínio ao Worker (requer confirmação)
  --no-email-routing Não configurar o Email Routing nesta instalação
  --send-address ENDEREÇO  Remetente permitido (padrão: --mail-address)
  --no-email-sending Não onboardar o domínio de envio nem ligar o envio
  --offline          Simular instalação nova sem consultar a conta (plan)
  --dry-run          Equivale a plan em setup/deploy
  --yes              Autorizar a execução sem confirmação interativa
  --json             Saída estruturada, sem perguntas
  --help             Mostrar esta ajuda
  --version          Versão do InboxAgents

  Exemplo: inboxagents plan --offline --domain example.com --allow-email admin@example.com`;

function parse() {
	try {
		return parseArgs({
			allowPositionals: true,
			options: {
				help: { type: "boolean", short: "h" },
				version: { type: "boolean", short: "v" },
				json: { type: "boolean" },
				yes: { type: "boolean" },
				offline: { type: "boolean" },
				"dry-run": { type: "boolean" },
				"no-browser": { type: "boolean" },
				account: { type: "string" },
				domain: { type: "string" },
				hostname: { type: "string" },
				name: { type: "string", default: "inboxagents" },
				"allow-email": { type: "string" },
				"mail-domain": { type: "string" },
				"mail-address": { type: "string" },
				"catch-all": { type: "boolean" },
				"email-routing": { type: "boolean" },
				"no-email-routing": { type: "boolean" },
				"send-address": { type: "string" },
				"email-sending": { type: "boolean" },
				"no-email-sending": { type: "boolean" },
			},
		});
	} catch {
		throw new Problem("USAGE", "Opção inválida. Consulte inboxagents --help.");
	}
}

type Options = ReturnType<typeof parse>["values"];

function show(json: boolean, data: object, text: string) {
	stdout.write((json ? JSON.stringify({ ok: true, ...data }) : text) + "\n");
}

async function ask(prompt: string) {
	const reader = createInterface({ input: stdin, output: stderr });
	try {
		return (await reader.question(`${prompt} `)).trim();
	} finally {
		reader.close();
	}
}

async function choose(
	label: string,
	choices: Array<{ name: string; id: string }>,
	value: string | undefined,
	interactive: boolean,
	by: "name" | "id",
) {
	if (!choices.length) {
		throw new Problem("SELECTION", `Nenhuma opção acessível para ${label}.`);
	}
	if (value) {
		const item = choices.find((c) => c[by] === value);
		if (item) {
			return item;
		}
	} else if (choices.length === 1) {
		const [only] = choices;
		if (only) {
			return only;
		}
	} else if (interactive) {
		choices.forEach((c, i) => stderr.write(`  ${i + 1}. ${c.name} (${c.id})\n`));
		const answer = await ask(`Selecione ${label} pelo número:`);
		const selected = choices[Number(answer) - 1];
		if (selected) {
			return selected;
		}
	}
	throw new Problem("SELECTION", `Informe ${label} válido.`);
}

function renderPlan(result: ReturnType<typeof plan>, mode: string) {
	return [
		`InboxAgents · ${mode}`,
		...result.actions.map((a) => `${a.action.padEnd(8)} ${a.resource.padEnd(8)} ${a.name}`),
		`D1: ${result.migrations.join(", ") || "atualizado"}`,
		`HTTPS: ${result.https}`,
		...(result.email.enabled
			? [
					`E-mail: ${result.email.address} · roteamento ${result.email.routing} · DNS ${result.email.dns} · regra ${result.email.rule} · +detalhe ${result.email.subaddress}${result.email.catchAll ? " · catch-all ligado" : ""}`,
				]
			: ["E-mail: não configurado"]),
		...(result.sending.enabled
			? [`Envio: ${result.sending.address} · domínio ${result.sending.action}`]
			: ["Envio: não configurado"]),
		...(result.confirmDomain ? ["Confirmação do domínio pendente. Repita setup."] : []),
		`Access: ${result.access}`,
		freeNotice,
	].join("\n");
}

async function installation(
	cf: Cli,
	cwd: string,
	t: Target,
	command: string,
	o: Options,
	interactive: boolean,
) {
	const json = Boolean(o.json);
	const store = stateFile(t);
	if (o.offline) {
		const result = plan(t, { ids: {} }, await pendingMigrations(cf, t), await buildFingerprint());
		await preview(cf, cwd, t);
		show(
			json,
			{ mode: "offline", ...result, notice: freeNotice },
			renderPlan(result, "simulação local · conta não consultada"),
		);
		return;
	}
	const state = await store.read();
	const result = await inspect(cf, t, state);
	if (command !== "status") {
		await preview(cf, cwd, t);
	}
	if (command === "plan" || command === "status") {
		const httpsCheck =
			command === "status" && state.ids.worker && state.dns
				? await checkHttps(result.https)
				: undefined;
		show(
			json,
			{ mode: command, account: t.account, ...result, httpsCheck, notice: freeNotice },
			renderPlan(result, command) + (httpsCheck ? `\nVerificação HTTPS: ${httpsCheck}` : ""),
		);
		return;
	}
	if (!o.yes && result.changed) {
		if (!interactive) {
			throw new Problem("CONFIRM", "Revise com plan. Para executar sem interação, informe --yes.");
		}
		stderr.write(`${renderPlan(result, `conta ${t.account}`)}\n`);
		if ((await ask(`Digite ${t.host} para aplicar:`)) !== t.host) {
			throw new Problem("CANCELLED", "Operação cancelada.");
		}
	}
	const final = await store.locked(async () =>
		apply(cf, cwd, t, await store.read(), result, (checkpoint) => store.save(checkpoint)),
	);
	const httpsCheck = await checkHttps(final.https);
	show(
		json,
		{ mode: "setup", applied: result.changed, ...final, httpsCheck, notice: freeNotice },
		renderPlan(final, result.changed ? "provisionado" : "já atualizado") +
			`\nVerificação HTTPS: ${httpsCheck}`,
	);
}

async function execute(cwd: string, command: string, o: Options) {
	const json = Boolean(o.json);
	const interactive = Boolean(!json && stdin.isTTY && stderr.isTTY);
	const offline = Boolean(o.offline);
	const cf = new Cli(cwd, await cloudflareBin(offline));
	if (command === "install-cf") {
		const version = await cf.run(["--version"]);
		show(json, { cf: version }, `Cloudflare CLI ${version} disponível.`);
		return;
	}
	if (command === "login") {
		if (!interactive) {
			throw new Problem(
				"TTY",
				"O login requer um terminal interativo. Para CI, use a autenticação do cf.",
			);
		}
		await cf.login(Boolean(o["no-browser"]));
	}
	if (!offline) {
		let auth = await identity(cf);
		if (command === "setup" && interactive && !auth.authenticated) {
			await cf.login(Boolean(o["no-browser"]));
			auth = await identity(cf);
		}
		if (command === "doctor") {
			const runtime = {
				platform: process.platform,
				arch: process.arch,
				node: process.version,
				cf: await cf.run(["--version"]),
			};
			const permissions =
				auth.missing === null ? "não informadas" : auth.missing.join(", ") || "nenhuma ausente";
			show(
				json,
				{ ...runtime, ...auth },
				`${runtime.platform}/${runtime.arch} · Node ${runtime.node} · cf ${runtime.cf}\nAutenticado: ${auth.authenticated ? "sim" : "não"}\nPermissões: ${permissions}`,
			);
			return;
		}
		if (!auth.authenticated) {
			throw new Problem("AUTH", "Execute inboxagents login em um terminal.");
		}
		if (command === "login") {
			show(false, auth, "Autenticação confirmada pelo cf.");
			return;
		}
		if (auth.missing?.length && !["accounts", "domains"].includes(command)) {
			throw new Problem("PERMISSION", `Permissões ausentes: ${auth.missing.join(", ")}.`);
		}
	}
	let account = "0".repeat(32);
	let zoneId = "0".repeat(32);
	let zone = o.domain ? domain(o.domain) : "";
	if (!offline) {
		const available = await accounts(cf);
		if (command === "accounts") {
			show(json, { accounts: available }, available.map((a) => `${a.id}  ${a.name}`).join("\n"));
			return;
		}
		account = (
			await choose("--account", available, o.account && accountId(o.account), interactive, "id")
		).id;
		const active = await zones(cf, account);
		if (command === "domains") {
			show(json, { account, domains: active }, active.map((z) => z.name).join("\n"));
			return;
		}
		const selected = await choose("--domain", active, zone, interactive, "name");
		zone = selected.name;
		zoneId = selected.id;
	}
	if (!zone) {
		throw new Problem("DOMAIN", "Informe --domain.");
	}
	const email =
		o["allow-email"] ?? (interactive ? await ask("E-mail do administrador para o Access:") : "");
	const host = o.hostname ?? `inbox.${zone}`;
	const t = target({
		account,
		zoneId,
		zone,
		host,
		name: o.name,
		email,
		mailDomain: o["mail-domain"],
		mailAddress: o["mail-address"],
		catchAll: Boolean(o["catch-all"]),
		emailRouting: !o["no-email-routing"] && o["email-routing"] !== false,
		sendFrom: o["send-address"],
		emailSending: o["no-email-sending"] ? false : o["email-sending"],
	});
	await installation(cf, cwd, t, command, o, interactive);
}

async function main() {
	const { values: o, positionals } = parse();
	const json = Boolean(o.json);
	if (o.version) {
		const pkg = object(
			JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")),
		);
		const version = field(pkg, "version");
		show(json, { version }, version);
		return;
	}
	if (o.help || !positionals.length) {
		show(json, { help }, help);
		return;
	}
	const [input] = positionals;
	if (
		!input ||
		positionals.length !== 1 ||
		![
			"setup",
			"deploy",
			"doctor",
			"install-cf",
			"login",
			"accounts",
			"domains",
			"plan",
			"status",
		].includes(input)
	) {
		throw new Problem("USAGE", "Comando inválido. Consulte inboxagents --help.");
	}
	const create = input === "deploy" || input === "setup";
	const command = create ? (o["dry-run"] ? "plan" : "setup") : input;
	if (
		(o.offline && command !== "plan") ||
		(o["dry-run"] && command !== "plan") ||
		(o.yes && command !== "setup") ||
		(o.offline && o.account)
	) {
		throw new Problem("USAGE", "Combinação de opções inválida. Consulte inboxagents --help.");
	}
	if (o["no-email-routing"] && o["email-routing"]) {
		throw new Problem("USAGE", "Use --email-routing ou --no-email-routing, não ambos.");
	}
	if (o["no-email-sending"] && o["email-sending"]) {
		throw new Problem("USAGE", "Use --email-sending ou --no-email-sending, não ambos.");
	}
	if (o.yes && !(o.account && o.domain && o["allow-email"])) {
		throw new Problem("CONFIRM", "--yes exige --account, --domain e --allow-email explícitos.");
	}
	const cwd = await mkdtemp(join(tmpdir(), "inboxagents-"));
	try {
		await execute(cwd, command, o);
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
}

try {
	await main();
} catch (error) {
	const problem =
		error instanceof Problem
			? error
			: new Problem(
					"LOCAL",
					"Falha local. Confira a instalação, o build e as permissões dos arquivos.",
				);
	const message = process.argv.includes("--json")
		? JSON.stringify({ ok: false, error: { code: problem.code, message: problem.message } })
		: `Erro [${problem.code}]: ${problem.message}`;
	stderr.write(`${message}\n`);
	process.exitCode = 1;
}
