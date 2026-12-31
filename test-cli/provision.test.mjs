import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { inspect } from "../dist/cli/inspect.js";
import { apply, checkHttps } from "../dist/cli/provision.js";

const target = {
	account: "1".repeat(32),
	zoneId: "2".repeat(32),
	zone: "example.org",
	host: "inbox.example.org",
	name: "inboxagents",
	email: "admin@example.org",
	mailDomain: "example.org",
	mailAddress: "inbox@example.org",
	catchAll: false,
	emailRouting: true,
	sendFrom: "inbox@example.org",
	emailSending: true,
};
const id = (digit) => digit.repeat(32);
const dnsRecord = { id: id("9"), name: target.host, proxied: true };
const mailRecords = () => [
	{ type: "MX", name: target.mailDomain, content: "route1.mx.cloudflare.net", priority: 37 },
	{ type: "MX", name: target.mailDomain, content: "route2.mx.cloudflare.net", priority: 20 },
	{ type: "MX", name: target.mailDomain, content: "route3.mx.cloudflare.net", priority: 13 },
	{
		type: "TXT",
		name: target.mailDomain,
		content: "v=spf1 include:_spf.mx.cloudflare.net ~all",
	},
];
const dkimRecords = () => [
	{
		type: "TXT",
		name: `cf2024-1._domainkey.${target.mailDomain}`,
		content: "v=DKIM1; h=sha256; k=rsa; p=test",
	},
];
const literalRule = (overrides = {}) => ({
	id: id("a"),
	name: "inboxagents-inbox",
	enabled: true,
	source: "wrangler",
	matchers: [{ type: "literal", field: "to", value: target.mailAddress }],
	actions: [{ type: "worker", value: [target.name] }],
	...overrides,
});
const policy = "zero-trust access policies";
const app = "zero-trust access applications";

// The fake accepts only the Cloudflare commands used by this release. A billing,
// destructive or unscoped operation fails the test instead of reaching a network.
class FakeCloudflare {
	writes = [];
	migrated = false;
	records = [];
	deployment = "initial";
	settingsEnabled = false;
	subaddressEnabled = false;
	sendingRows = [];
	sendingStatus = "unconfigured";
	sendingErrors = [];
	sendingPreviewErrors = [];
	mailRecords = [];
	dkimRecords = [];
	rules = [];
	catchAll = {
		id: "catch-all",
		enabled: false,
		source: "api",
		matchers: [{ type: "all" }],
		actions: [],
	};
	tables = {
		d1: [],
		"kv namespaces": [],
		queues: [],
		[policy]: [],
		[app]: [],
		workers: [],
	};

	json(args, account) {
		assert.equal(account, target.account);
		const firstFlag = args.findIndex((a) => a.startsWith("--"));
		const command = args.slice(0, firstFlag < 0 ? args.length : firstFlag).join(" ");
		const option = (key) => args[args.indexOf(`--${key}`) + 1];
		if (command === "zero-trust organization get") {
			return { auth_domain: "test.cloudflareaccess.com" };
		}
		if (command === "dns records list") {
			assert.equal(option("zone"), target.zoneId);
			if (option("name") === target.host) {
				return this.records;
			}
			if (option("name") === target.mailDomain) {
				return this.mailRecords;
			}
			if (option("name") === `cf2024-1._domainkey.${target.mailDomain}`) {
				return this.dkimRecords;
			}
			assert.fail(option("name"));
		}
		if (command === "email-routing settings get") {
			assert.equal(option("zone"), target.zoneId);
			return { enabled: this.settingsEnabled, support_subaddress: this.subaddressEnabled };
		}
		if (command === "email-routing rules list-account") {
			assert.equal(option("zone"), target.zoneId);
			return this.rules;
		}
		if (command === "email-routing rules catch-all get") {
			assert.equal(option("zone"), target.zoneId);
			return this.catchAll;
		}
		if (command === "email-sending subdomains list") {
			assert.equal(option("zone"), target.zoneId);
			return this.sendingRows;
		}
		if (command.startsWith("email-sending subdomains dns status ")) {
			assert.equal(option("zone"), target.zoneId);
			assert.ok(command.endsWith(id("c")));
			return { status: this.sendingStatus, errors: this.sendingErrors, records: [] };
		}
		if (command === "email-sending subdomains preview") {
			assert.equal(option("zone"), target.zoneId);
			assert.equal(option("name"), target.mailDomain);
			return { errors: this.sendingPreviewErrors, records: [] };
		}
		if (command === "email-sending subdomains create") {
			assert.equal(option("zone"), target.zoneId);
			assert.equal(option("name"), target.mailDomain);
			if (this.fail === "email-sending") {
				throw new Error("interrupted");
			}
			this.writes.push("email-sending subdomains create");
			const row = {
				name: target.mailDomain,
				tag: id("c"),
				enabled: true,
				return_path_domain: `cf-bounce.${target.mailDomain}`,
			};
			this.sendingRows = [row];
			this.sendingStatus = this.sendingDelayed ? "unconfigured" : "ready";
			this.sendingErrors = this.sendingDelayed ? [{ code: "mx.missing" }] : [];
			return row;
		}
		if (command.startsWith("d1 query ")) {
			assert.match(option("sql"), /^SELECT /);
			const names = option("sql").includes("sqlite_master")
				? [{ name: "d1_migrations" }]
				: [
						{ name: "0001_foundation.sql" },
						{ name: "0002_email_routing.sql" },
						{ name: "0003_mailbox_sending.sql" },
						{ name: "0004_api_tokens.sql" },
						{ name: "0005_operations.sql" },
					];
			return [{ success: true, results: this.migrated ? names : [] }];
		}
		if (command === "workers deployments list") {
			return [{ id: this.deployment, versions: [{}] }];
		}
		for (const [table, data] of Object.entries(this.tables)) {
			if (command === `${table} list`) {
				return data;
			}
			if (command.startsWith(`${table} get `)) {
				return data[0];
			}
			if (command !== `${table} create`) {
				continue;
			}
			if (this.fail === table) {
				throw new Error("interrupted");
			}
			this.writes.push(command);
			assert.equal(data.length, 0, `unexpected second create: ${table}`);
			if (table === "d1") {
				data.push({ name: option("name"), uuid: id("3") });
			} else if (table === "kv namespaces") {
				data.push({ title: option("title"), id: id("4") });
			} else if (table === "queues") {
				data.push({ queue_name: option("queue-name"), queue_id: id("5") });
			} else if (table === policy) {
				data.push({ ...JSON.parse(option("body")), id: id("6") });
			} else if (table === app) {
				data.push({ ...JSON.parse(option("body")), id: id("7"), aud: "inbox-audience" });
			} else {
				assert.fail(command);
			}
			return data[0];
		}
		assert.fail(command);
	}

	run(args, account) {
		assert.equal(account, target.account);
		if (args.includes("--dry-run")) {
			if (this.dnsRace) {
				this.records = [dnsRecord];
			}
			if (this.emailRace) {
				this.settingsEnabled = true;
				this.rules = [literalRule({ actions: [{ type: "worker", value: ["other-worker"] }] })];
			}
			return "";
		}
		if (args[0] === "email-sending") {
			assert.deepEqual(args, [
				"email-sending",
				"subdomains",
				"dns",
				"fix",
				id("c"),
				"--zone",
				target.zoneId,
			]);
			this.writes.push("email-sending subdomains dns fix");
			this.sendingStatus = "ready";
			this.sendingErrors = [];
			return "";
		}
		if (args[0] === "email-routing") {
			if (args[1] === "settings") {
				assert.deepEqual(args, [
					"email-routing",
					"settings",
					"edit",
					"--zone",
					target.zoneId,
					"--support-subaddress",
					"true",
				]);
				this.writes.push("email-routing settings edit");
				this.subaddressEnabled = true;
				return "";
			}
			assert.deepEqual(args, ["email-routing", "enable", "--zone", target.zoneId]);
			if (this.fail === "email-routing") {
				throw new Error("interrupted");
			}
			this.writes.push("email-routing enable");
			this.settingsEnabled = true;
			if (!this.mailRecords.length) {
				this.mailRecords = mailRecords();
			}
			if (!this.dkimRecords.length) {
				this.dkimRecords = dkimRecords();
			}
			return "";
		}
		if (args[0] === "d1") {
			assert.deepEqual(args.slice(1, 5), ["migrations", "apply", id("3"), "--dir"]);
			this.migrated = true;
			this.writes.push("migrate");
			return "";
		}
		assert.deepEqual(args, ["deploy", "--prebuilt", "--no-provision"]);
		assert.equal(this.tables[app][0].policies[0].id, this.tables[policy][0].id);
		assert.deepEqual(this.tables[policy][0].include, [{ email: { email: target.email } }]);
		this.writes.push("deploy");
		this.tables.workers = [{ name: target.name, id: id("8") }];
		this.records = this.delayed ? [] : [dnsRecord];
		if (target.emailSending) {
			assert.equal(this.sendingRows.length, 1);
			assert.equal(this.sendingStatus, "ready");
		}
		if (target.emailRouting) {
			assert.equal(this.settingsEnabled, true);
			if (!this.emailDelayed) {
				this.rules = [literalRule()];
			}
			this.catchAll = {
				id: "catch-all",
				enabled: target.catchAll,
				source: target.catchAll ? "wrangler" : "api",
				matchers: [{ type: "all" }],
				actions: target.catchAll ? [{ type: "worker", value: [target.name] }] : [],
			};
		}
		return "";
	}
}

async function fixture(t) {
	const cwd = await mkdtemp(join(tmpdir(), "ia-fixture-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	const cf = new FakeCloudflare();
	const state = { ids: {} };
	const run = async (checkpoint = state) => {
		const current = structuredClone(checkpoint);
		const plan = await inspect(cf, target, current);
		return apply(cf, cwd, target, current, plan, (data) =>
			Object.assign(state, structuredClone(data)),
		);
	};
	return { cf, cwd, state, run };
}

await test("provisions the reviewed resources, protects the origin before deploy and converges", async (t) => {
	const { cf, cwd, state, run } = await fixture(t);
	const plan = await inspect(cf, target, state);
	assert.equal(plan.changed, true);
	assert.deepEqual(cf.writes, []);
	assert.equal((await run()).changed, false);
	assert.deepEqual(cf.writes, [
		"d1 create",
		"migrate",
		"kv namespaces create",
		"queues create",
		`${policy} create`,
		`${app} create`,
		"email-routing enable",
		"email-routing settings edit",
		"email-sending subdomains create",
		"deploy",
	]);
	assert.deepEqual(plan.sending, {
		enabled: true,
		domain: target.mailDomain,
		address: target.sendFrom,
		action: "create",
		dnsStatus: "create",
	});
	assert.deepEqual(plan.email, {
		enabled: true,
		domain: target.mailDomain,
		address: target.mailAddress,
		catchAll: false,
		routing: "create",
		dns: "create",
		rule: "create",
		subaddress: "create",
		catchAllAction: "keep",
		needsEnable: true,
	});
	const config = JSON.parse(
		await readFile(join(cwd, ".cloudflare/output/v1/workers/default/worker.config.json"), "utf8"),
	);
	assert.equal(config.workersDev, false);
	assert.equal(config.previewUrls, false);
	assert.equal(config.domains[0].hostname, target.host);
	assert.equal(config.env.DB.id, id("3"));
	assert.equal(config.env.MAIL.id, id("4"));
	assert.equal(config.env.EVENTS.name, "inboxagents-events");
	assert.equal(config.triggers[0].name, config.env.EVENTS.name);
	assert.equal(config.env.ACCESS_AUD.value, "inbox-audience");
	assert.deepEqual(config.triggers.find((trigger) => trigger.type === "email").addresses, [
		target.mailAddress,
	]);
	assert.equal(config.env.MAIL_DOMAIN.value, target.mailDomain);
	assert.equal(config.env.MAIL_ADDRESS.value, target.mailAddress);
	assert.equal(config.env.MAIL_CATCH_ALL.value, "false");
	assert.deepEqual(config.env.EMAIL, {
		type: "send-email",
		allowedSenderAddresses: [target.sendFrom],
	});
	assert.equal(config.env.MAIL_FROM.value, target.sendFrom);
	assert.equal(config.env.EMAIL_SENDING.value, "true");
	assert.equal(config.env.ADMIN_EMAIL.value, target.email);
	assert.equal(state.mailRule, id("a"));
	assert.equal(state.sendingTag, id("c"));
	assert.equal(state.sendAddress, target.sendFrom);
	cf.writes.length = 0;
	await run();
	assert.deepEqual(cf.writes, []);
});

await test("interrupted creation resumes from a persisted ID and migration history", async (t) => {
	const { cf, state, run } = await fixture(t);
	cf.fail = "queues";
	await assert.rejects(run(), /interrupted/);
	assert.deepEqual(state.ids, { db: id("3"), kv: id("4") });
	cf.fail = undefined;
	await run();
	assert.equal(cf.writes.filter((action) => action === "migrate").length, 1);
	assert.equal(cf.writes.at(-1), "deploy");
});

await test("never takes over an existing hostname, Access rule or unowned resource", async (t) => {
	const { cf, run } = await fixture(t);
	cf.records = [dnsRecord];
	await assert.rejects(run(), { code: "CONFLICT" });
	cf.records = [];
	cf.tables[app] = [{ id: id("b"), name: "other", domain: "*.example.org/path" }];
	await assert.rejects(run(), { code: "CONFLICT" });
	cf.tables[app] = [];
	cf.tables["kv namespaces"] = [{ id: id("c"), title: "inboxagents-mail" }];
	await assert.rejects(run(), { code: "CONFLICT" });
	assert.deepEqual(cf.writes, []);
	cf.tables["kv namespaces"] = [];
	cf.mailRecords = [{ type: "MX", name: target.mailDomain, content: "mx.other.example" }];
	await assert.rejects(run(), { code: "CONFLICT" });
	assert.deepEqual(cf.writes, []);
	cf.mailRecords = [
		{ type: "TXT", name: target.mailDomain, content: "v=spf1 include:_spf.google.com ~all" },
	];
	await assert.rejects(run(), { code: "SPF" });
	cf.mailRecords = mailRecords();
	cf.dkimRecords = dkimRecords();
	cf.settingsEnabled = true;
	cf.rules = [literalRule({ actions: [{ type: "forward", value: ["someone@example.net"] }] })];
	await assert.rejects(run(), { code: "CONFLICT" });
	assert.deepEqual(cf.writes, []);
});

await test("rechecks DNS after the final dry run and blocks a competing record", async (t) => {
	const { cf, run } = await fixture(t);
	cf.dnsRace = true;
	await assert.rejects(run(), { code: "CONFLICT" });
	assert.equal(cf.writes.includes("deploy"), false);
});

await test("rechecks Email Routing after the final dry run and blocks a competing rule", async (t) => {
	const { cf, run } = await fixture(t);
	cf.emailRace = true;
	await assert.rejects(run(), { code: "CONFLICT" });
	assert.equal(cf.writes.includes("deploy"), false);
});

await test("a delayed routing rule is confirmed by redeploying the same build", async (t) => {
	const { cf, run, state } = await fixture(t);
	cf.emailDelayed = true;
	await assert.rejects(run(), { code: "EMAIL_PENDING" });
	assert.equal(state.ids.worker, id("8"));
	cf.emailDelayed = false;
	assert.equal((await run()).email.rule, "keep");
	assert.equal(cf.writes.filter((action) => action === "deploy").length, 2);
	assert.equal(state.mailRule, id("a"));
});

await test("catch-all is explicit and can be turned off by the managed Worker config", async (t) => {
	const { cf, cwd, run } = await fixture(t);
	target.catchAll = true;
	try {
		await run();
		const config = JSON.parse(
			await readFile(join(cwd, ".cloudflare/output/v1/workers/default/worker.config.json"), "utf8"),
		);
		assert.deepEqual(config.triggers.find((trigger) => trigger.type === "email").addresses, [
			target.mailAddress,
			`*@${target.mailDomain}`,
		]);
		assert.equal(cf.catchAll.enabled, true);
		cf.writes.length = 0;
		target.catchAll = false;
		await run();
		assert.deepEqual(cf.writes, ["deploy"]);
		assert.equal(cf.catchAll.enabled, false);
	} finally {
		target.catchAll = false;
	}
});

await test("sending DNS conflicts are detected before any write", async (t) => {
	const { cf, run } = await fixture(t);
	cf.sendingPreviewErrors = [{ code: "mx.foreign" }];
	await assert.rejects(run(), { code: "CONFLICT" });
	assert.deepEqual(cf.writes, []);
});

await test("delayed sending DNS blocks the deploy until it is ready", async (t) => {
	const { cf, run, state } = await fixture(t);
	cf.sendingDelayed = true;
	await assert.rejects(run(), { code: "STALE" });
	assert.equal(cf.writes.includes("deploy"), false);
	assert.equal(state.sendingTag, id("c"));
	cf.sendingDelayed = false;
	cf.sendingStatus = "ready";
	cf.sendingErrors = [];
	await run();
	assert.equal(cf.writes.filter((action) => action === "deploy").length, 1);
});

await test("missing sending DNS is repaired without redeploying the Worker", async (t) => {
	const { cf, run } = await fixture(t);
	await run();
	cf.writes.length = 0;
	cf.sendingStatus = "unconfigured";
	cf.sendingErrors = [{ code: "mx.missing" }];
	await run();
	assert.deepEqual(cf.writes, ["email-sending subdomains dns fix"]);
});

await test("email sending can be omitted while routing remains enabled", async (t) => {
	const { cf, cwd, run } = await fixture(t);
	target.emailSending = false;
	try {
		assert.equal((await inspect(cf, target, { ids: {} })).sending.enabled, false);
		await run();
		assert.deepEqual(cf.writes, [
			"d1 create",
			"migrate",
			"kv namespaces create",
			"queues create",
			`${policy} create`,
			`${app} create`,
			"email-routing enable",
			"email-routing settings edit",
			"deploy",
		]);
		const config = JSON.parse(
			await readFile(join(cwd, ".cloudflare/output/v1/workers/default/worker.config.json"), "utf8"),
		);
		assert.equal(config.env.EMAIL, undefined);
		assert.equal(config.env.EMAIL_SENDING.value, "false");
	} finally {
		target.emailSending = true;
	}
});

await test("email routing can be omitted for a legacy infrastructure-only installation", async (t) => {
	const { cf, cwd, run } = await fixture(t);
	target.emailRouting = false;
	target.emailSending = false;
	try {
		assert.equal((await inspect(cf, target, { ids: {} })).email.enabled, false);
		await run();
		assert.deepEqual(cf.writes, [
			"d1 create",
			"migrate",
			"kv namespaces create",
			"queues create",
			`${policy} create`,
			`${app} create`,
			"deploy",
		]);
		const config = JSON.parse(
			await readFile(join(cwd, ".cloudflare/output/v1/workers/default/worker.config.json"), "utf8"),
		);
		assert.equal(
			config.triggers.some((trigger) => trigger.type === "email"),
			false,
		);
		assert.equal(config.env.EMAIL, undefined);
	} finally {
		target.emailRouting = true;
		target.emailSending = true;
	}
});

await test("a delayed DNS record is confirmed without a second deploy", async (t) => {
	const { cf, run, state } = await fixture(t);
	cf.delayed = true;
	await assert.rejects(run(), { code: "DNS_PENDING" });
	assert.equal((await inspect(cf, target, state)).confirmDomain, true);
	cf.records = [dnsRecord];
	assert.equal((await run()).confirmDomain, false);
	assert.equal(cf.writes.filter((action) => action === "deploy").length, 1);
	cf.records = [{ ...dnsRecord, proxied: false }];
	await assert.rejects(run(), { code: "CONFLICT" });
});

await test("a stale review is rejected before the first write", async (t) => {
	const { cf, cwd, state } = await fixture(t);
	const approved = await inspect(cf, target, state);
	approved.migrations = [];
	await assert.rejects(
		apply(cf, cwd, target, state, approved, () => assert.fail()),
		{ code: "STALE" },
	);
	assert.deepEqual(cf.writes, []);
});

await test("stops on externally changed deployments or broadened Access policy", async (t) => {
	const { cf, run } = await fixture(t);
	await run();
	cf.writes.length = 0;
	cf.deployment = "external";
	await assert.rejects(run(), { code: "CONFLICT" });
	cf.deployment = "initial";
	cf.tables[policy][0].include.push({ everyone: {} });
	await assert.rejects(run(), { code: "CONFLICT" });
	assert.deepEqual(cf.writes, []);
});

await test("a public success response fails the HTTPS check, redirects are not followed", async (t) => {
	const url = `https://${target.host}/health`;
	const mock = t.mock.method(globalThis, "fetch", () => new Response("open"));
	await assert.rejects(checkHttps(url), { code: "OPEN" });
	mock.mock.mockImplementation(() =>
		Response.redirect("https://example.cloudflareaccess.com/login"),
	);
	assert.equal(await checkHttps(url), "access-login");
	assert.equal(mock.mock.calls[1].arguments[1].redirect, "manual");
});
