import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { field, object, Problem } from "./model.js";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));

export function home() {
	return resolve(process.env.INBOXAGENTS_HOME || join(homedir(), ".inboxagents"));
}

async function manifest(path: string) {
	return object(JSON.parse(await readFile(path, "utf8")));
}

// Check the versions resolved by cf itself, including nested dependencies.
async function entry(directory: string, version: string, wsVersion: string) {
	const cf = join(directory, "node_modules", "cf");
	try {
		const pkg = join(cf, "package.json");
		if ((await manifest(pkg)).version !== version) {
			return;
		}
		const miniflare = createRequire(pkg).resolve("miniflare");
		const ws = createRequire(miniflare).resolve("ws/package.json");
		if ((await manifest(ws)).version !== wsVersion) {
			return;
		}
		const bin = join(cf, "bin", "cf");
		await access(bin);
		return bin;
	} catch {
		return;
	}
}

export async function cloudflareBin(offline: boolean) {
	const tools = join(root, "tools", "cf");
	const pkg = await manifest(join(tools, "package.json"));
	const version = field(object(pkg.dependencies), "cf");
	const ws = field(object(pkg.overrides), "ws");
	// Source checkouts already have the pinned toolchain after npm ci.
	const local = await entry(root, version, ws);
	if (local) {
		return local;
	}
	const lock = await readFile(join(tools, "npm-shrinkwrap.json"));
	const digest = createHash("sha256").update(lock).digest("hex").slice(0, 16);
	const cache = join(home(), "tools");
	const dest = join(cache, `cf-${process.platform}-${process.arch}-${digest}`);
	const cached = await entry(dest, version, ws);
	if (cached) {
		return cached;
	}
	if (offline) {
		throw new Problem("CF_MISSING", "Execute inboxagents install-cf antes de usar --offline.");
	}

	// npm ignores overrides supplied by a dependency. Make the packaged lockfile
	// the root of an isolated install, then publish the completed directory atomically.
	await mkdir(cache, { recursive: true, mode: 0o700 });
	const temp = await mkdtemp(join(cache, ".install-"));
	try {
		await Promise.all([
			writeFile(join(temp, "package.json"), JSON.stringify(pkg)),
			writeFile(join(temp, "npm-shrinkwrap.json"), lock),
		]);
		const args = ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--include=optional"];
		const windows = process.platform === "win32";
		if (windows) {
			args.unshift(join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"));
		}
		await exec(windows ? process.execPath : "npm", args, {
			cwd: temp,
			timeout: 180_000,
			windowsHide: true,
		});
		if (await entry(temp, version, ws)) {
			await rename(temp, dest);
		}
	} catch {
		// A concurrent installer may already have published the same lockfile.
		// Never surface npm output, which may contain private registry information.
	} finally {
		await rm(temp, { force: true, recursive: true });
	}
	const installed = await entry(dest, version, ws);
	if (!installed) {
		throw new Problem(
			"CF_INSTALL",
			"Falha ao instalar o cf. Confira o npm, a rede e as permissões do diretório de ferramentas.",
		);
	}
	return installed;
}
