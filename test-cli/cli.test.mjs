import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { identity, list, zones } from "../dist/cli/cloudflare.js";
import { domain, target } from "../dist/cli/model.js";
import { stateFile } from "../dist/cli/state.js";

const exec = promisify(execFile);
const bin = join(process.cwd(), "dist/cli/index.js");
const input = {
	account: "a".repeat(32),
	zoneId: "b".repeat(32),
	zone: "example.org",
	host: "inbox.example.org",
	name: "inboxagents",
	email: "admin@example.org",
};

async function temp(t) {
	const path = await mkdtemp(join(tmpdir(), "ia-cli-"));
	t.after(() => rm(path, { recursive: true, force: true }));
	return path;
}

await test("validation rejects hosts outside the selected zone and invalid identifiers", () => {
	assert.deepEqual(target(input), {
		...input,
		mailDomain: input.zone,
		mailAddress: `inbox@${input.zone}`,
		catchAll: false,
		emailRouting: true,
		sendFrom: `inbox@${input.zone}`,
		emailSending: true,
	});
	assert.equal(target({ ...input, emailRouting: false }).emailSending, false);
	assert.equal(
		target({ ...input, mailAddress: "suporte@example.org" }).mailAddress,
		"suporte@example.org",
	);
	assert.equal(domain("EXEMPLO.com"), "exemplo.com");
	assert.equal(domain("ação.com"), "xn--ao-siap.com");
	for (const change of [
		{ account: "" },
		{ name: "../demo" },
		{ email: "admin@example.org,other@example.org" },
		{ email: "*@example.org" },
		{ zone: "https://example.org" },
		{ host: "example.org" },
		{ host: "inbox.evil-example.org" },
		{ host: "example.org/path" },
		{ host: "*.example.org" },
		{ host: "inbox..example.org" },
		{ host: "1.2.3.4" },
		{ mailDomain: "mail.example.org" },
		{ mailDomain: "other.example.org" },
		{ mailAddress: "inbox@other.example.org" },
		{ mailAddress: "inbox+tag@example.org" },
		{ mailAddress: "*@example.org" },
		{ mailAddress: "inbox@example.org,other@example.org" },
		{ sendFrom: "noreply@other.example.org" },
		{ sendFrom: "noreply+alerts@example.org" },
		{ emailRouting: false, emailSending: true },
	]) {
		assert.throws(() => target({ ...input, ...change }));
	}
});

await test("the installed cf can preview a fresh deployment with no credentials or project directory", async (t) => {
	const cwd = await temp(t);
	const { stdout, stderr } = await exec(
		process.execPath,
		[
			bin,
			"setup",
			"--dry-run",
			"--offline",
			"--domain",
			input.zone,
			"--allow-email",
			input.email,
			"--json",
		],
		{ cwd, env: { PATH: process.env.PATH, HOME: cwd, XDG_CONFIG_HOME: cwd, CI: "1" } },
	);
	const plan = JSON.parse(stdout);
	assert.equal(stderr, "");
	assert.equal(plan.mode, "offline");
	assert.equal(plan.https, "https://inbox.example.org/health");
	assert.deepEqual(
		plan.actions.map((s) => s.resource),
		["db", "kv", "queue", "policy", "app", "worker"],
	);
	assert.deepEqual(plan.migrations, [
		"0001_foundation.sql",
		"0002_email_routing.sql",
		"0003_mailbox_sending.sql",
		"0004_api_tokens.sql",
		"0005_operations.sql",
	]);
	assert.deepEqual(plan.email, {
		enabled: true,
		domain: input.zone,
		address: `inbox@${input.zone}`,
		catchAll: false,
		routing: "create",
		dns: "create",
		rule: "create",
		subaddress: "create",
		catchAllAction: "keep",
		needsEnable: true,
	});
	assert.deepEqual(plan.sending, {
		enabled: true,
		domain: input.zone,
		address: `inbox@${input.zone}`,
		action: "create",
		dnsStatus: "create",
	});

	const custom = await exec(
		process.execPath,
		[
			bin,
			"plan",
			"--offline",
			"--domain",
			input.zone,
			"--allow-email",
			input.email,
			"--mail-address",
			"contato@example.org",
			"--send-address",
			"noreply@example.org",
			"--catch-all",
			"--json",
		],
		{ cwd, env: { PATH: process.env.PATH, HOME: cwd, XDG_CONFIG_HOME: cwd, CI: "1" } },
	);
	const customPlan = JSON.parse(custom.stdout);
	assert.equal(customPlan.email.address, "contato@example.org");
	assert.equal(customPlan.email.catchAll, true);
	assert.equal(customPlan.email.catchAllAction, "create");
	assert.equal(customPlan.sending.address, "noreply@example.org");

	const disabled = await exec(
		process.execPath,
		[
			bin,
			"plan",
			"--offline",
			"--domain",
			input.zone,
			"--allow-email",
			input.email,
			"--no-email-routing",
			"--json",
		],
		{ cwd, env: { PATH: process.env.PATH, HOME: cwd, XDG_CONFIG_HOME: cwd, CI: "1" } },
	);
	assert.equal(JSON.parse(disabled.stdout).email.enabled, false);
	assert.equal(JSON.parse(disabled.stdout).sending.enabled, false);

	const sendingDisabled = await exec(
		process.execPath,
		[
			bin,
			"plan",
			"--offline",
			"--domain",
			input.zone,
			"--allow-email",
			input.email,
			"--no-email-sending",
			"--json",
		],
		{ cwd, env: { PATH: process.env.PATH, HOME: cwd, XDG_CONFIG_HOME: cwd, CI: "1" } },
	);
	assert.equal(JSON.parse(sendingDisabled.stdout).email.enabled, true);
	assert.equal(JSON.parse(sendingDisabled.stdout).sending.enabled, false);
});

await test("ambiguous flags fail without applying or printing a supplied value", async () => {
	for (const options of [
		["plan", "--yes"],
		["deploy", "--offline"],
		["setup", "--yes", "--domain", input.zone, "--allow-email", input.email],
		["plan", "--email-routing", "--no-email-routing", "--domain", input.zone],
		["plan", "--email-sending", "--no-email-sending", "--domain", input.zone],
		["login", "--dry-run"],
		["setup", "--unknown", "private-input"],
	]) {
		await assert.rejects(exec(process.execPath, [bin, ...options, "--json"]), (error) => {
			assert.equal(JSON.parse(error.stderr).ok, false);
			assert.equal(error.stdout, "");
			assert.doesNotMatch(error.stderr, /private-input/);
			return true;
		});
	}
});

await test("scope and token validity checks do not return identity data", async () => {
	const auth = await identity({
		json: () => ({
			authenticated: true,
			tokenValid: false,
			email: input.email,
			scopes: ["zone:read"],
		}),
	});
	assert.equal(auth.authenticated, false);
	assert.equal(auth.missing.includes("d1:write"), true);
	assert.equal(JSON.stringify(auth).includes(input.email), false);
});

await test("paginates inventory and filters out zones from other accounts", async () => {
	const cf = {
		json: (args) =>
			args.includes("1") ? Array.from({ length: 20 }, () => ({})) : [{ name: "last" }],
	};
	assert.equal((await list(cf, ["workers", "list"])).length, 21);
	const zone = {
		id: input.zoneId,
		name: input.zone,
		status: "active",
		account: { id: input.account },
	};
	const found = await zones(
		{ json: () => [zone, { ...zone, account: { id: "other" } }, { ...zone, status: "pending" }] },
		input.account,
	);
	assert.deepEqual(found, [{ id: input.zoneId, name: input.zone }]);
});

await test("state is exclusive, scoped by installation and excludes the Access address", async (t) => {
	const root = await temp(t);
	const previous = process.env.INBOXAGENTS_HOME;
	process.env.INBOXAGENTS_HOME = root;
	const store = stateFile(input);
	if (previous === undefined) {
		delete process.env.INBOXAGENTS_HOME;
	} else {
		process.env.INBOXAGENTS_HOME = previous;
	}
	await store.locked(async () => {
		await assert.rejects(
			store.locked(() => undefined),
			{ code: "LOCK" },
		);
		await store.save({ ids: { db: input.zoneId } });
	});
	assert.deepEqual(await store.read(), { ids: { db: input.zoneId } });
	const contents = await readFile(join(root, input.account, "inboxagents.json"), "utf8");
	assert.equal(contents.includes(input.email), false);
});
