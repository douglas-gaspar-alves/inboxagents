import { createHash } from "node:crypto";
import { cp, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { names, object, Problem, rows } from "./model.js";
import type { Target } from "./model.js";
import type { Cloudflare } from "./cloudflare.js";

export const migrations = fileURLToPath(new URL("../../migrations/", import.meta.url));
const artifact = fileURLToPath(new URL("../worker/", import.meta.url));

export async function buildFingerprint() {
	const hash = createHash("sha256");
	const files = await readdir(artifact, { recursive: true, withFileTypes: true });
	for (const file of files.filter((f) => f.isFile()).sort((a, b) => a.name.localeCompare(b.name))) {
		hash.update(file.name);
		hash.update(await readFile(join(file.parentPath, file.name)));
	}
	return hash.digest("hex");
}

export interface Bindings {
	db: string;
	kv: string;
	aud: string;
}

// Never edit a shared checkout or include deployment-specific configuration in npm.
export async function stage(cwd: string, t: Target, bindings?: Bindings) {
	const dest = join(cwd, ".cloudflare", "output", "v1");
	await cp(artifact, dest, { recursive: true });
	const path = join(dest, "workers", "default", "worker.config.json");
	const config = object(JSON.parse(await readFile(path, "utf8")));
	const env = object(config.env);
	const triggers = rows(config.triggers);
	const queue = triggers.find((trigger) => trigger.type === "queue");
	const emailTrigger = triggers.find((trigger) => trigger.type === "email");
	if (
		!queue ||
		!emailTrigger ||
		!Array.isArray(emailTrigger.addresses) ||
		config.workersDev !== false ||
		config.previewUrls !== false ||
		object(env.DB).type !== "d1" ||
		object(env.MAIL).type !== "kv" ||
		object(env.EVENTS).type !== "queue" ||
		object(env.MAIL_DOMAIN).type !== "text" ||
		object(env.MAIL_ADDRESS).type !== "text" ||
		object(env.MAIL_CATCH_ALL).type !== "text" ||
		object(env.MAIL_FROM).type !== "text" ||
		object(env.EMAIL_SENDING).type !== "text" ||
		object(env.ADMIN_EMAIL).type !== "text" ||
		(t.emailSending && (!env.EMAIL || object(env.EMAIL).type !== "send-email"))
	) {
		throw new Problem("BUILD", "Configuração de implantação incompatível.");
	}
	const ids = names(t);
	config.name = ids.worker;
	config.domains = [{ hostname: t.host, production: true, previews: false }];
	queue.name = ids.queue;
	object(env.EVENTS).name = ids.queue;
	object(env.DB).name = ids.db;
	object(env.INBOX_HOST).value = t.host;
	object(env.MAIL_DOMAIN).value = t.mailDomain;
	object(env.MAIL_ADDRESS).value = t.mailAddress;
	object(env.MAIL_CATCH_ALL).value = String(t.emailRouting && t.catchAll);
	object(env.MAIL_FROM).value = t.sendFrom;
	object(env.EMAIL_SENDING).value = String(t.emailSending);
	object(env.ADMIN_EMAIL).value = t.email;
	if (t.emailSending) {
		object(env.EMAIL).allowedSenderAddresses = [t.sendFrom];
	} else {
		delete env.EMAIL;
	}
	if (t.emailRouting) {
		emailTrigger.addresses = [t.mailAddress, ...(t.catchAll ? [`*@${t.mailDomain}`] : [])];
	} else {
		config.triggers = triggers.filter((trigger) => trigger !== emailTrigger);
	}
	if (bindings) {
		object(env.DB).id = bindings.db;
		object(env.MAIL).id = bindings.kv;
		object(env.ACCESS_AUD).value = bindings.aud;
	}
	await writeFile(path, JSON.stringify(config), { mode: 0o600 });
}

export async function preview(cf: Cloudflare, cwd: string, t: Target) {
	await stage(cwd, t);
	await cf.run(["deploy", "--prebuilt", "--no-provision", "--dry-run"], t.account);
}

export async function publish(
	cf: Cloudflare,
	cwd: string,
	t: Target,
	bindings: Bindings,
	preflight: () => Promise<void>,
) {
	await stage(cwd, t, bindings);
	await cf.run(["deploy", "--prebuilt", "--no-provision", "--dry-run"], t.account);
	await preflight();
	await cf.run(["deploy", "--prebuilt", "--no-provision"], t.account);
}
