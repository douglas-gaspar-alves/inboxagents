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
};
const id = (digit) => digit.repeat(32);
const dnsRecord = { id: id("9"), name: target.host, proxied: true };
const policy = "zero-trust access policies";
const app = "zero-trust access applications";

// The fake accepts only the Cloudflare commands used by this release. A billing,
// destructive or unscoped operation fails the test instead of reaching a network.
class FakeCloudflare {
	writes = [];
	migrated = false;
	records = [];
	deployment = "initial";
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
			assert.equal(option("name"), target.host);
			return this.records;
		}
		if (command.startsWith("d1 query ")) {
			assert.match(option("sql"), /^SELECT /);
			const name = option("sql").includes("sqlite_master")
				? "d1_migrations"
				: "0001_foundation.sql";
			return [{ success: true, results: this.migrated ? [{ name }] : [] }];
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
		"deploy",
	]);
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
});

await test("rechecks DNS after the final dry run and blocks a competing record", async (t) => {
	const { cf, run } = await fixture(t);
	cf.dnsRace = true;
	await assert.rejects(run(), { code: "CONFLICT" });
	assert.equal(cf.writes.includes("deploy"), false);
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
