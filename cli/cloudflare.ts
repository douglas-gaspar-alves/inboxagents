import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { accountId, field, object, Problem, rows } from "./model.js";
import type { Row } from "./model.js";

const exec = promisify(execFile);

export interface Cloudflare {
	json(args: Array<string>, account?: string): Promise<Row | Array<Row>>;
	run(args: Array<string>, account?: string): Promise<string>;
}

// Use an absolute, checked cf entrypoint and an isolated working directory.
export class Cli implements Cloudflare {
	constructor(
		private readonly cwd: string,
		private readonly entry: string,
	) {}

	private environment(account?: string) {
		const env = { ...process.env };
		env.CF_SEND_TELEMETRY = "false";
		delete env.CLOUDFLARE_ZONE_ID;
		delete env.CLOUDFLARE_ACCOUNT_ID;
		if (account) {
			env.CLOUDFLARE_ACCOUNT_ID = accountId(account);
		}
		return env;
	}

	async run(args: Array<string>, account?: string) {
		try {
			const env = this.environment(account);
			if (args.includes("--dry-run")) {
				env.CI = "1";
			}
			const { stdout } = await exec(process.execPath, [this.entry, ...args], {
				cwd: this.cwd,
				env,
				timeout: 180_000,
				maxBuffer: 8 * 1024 * 1024,
				windowsHide: true,
			});
			return stdout.trim();
		} catch (error) {
			const operation = args
				.slice(0, 4)
				.filter((a) => /^[a-z]+(?:-[a-z]+)*$/.test(a))
				.join(" ");
			const detail = error instanceof Error && "stderr" in error ? String(error.stderr) : "";
			const reason = /403|permission|forbidden|unauthorized/i.test(detail)
				? "Confira as permissões da conta."
				: "Verifique a autenticação, a rede e o estado do recurso antes de repetir.";
			throw new Problem("CF_FAILED", `Falha em cf ${operation}. ${reason}`);
		}
	}

	async json(args: Array<string>, account?: string): Promise<Row | Array<Row>> {
		const text = await this.run(args, account);
		try {
			const parsed: unknown = JSON.parse(text);
			return Array.isArray(parsed) ? rows(parsed) : object(parsed);
		} catch {
			throw new Problem(
				"BAD_RESPONSE",
				"Resposta do cf sem JSON válido. Confira a versão pelo doctor.",
			);
		}
	}

	async login(noBrowser: boolean) {
		const args = [this.entry, "auth", "login"];
		if (noBrowser) {
			args.push("--no-browser");
		}
		const child = spawn(process.execPath, args, {
			cwd: this.cwd,
			stdio: "inherit",
			env: this.environment(),
		});
		await new Promise<void>((resolve, reject) => {
			const fail = () => reject(new Problem("LOGIN", "O login via cf não foi concluído."));
			child.once("error", fail);
			child.once("exit", (code) => (code === 0 ? resolve() : fail()));
		});
	}
}

// API tokens may omit scopes from whoami. In that case only actual API calls
// prove access; a dry run is never considered proof of write permissions.
const scopes = [
	"account:read",
	"zone:read",
	"dns_records:read",
	"workers_scripts:write",
	"workers_routes:write",
	"workers_kv:write",
	"d1:write",
	"queues:write",
	"access:write",
	"email_routing:write",
	"email_sending:write",
];

export async function identity(cf: Cloudflare) {
	const info = object(await cf.json(["auth", "whoami", "--json"]));
	const granted =
		Array.isArray(info.scopes) && info.scopes.length ? new Set<unknown>(info.scopes) : undefined;
	return {
		authenticated: info.authenticated === true && info.tokenValid !== false,
		missing: granted ? scopes.filter((scope) => !granted.has(scope)) : null,
	};
}

export async function list(cf: Cloudflare, args: Array<string>, account?: string) {
	const items: Array<Row> = [];
	const size = 20;
	for (let page = 1; page <= 500; page++) {
		const data = rows(
			await cf.json([...args, "--page", String(page), "--per-page", String(size)], account),
		);
		items.push(...data);
		if (data.length < size) {
			return items;
		}
	}
	throw new Problem("PAGINATION", "Limite de páginas atingido; inventário incompleto.");
}

export async function accounts(cf: Cloudflare) {
	return (await list(cf, ["accounts", "list"])).map((a) => ({
		id: accountId(field(a, "id")),
		name: field(a, "name"),
	}));
}

export async function zones(cf: Cloudflare, account: string) {
	const accessible = await list(
		cf,
		["zones", "list", "--status", "active", "--account-id", account],
		account,
	);
	return accessible
		.filter((z) => z.status === "active" && object(z.account).id === account)
		.map((z) => ({ id: accountId(field(z, "id")), name: field(z, "name") }));
}
